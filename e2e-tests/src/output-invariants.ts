/**
 * The output invariants every `thymian` command keeps, checked on the output
 * of one run. The Transcript runner checks every replay with this function;
 * the Command Check imports it as well, so a rule is encoded once. It depends
 * on nothing but the run's output, and moves into `common-cli` once both
 * exist.
 *
 * - ADR-0015: the exit code is 0 (clean), 1 (findings) or 2 (error).
 * - ADR-0035: under `--json`, stdout holds exactly one Command Document,
 *   pretty-printed with a 2-space indent and a trailing newline, and an Error
 *   Document goes with exit code 2.
 */

/** How the command was run: `json` is any run with `--json`. */
export type OutputMode = 'pipe' | 'json' | 'tty';

export interface InvariantViolation {
  /** A stable name for the invariant, to cite in a failure. */
  invariant:
    | 'exit-code'
    | 'one-json-document'
    | 'pretty-printed'
    | 'error-document-exit-2';
  /** The decision it comes from. */
  source: string;
  /** What this run did instead. */
  message: string;
}

/** Every invariant this run's output violates; empty when it keeps them all. */
export function checkOutputInvariants(
  mode: OutputMode,
  stdout: string,
  // Part of the interface so a rule about stderr needs no new signature.
  _stderr: string,
  exitCode: number,
): InvariantViolation[] {
  const violations: InvariantViolation[] = [];

  if (exitCode !== 0 && exitCode !== 1 && exitCode !== 2) {
    violations.push({
      invariant: 'exit-code',
      source: 'ADR-0015',
      message: `exit code ${exitCode}; it must be 0, 1 or 2`,
    });
  }

  if (mode !== 'json') {
    return violations;
  }

  let document: unknown;
  try {
    document = JSON.parse(stdout);
  } catch (error) {
    violations.push({
      invariant: 'one-json-document',
      source: 'ADR-0035 §1',
      message:
        stdout.trim() === ''
          ? 'stdout is empty under --json'
          : `stdout under --json is not one JSON document: ${(error as Error).message}`,
    });
    return violations;
  }

  if (stdout !== `${JSON.stringify(document, null, 2)}\n`) {
    violations.push({
      invariant: 'pretty-printed',
      source: 'ADR-0035 §1',
      message:
        'the document on stdout is not pretty-printed with a 2-space indent and one trailing newline',
    });
  }

  const isError = isErrorDocument(document);
  if (isError !== (exitCode === 2)) {
    violations.push({
      invariant: 'error-document-exit-2',
      source: 'ADR-0035 §1, §4',
      message: isError
        ? `an Error Document with exit code ${exitCode}; it goes with exit code 2`
        : 'exit code 2 without an Error Document on stdout',
    });
  }

  return violations;
}

/** `{"error": {"name": …, "message": …, …}}` and nothing beside it. */
function isErrorDocument(document: unknown): boolean {
  if (!isObject(document) || Object.keys(document).length !== 1) {
    return false;
  }
  const { error } = document;
  return (
    isObject(error) &&
    typeof error.name === 'string' &&
    typeof error.message === 'string'
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
