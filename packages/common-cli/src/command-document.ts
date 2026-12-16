import { inspect } from 'node:util';

import { Errors, Flags, ux } from '@oclif/core';
import { isRecord, ThymianBaseError } from '@thymian/core';

/**
 * The Command Document (ADR-0035): under `--json`, stdout holds exactly one
 * JSON document and nothing else. The exit code tells its shape: `0` or `1`
 * a payload, `2` the Error Document. Both Thymian base classes print through
 * this module, so the contract cannot drift between them.
 */

/** The Command Document of a run that ended in an error. */
export type ErrorDocument = {
  error: {
    name: string;
    message: string;
    code?: string;
    ref?: string;
    suggestions?: string[];
  };
};

/** The exit code of every run that ends in an Error Document. */
export const ERROR_DOCUMENT_EXIT_CODE = 2;

/**
 * `--json`, a base flag of both Thymian base classes. It replaces the flag
 * oclif adds for `enableJsonFlag`, whose description does not tell it apart
 * from `--formatter json`, which writes a Report File.
 */
export const jsonFlag = () =>
  Flags.boolean({
    description:
      'Print one JSON document to stdout: the result, or the error. Guidance and other messages stay on stderr.',
    helpGroup: 'BASE',
  });

/**
 * A Command Document as it is printed: pretty, with a 2-space indent and a
 * trailing newline.
 */
export function serializeCommandDocument(document: unknown): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}

/** Print a Command Document to stdout. */
export function printCommandDocument(document: unknown): void {
  process.stdout.write(serializeCommandDocument(document));
}

/**
 * The Error Document of any thrown value: `name` and `message`, plus `code`,
 * `ref` and `suggestions` when the error has them. Never an `oclif` key, the
 * exit code, `cause`, `severity` or `stack`.
 */
export function toErrorDocument(err: unknown): ErrorDocument {
  if (!(err instanceof Error)) {
    return {
      error: {
        name: 'Error',
        message: typeof err === 'string' ? err : inspect(err, { depth: 3 }),
      },
    };
  }

  // A `ThymianBaseError` keeps its remediation in `options`; an oclif
  // `CLIError` keeps it on itself.
  const source: unknown = err instanceof ThymianBaseError ? err.options : err;
  const details = isRecord(source) ? source : {};

  return {
    error: {
      name: errorName(err),
      message: err.message,
      ...stringField('code', details.code),
      ...stringField('ref', details.ref),
      ...suggestionsField(details.suggestions),
    },
  };
}

/**
 * End a failed run under `--json`: print its Error Document and exit `2`.
 *
 * An `ExitError` (`this.exit(n)`) is not an error but an exit code, and
 * prints nothing.
 */
export function endWithErrorDocument(err: unknown): void {
  if (err instanceof Errors.ExitError) {
    process.exitCode = err.oclif.exit;
    return;
  }

  process.exitCode = ERROR_DOCUMENT_EXIT_CODE;
  printCommandDocument(toErrorDocument(err));
}

/**
 * The `catch()` of both Thymian base classes under `--json`: with debug output
 * on, the trace to stderr, then the Error Document.
 */
export function endJsonRun(err: unknown, debug: boolean): void {
  if (debug) {
    printDebugTrace(err);
  }

  endWithErrorDocument(err);
}

/**
 * Under `--json` with debug output on, the error's stack trace and each of its
 * causes go to stderr, so stdout keeps its one document.
 */
export function printDebugTrace(err: unknown): void {
  if (!(err instanceof Error)) {
    return;
  }

  ux.stderr(err.stack ?? String(err));

  for (let cause = err.cause; cause !== undefined;) {
    ux.stderr(
      cause instanceof Error
        ? (cause.stack ?? String(cause))
        : inspect(cause, { depth: 3 }),
    );
    cause = cause instanceof Error ? cause.cause : undefined;
  }
}

/**
 * oclif's errors, its flag-parse errors included, keep the name `Error`; their
 * class tells them apart (`NonExistentFlagsError`, `CLIError`).
 */
function errorName(err: Error): string {
  const className = err.constructor.name;

  return err.name === 'Error' && className && className !== 'Error'
    ? className
    : err.name;
}

function stringField<K extends string>(
  key: K,
  value: unknown,
): Partial<Record<K, string>> {
  return typeof value === 'string' && value.length > 0
    ? ({ [key]: value } as Record<K, string>)
    : {};
}

function suggestionsField(value: unknown): { suggestions?: string[] } {
  if (!Array.isArray(value)) {
    return {};
  }

  const suggestions = value.filter(
    (suggestion): suggestion is string => typeof suggestion === 'string',
  );

  return suggestions.length > 0 ? { suggestions } : {};
}
