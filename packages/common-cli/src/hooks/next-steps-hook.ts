import { type Command, type Config, getLogger } from '@oclif/core';

/**
 * How an evaluation (`lint`, `test`, `analyze`, `report convert`,
 * `report merge`) ended, by the exit codes ADR-0015 defines: 0, 1 and 2.
 */
export const EVALUATION_OUTCOMES = [
  'clean-run',
  'findings',
  'tool-error',
] as const;
export type EvaluationOutcome = (typeof EVALUATION_OUTCOMES)[number];

/** How any other command ended. */
export const COMMAND_OUTCOMES = ['succeeded', 'failed'] as const;
export type CommandOutcome = (typeof COMMAND_OUTCOMES)[number];

/** How a command ended, as the `thymian.next-steps` hook reports it. */
export type Outcome = EvaluationOutcome | CommandOutcome;

/** The flags the user passed on a run, by flag name, as oclif parsed them. */
export type PassedFlags = Readonly<Record<string, unknown>>;

/**
 * A step a command puts ahead of the Journey's Next Steps, in the same list:
 * a command line and why, or a manual step as one sentence. It is the
 * command's own result, not a Next Step of the Journey, so the Next Steps cap
 * never cuts it.
 */
export type OwnStep =
  | { kind: 'command'; command: string; why: string }
  | { kind: 'manual'; text: string };

/** The payload of `thymian.next-steps`, emitted when a command ends. */
export type ThymianNextStepsOptions = {
  commandId: string;
  outcome: Outcome;
  flags: PassedFlags;
  /** The command's own steps, ahead of the Journey's; absent when it has none. */
  ownSteps?: readonly OwnStep[];
};

/**
 * A listener for `thymian.next-steps`. `common-cli` only emits the signal;
 * what answers it, and with what, is the listener's business.
 */
export type ThymianNextStepsHook<R = unknown> = (
  options: ThymianNextStepsOptions & { config: Config },
) => Promise<R>;

/**
 * The Outcome of a run, from how it ended. `err` is the error the run threw,
 * if any, and `exitCode` is `process.exitCode`, which a command sets to report
 * a verdict without throwing (as `sampler sync --check` does).
 *
 * Only an explicit exit (`this.exit(n)`) carries an exit code to read. Any
 * other thrown error is a tool error, or a failure, whatever exit code it
 * asks for.
 */
export function deriveOutcome(
  isEvaluation: boolean,
  err: unknown,
  exitCode: number | string | null | undefined,
): Outcome {
  const code = err === undefined ? Number(exitCode ?? 0) : exitCodeOf(err);

  if (isEvaluation) {
    return code === 0 ? 'clean-run' : code === 1 ? 'findings' : 'tool-error';
  }

  return code === 0 ? 'succeeded' : 'failed';
}

function exitCodeOf(err: unknown): number | undefined {
  const candidate = err as { code?: unknown; oclif?: { exit?: unknown } };

  return candidate?.code === 'EEXIT' &&
    typeof candidate.oclif?.exit === 'number'
    ? candidate.oclif.exit
    : undefined;
}

/**
 * The flags the user passed, out of oclif's parse result: those with a value
 * that oclif did not take from the flag's default.
 */
export function passedFlags(
  flags: Record<string, unknown> | undefined,
  metadata: { flags: Record<string, { setFromDefault?: boolean }> } | undefined,
): PassedFlags {
  return Object.fromEntries(
    Object.entries(flags ?? {}).filter(
      ([name, value]) =>
        value !== undefined && !metadata?.flags[name]?.setFromDefault,
    ),
  );
}

/**
 * Emit `thymian.next-steps` for a command that ended. Never throws: a listener
 * that fails, or the emit itself, is logged at debug level and changes neither
 * the command's exit code, nor its error, nor its output.
 */
export async function emitNextSteps(
  command: Command,
  options: ThymianNextStepsOptions,
): Promise<void> {
  const debug = getLogger('thymian:next-steps').debug;

  try {
    const result = await command.config.runHook(
      'thymian.next-steps',
      options,
      undefined,
      true,
    );

    for (const failure of result.failures) {
      debug('A thymian.next-steps listener failed: %O', failure.error);
    }
  } catch (error) {
    debug('Emitting thymian.next-steps failed: %O', error);
  }
}
