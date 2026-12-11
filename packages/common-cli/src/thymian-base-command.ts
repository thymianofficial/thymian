import { Command, Flags, Interfaces } from '@oclif/core';
import type { CommandError } from '@oclif/core/interfaces';

import {
  endCommand,
  printErrorAndRethrow,
  writeGuidance,
} from './end-of-command.js';
import { ErrorCache } from './error-cache.js';
import { Feedback } from './feedback.js';
import { guidanceFlag } from './flags/guidance-flag.js';
import { writeErrorRecord } from './write-error-record.js';

type Flags<T extends typeof Command> = Interfaces.InferredFlags<
  (typeof ThymianBaseCommand)['baseFlags'] & T['flags']
>;
type Args<T extends typeof Command> = Interfaces.InferredArgs<T['args']>;

export abstract class ThymianBaseCommand<
  T extends typeof Command,
> extends Command {
  static override enableJsonFlag = false;

  static override baseFlags = {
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

  /** Whether Guidance is printed on this run: `--guidance`, on by default. */
  protected guidanceEnabled = true;

  public override async init(): Promise<void> {
    await super.init();

    this.errorCache = ErrorCache.forCommand(this);

    const { args, flags } = await this.parse({
      flags: this.ctor.flags,
      baseFlags: (super.ctor as typeof ThymianBaseCommand).baseFlags,
      enableJsonFlag: this.ctor.enableJsonFlag,
      args: this.ctor.args,
      strict: this.ctor.strict,
    });
    this.flags = flags as Flags<T>;
    this.args = args as Args<T>;
    this.guidanceEnabled = this.flags.guidance;

    this.feedback = Feedback.forCommand(this);
  }

  protected override async catch(err: CommandError): Promise<void> {
    if (this.shouldWriteErrorRecord()) {
      await writeErrorRecord(this, err, this.errorCache);
    }
    return printErrorAndRethrow(() => super.catch(err));
  }

  protected override async finally(err: Error | undefined): Promise<void> {
    await endCommand(err, this.feedback, this.debug);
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

  /** Write a Guidance message to stderr, unless `--no-guidance` is passed. */
  public guidance(message: string): void {
    writeGuidance(this.guidanceEnabled, message);
  }
}
