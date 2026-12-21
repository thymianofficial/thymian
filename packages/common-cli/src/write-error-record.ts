import type { Command } from '@oclif/core';
import type { CommandError } from '@oclif/core/interfaces';
import { errorOfExecution, type Report, walkExecutions } from '@thymian/core';

import {
  type CachedError,
  ERROR_RECORD_VERSION,
  type ErrorCache,
} from './error-cache.js';
import type { Feedback } from './feedback.js';
import { redactArgv, scrubSecrets } from './redact-argv.js';

/**
 * Emit the shared error side effects for a failing command: run the feedback
 * hook and persist a diagnostic record to the error cache.
 *
 * Extracted so `BaseCliRunCommand.catch()` and `ThymianBaseCommand.catch()`
 * don't carry byte-for-byte duplicates of this logic (which is how the two
 * drifted apart). `feedback`/`errorCache` are passed in explicitly because
 * they're `protected` on the command instances — the caller (inside the
 * command class) reads its own fields and hands them over. Both are optional
 * and so trail the required parameters — a command that fails during `init()`
 * has neither wired up yet.
 *
 * `process.argv` is recorded as the user typed it, not as it was resolved: its
 * command words stay as typed, and this runs before any argv repointing at the
 * execute/handle boundary, so the record is never contaminated by that fix.
 * Its values are redacted, though, and scrubbed from the message, the head of
 * the stack and the cause too: a flag can carry a credential
 * (`-o some-plugin.auth.token=…`), and `thymian feedback` puts the stack into
 * a public GitHub issue.
 */
export async function writeErrorRecord(
  command: Command,
  err: CommandError,
  feedback?: Feedback,
  errorCache?: ErrorCache,
): Promise<void> {
  await feedback?.error();

  const versionDetails = command.config.versionDetails;

  const pluginVersions = Object.entries(versionDetails.pluginVersions ?? {})
    .filter(([name]) => !name.startsWith('@oclif'))
    .map(([name, version]) => ({ name, version: version.version }));

  // The record is best effort and must never replace the error the user is
  // about to see: this runs inside the command's `catch()`.
  let redacted: Pick<CachedError, 'argv' | 'message' | 'stack' | 'cause'>;
  try {
    const { argv, redactedValues } = redactArgv(process.argv, command.id);
    redacted = {
      argv,
      message: scrubSecrets(err.message, redactedValues),
      stack: scrubStack(err.stack, redactedValues),
      cause: scrubCause(err.cause, redactedValues),
    };
  } catch {
    // Without redaction there is nothing safe to write.
    return;
  }

  // Stamped only here, after redaction succeeded: the error cache reads back
  // nothing else.
  await errorCache?.write({
    recordVersion: ERROR_RECORD_VERSION,
    name: err.name,
    commandName: command.id ?? 'unknown command',
    timestamp: Date.now(),
    ...redacted,
    version: {
      architecture: versionDetails.architecture,
      cliVersion: versionDetails.cliVersion,
      nodeVersion: versionDetails.nodeVersion,
      osVersion: versionDetails.osVersion,
    },
    pluginVersions,
  });
}

/**
 * Scrub the head of the stack — the message it repeats — and leave the frames
 * alone. A path given as a flag (`--cwd /home/me/proj`) is a prefix of every
 * frame of a locally installed CLI, and scrubbing it there would leave a stack
 * nobody can read; the frames hold file paths, not what was typed.
 */
function scrubStack(
  stack: string | undefined,
  redactedValues: readonly string[],
): string | undefined {
  const frames = stack?.search(/^[ \t]+at /m) ?? -1;
  return stack === undefined || frames === -1
    ? scrubSecrets(stack, redactedValues)
    : scrubSecrets(stack.slice(0, frames), redactedValues) +
        stack.slice(frames);
}

/**
 * A cause is whatever was thrown, so walking it can throw too (a getter, a
 * `toJSON()`). Such a cause is left out of the record, as it was when
 * serializing it failed.
 */
function scrubCause(
  cause: unknown,
  redactedValues: readonly string[],
): unknown {
  try {
    return scrubSecrets(cause, redactedValues);
  } catch {
    return undefined;
  }
}

/**
 * The error of the first `errored` execution of a report, for the error
 * record: a rule that broke no longer escapes the command, so this is what
 * `thymian feedback` files (ADR-0034). It is the error the rule broke with,
 * stack and all, when the report was made in this process, and one with only
 * its name and message otherwise. `undefined` when no rule broke.
 */
export function errorOfFirstErroredExecution(
  report: Report,
): Error | undefined {
  for (const run of report.runs) {
    for (const execution of walkExecutions(run.executions)) {
      if (execution.status.kind !== 'errored') {
        continue;
      }

      const error = errorOfExecution(execution);
      if (error !== undefined) {
        return error;
      }

      const { name, message } = execution.status;
      const fromReport = new Error(message);
      fromReport.name = name;
      // A stack made here would point into the CLI, not into the rule.
      fromReport.stack = undefined;
      return fromReport;
    }
  }

  return undefined;
}
