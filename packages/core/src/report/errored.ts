import type { Execution, ExecutionStatus } from './report.js';

export type ErroredStatus = Extract<ExecutionStatus, { kind: 'errored' }>;

// The error a status was made from, stack and all. A report carries only its
// name and message; the CLI writes the whole error to the error record so
// `thymian feedback` can still file it (ADR-0034). Keyed by the status object,
// so it never reaches a serialized report.
const errorsByStatus = new WeakMap<ErroredStatus, Error>();

/**
 * An error rebuilt from the name and message an `errored` status or test case
 * result carries, when the original is out of reach. It has no stack: one made
 * here would point at the caller, not at the rule that broke.
 */
export function errorFromNameAndMessage(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  error.stack = undefined;
  return error;
}

/** The `errored` status of an execution whose rule broke with `error`. */
export function erroredStatus(error: Error): ErroredStatus {
  const status: ErroredStatus = {
    kind: 'errored',
    name: error.name,
    message: error.message,
  };
  errorsByStatus.set(status, error);
  return status;
}

/**
 * The error an `errored` execution was made from, when it was made in this
 * process. `undefined` for any other execution, and for one read from a
 * report file.
 */
export function errorOfExecution(execution: Execution): Error | undefined {
  return execution.status.kind === 'errored'
    ? errorsByStatus.get(execution.status)
    : undefined;
}

/**
 * The reason an errored execution shows: `<ErrorName>: <message>`
 * (ADR-0034).
 */
export function erroredReason(status: ErroredStatus): string {
  return `${status.name}: ${status.message}`;
}

/**
 * The reason an execution's status gives, if any: an errored one's error, or
 * the `reason` of any other.
 */
export function statusReason(status: ExecutionStatus): string | undefined {
  switch (status.kind) {
    case 'errored':
      return erroredReason(status);
    case 'passed':
      return undefined;
    default:
      return status.reason;
  }
}
