import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { Errors, ux } from '@oclif/core';
import { isRecord } from '@thymian/core';

import type { Feedback } from './feedback.js';

/**
 * The end of a command, shared by both Thymian base classes so it cannot
 * drift between them. Output at the end of a command comes in this order:
 *
 *   1. the command's own output
 *   2. on a failed run, the error            — {@link printErrorAndRethrow}, from `catch()`
 *   3. the Next Steps                        — {@link endCommand}, from `finally()`
 *   4. the feedback tip                      — {@link endCommand}, from `finally()`
 *
 * Under `--json`, the command's own output is its Command Document, which
 * oclif prints only after `finally()` on a successful run; there `finally()`
 * holds the end back and `_run()` prints it after the document.
 *
 * oclif prints a thrown error in `Errors.handle()`, which runs only after
 * `finally()`. To put the error before what `finally()` prints, `catch()`
 * prints it itself and marks it so `handle()` does not print it again; the
 * exit code `handle()` takes from the error is unchanged.
 */

/**
 * Run a base class's `super.catch()`. Whatever it throws is printed here, once,
 * the way oclif's `handle()` would print it, then rethrown for `handle()` to
 * exit with — except what {@link isLeftToOclif} leaves on oclif's own path.
 */
export async function printErrorAndRethrow(
  superCatch: () => Promise<void>,
): Promise<void> {
  try {
    await superCatch();
  } catch (thrown) {
    if (thrown instanceof Error && !isLeftToOclif(thrown)) {
      console.error(prettyPrint(thrown));
      Object.defineProperty(thrown, 'skipOclifErrorHandling', { value: true });
    }

    throw thrown;
  }
}

/**
 * What ends the command from `finally()`: the Next Steps, through
 * `emitNextSteps` (`undefined` when they are not printed on this run), then
 * the feedback tip, sampled on success and always on a failed run. A failure
 * here is logged and never changes the command's outcome.
 */
export async function endCommand(
  err: unknown,
  emitNextSteps: (() => Promise<void>) | undefined,
  feedback: Feedback | undefined,
  debug: (...args: unknown[]) => void,
): Promise<void> {
  // oclif prints a help-showing parse error after `finally()`; anything printed
  // here would come before it. Its help is its guidance.
  if (isShowHelpError(err)) {
    return;
  }

  try {
    await emitNextSteps?.();

    if (isFailure(err)) {
      await feedback?.error();
    } else {
      await feedback?.run();
    }
  } catch (error) {
    debug('Printing the end of the command failed: %O', error);
  }
}

/**
 * Errors oclif handles itself: an `ExitError` (`this.exit(n)`) prints
 * nothing, and a help-showing parse error prints with the help (repointed in
 * `execute()`).
 */
function isLeftToOclif(thrown: Error): boolean {
  return thrown instanceof Errors.ExitError || isShowHelpError(thrown);
}

function isShowHelpError(err: unknown): boolean {
  return isRecord(err) && Boolean(err.showHelp);
}

function isFailure(err: unknown): boolean {
  if (err === undefined) {
    return false;
  }

  return !(err instanceof Errors.ExitError && err.oclif.exit === 0);
}

type PrettyPrint = (error: Error) => string | undefined;

let oclifPrettyPrint: PrettyPrint | undefined | null;

/**
 * oclif's own error pretty-printer, the one `handle()` uses. It is not part
 * of `@oclif/core`'s exports, so it is loaded by file path from the installed
 * package. Re-check this on `@oclif/core` major bumps; if it cannot be loaded,
 * or yields nothing for an error without a message, the error prints as its
 * stack.
 */
function prettyPrint(error: Error): string {
  if (oclifPrettyPrint === undefined) {
    try {
      const require = createRequire(import.meta.url);
      const lib = dirname(require.resolve('@oclif/core'));
      const module = require(join(lib, 'errors', 'errors', 'pretty-print.js'));
      oclifPrettyPrint =
        typeof module.default === 'function' ? module.default : null;
    } catch {
      oclifPrettyPrint = null;
    }
  }

  return oclifPrettyPrint?.(error) || error.stack || error.message;
}

/** Guidance goes to stderr only; this is the single place that writes it. */
export function writeGuidance(enabled: boolean, message: string): void {
  if (enabled) {
    ux.stderr(message);
  }
}
