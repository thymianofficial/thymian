import { Command, Flags, Interfaces, settings } from '@oclif/core';
import type { CommandError } from '@oclif/core/interfaces';

import {
  endJsonRun,
  jsonFlag,
  printCommandDocument,
} from './command-document.js';
import {
  endCommand,
  printErrorAndRethrow,
  writeGuidance,
} from './end-of-command.js';
import { ErrorCache } from './error-cache.js';
import { Feedback } from './feedback.js';
import { guidanceFlag } from './flags/guidance-flag.js';
import {
  deriveOutcome,
  emitNextSteps,
  type OwnStep,
  type PassedFlags,
  passedFlags,
} from './hooks/next-steps-hook.js';
import { refusePrompts } from './prompt-refusal.js';
import { writeErrorRecord } from './write-error-record.js';

type Flags<T extends typeof Command> = Interfaces.InferredFlags<
  (typeof ThymianBaseCommand)['baseFlags'] & T['flags']
>;
type Args<T extends typeof Command> = Interfaces.InferredArgs<T['args']>;

export abstract class ThymianBaseCommand<
  T extends typeof Command,
> extends Command {
  static override enableJsonFlag = true;

  /**
   * Whether this command is an evaluation, whose Outcome is `clean-run`,
   * `findings` or `tool-error` rather than `succeeded` or `failed`.
   */
  static isEvaluation = false;

  static override baseFlags = {
    json: jsonFlag(),
    guidance: guidanceFlag(),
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

  /** Whether Guidance is printed on this run: `--guidance`, on by default. */
  protected guidanceEnabled = true;

  /** The steps this run puts ahead of the Journey's Next Steps. */
  private ownSteps: OwnStep[] = [];

  public override async init(): Promise<void> {
    await super.init();

    this.errorCache = ErrorCache.forCommand(this);
    refusePrompts(this.jsonEnabled(), this.id);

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
    this.guidanceEnabled = this.flags.guidance;

    this.feedback = Feedback.forCommand(this);
  }

  protected override async catch(err: CommandError): Promise<void> {
    if (this.shouldWriteErrorRecord()) {
      await writeErrorRecord(this, err, this.errorCache);
    }

    if (this.jsonEnabled()) {
      return endJsonRun(err, settings.debug === true);
    }

    return printErrorAndRethrow(() => super.catch(err));
  }

  /** Under `--json`, the command's return value is its Command Document. */
  public override logJson(json: unknown): void {
    printCommandDocument(json);
  }

  /** The end of a successful `--json` run, held back by {@link finally}. */
  private deferredEnd?: () => Promise<void>;

  /**
   * oclif prints the Command Document of a successful `--json` run after
   * `finally()`; the end of the command held back there goes out after it.
   */
  protected override async _run<T>(): Promise<T> {
    const result = await super._run<T>();
    await this.deferredEnd?.();
    return result;
  }

  /**
   * oclif calls `finally()` after `catch()` on every run, a failed one
   * included, which is why the end of a command is signalled here, and
   * everything printed at its end goes out from here, in a fixed order. oclif
   * gives every run an id, though the type allows none.
   */
  protected override async finally(err: Error | undefined): Promise<void> {
    const end = () => this.printEndOfCommand(err);

    if (err === undefined && this.jsonEnabled()) {
      this.deferredEnd = end;
    } else {
      await end();
    }

    return super.finally(err);
  }

  private async printEndOfCommand(err: Error | undefined): Promise<void> {
    const commandId = this.id;

    // With `--no-guidance` nothing is emitted, so no Fact is evaluated.
    await endCommand(
      err,
      commandId !== undefined && this.guidanceEnabled
        ? () =>
            emitNextSteps(this, {
              commandId,
              outcome: deriveOutcome(
                (this.ctor as typeof ThymianBaseCommand).isEvaluation,
                err,
                process.exitCode,
              ),
              flags: this.passedFlags,
              ...(this.ownSteps.length > 0 && { ownSteps: this.ownSteps }),
            })
        : undefined,
      this.feedback,
      this.debug,
    );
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

  /** Write a Guidance message to stderr, unless `--no-guidance` is passed. */
  public guidance(message: string): void {
    writeGuidance(this.guidanceEnabled, message);
  }

  /**
   * Put `steps` ahead of the Journey's in this run's Next Steps, one list on
   * stderr. The Next Steps cap never cuts them; `--no-guidance` silences them
   * with the rest. Under `--json` they belong in the command's payload too
   * (ADR-0035).
   */
  protected putAheadOfNextSteps(steps: readonly OwnStep[]): void {
    this.ownSteps.push(...steps);
  }
}
