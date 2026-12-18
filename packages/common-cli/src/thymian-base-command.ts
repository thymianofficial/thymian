import { Command, Flags, Interfaces } from '@oclif/core';
import type { CommandError } from '@oclif/core/interfaces';

import { ErrorCache } from './error-cache.js';
import { Feedback } from './feedback.js';
import {
  deriveOutcome,
  emitNextSteps,
  type PassedFlags,
  passedFlags,
} from './hooks/next-steps-hook.js';
import { writeErrorRecord } from './write-error-record.js';

type Flags<T extends typeof Command> = Interfaces.InferredFlags<
  (typeof ThymianBaseCommand)['baseFlags'] & T['flags']
>;
type Args<T extends typeof Command> = Interfaces.InferredArgs<T['args']>;

export abstract class ThymianBaseCommand<
  T extends typeof Command,
> extends Command {
  static override enableJsonFlag = false;

  /**
   * Whether this command is an evaluation, whose Outcome is `clean-run`,
   * `findings` or `tool-error` rather than `succeeded` or `failed`.
   */
  static isEvaluation = false;

  static override baseFlags = {
    ['suppress-feedback']: Flags.boolean({
      default: false,
      description: 'Suppress feedback messages from Thymian.',
      helpGroup: 'BASE',
    }),
  };

  protected flags!: Flags<T>;
  protected args!: Args<T>;
  protected feedback?: Feedback;
  protected errorCache?: ErrorCache;

  /** The flags the user passed on this run, once they are parsed. */
  private passedFlags: PassedFlags = {};

  public override async init(): Promise<void> {
    await super.init();

    this.errorCache = ErrorCache.forCommand(this);

    const { args, flags, metadata } = await this.parse({
      flags: this.ctor.flags,
      baseFlags: (super.ctor as typeof ThymianBaseCommand).baseFlags,
      enableJsonFlag: this.ctor.enableJsonFlag,
      args: this.ctor.args,
      strict: this.ctor.strict,
    });
    this.flags = flags as Flags<T>;
    this.args = args as Args<T>;
    this.passedFlags = passedFlags(flags, metadata);

    this.feedback = Feedback.forCommand(this);

    await this.feedback?.run();
  }

  protected override async catch(err: CommandError): Promise<void> {
    if (this.shouldWriteErrorRecord()) {
      await writeErrorRecord(this, err, this.feedback, this.errorCache);
    }
    return super.catch(err);
  }

  /**
   * oclif calls `finally()` after `catch()` on every run, a failed one
   * included, which is why the end of a command is signalled here. oclif
   * gives every run an id, though the type allows none.
   */
  protected override async finally(err: Error | undefined): Promise<void> {
    if (this.id !== undefined) {
      await emitNextSteps(this, {
        commandId: this.id,
        outcome: deriveOutcome(
          (this.ctor as typeof ThymianBaseCommand).isEvaluation,
          err,
          process.exitCode,
        ),
        flags: this.passedFlags,
      });
    }

    return super.finally(err);
  }

  /**
   * Whether a failing command leaves an error record for `thymian feedback`.
   * A command that must not overwrite the record turns this off.
   */
  protected shouldWriteErrorRecord(): boolean {
    return true;
  }

  public shouldSuppressFeedback(): boolean {
    return this.flags['suppress-feedback'];
  }
}
