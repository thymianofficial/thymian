import type { Logger } from '../logger/logger.js';
import { resolveExecutionSeverity } from './finding-render.js';
import type {
  Execution,
  RuleDescriptor,
  Severity,
  TestCaseExecution,
} from './report.js';
import { SEVERITY_GROUP_ORDER } from './report-style.js';

/** The accepted `--sort-reports-by` values — the single source for the flag,
 * the reporter option schema, and the {@link SortReportsBy} type. */
export const SORT_REPORTS_BY_VALUES = ['rule', 'endpoint', 'severity'] as const;

/**
 * Strategy used to group findings in report output, controlled by the
 * `--sort-reports-by` flag. `endpoint` (the default) reproduces the historical
 * grouping on every surface.
 */
export type SortReportsBy = (typeof SORT_REPORTS_BY_VALUES)[number];

/** Heading label for executions with no rule id under `rule` grouping. */
export const UNNAMED_CHECK_LABEL = 'unnamed check';

/**
 * Group key for an execution under `severity` grouping. Skipped,
 * not-applicable and errored executions have no severity, so each gets a
 * dedicated bucket (`skipped`, `notApplicable`, `errored`) rather than being
 * mislabelled as errors.
 */
export function severityGroupKey(
  execution: Execution,
  ruleIndex: ReadonlyMap<string, RuleDescriptor>,
  logger?: Logger,
): string {
  return (
    resolveExecutionSeverity(execution, ruleIndex, logger) ??
    (isStatusWithoutSeverity(execution.status.kind)
      ? execution.status.kind
      : 'error')
  );
}

/**
 * First resolvable execution severity in a group — the `rule`-heading severity
 * fallback when the rule id has no descriptor. Returns `undefined` when no
 * execution resolves one (callers default to `error`).
 */
export function resolveGroupSeverity(
  executions: readonly Execution[],
  ruleIndex: ReadonlyMap<string, RuleDescriptor>,
  logger?: Logger,
): Severity | undefined {
  for (const execution of executions) {
    const severity = resolveExecutionSeverity(execution, ruleIndex, logger);
    if (severity !== undefined) {
      return severity;
    }
  }
  return undefined;
}

/**
 * Orders `severity` group keys by `SEVERITY_GROUP_ORDER` (error→warn→hint→info),
 * then the `errored`, `skipped` and `notApplicable` buckets, then any other key.
 */
export function compareSeverityGroupKeys(a: string, b: string): number {
  const order: readonly string[] = [
    ...SEVERITY_GROUP_ORDER,
    'errored',
    'skipped',
    'notApplicable',
  ];
  const rank = (key: string): number => {
    const index = order.indexOf(key);
    return index === -1 ? order.length : index;
  };
  return rank(a) - rank(b) || a.localeCompare(b);
}

/**
 * Whether a report lists an execution as an entry of its own. A `passed`
 * execution is only counted. A rule-level `notApplicable` — a test case
 * without steps, or any lint/analyze one — is listed with its reason. A
 * case-level `notApplicable`, a test case that ran and that the rule's
 * applicability rejected, is listed when it carries a reason and only counted
 * otherwise (ADR-0030).
 */
export function isListedExecution(execution: Execution): boolean {
  switch (execution.status.kind) {
    case 'passed':
      return false;
    case 'notApplicable':
      return (
        execution.kind !== 'test' ||
        isRuleLevelNotApplicable(execution) ||
        execution.status.reason !== undefined
      );
    default:
      return true;
  }
}

/** Statuses that carry no severity, so they get a bucket of their own and no severity colour. */
export function isStatusWithoutSeverity(
  kind: string,
): kind is 'skipped' | 'notApplicable' | 'errored' {
  return kind === 'skipped' || kind === 'notApplicable' || kind === 'errored';
}

/**
 * Whether a test execution stands for a rule that applied to nothing: a
 * `notApplicable` test case without steps (ADR-0030).
 */
export function isRuleLevelNotApplicable(
  execution: TestCaseExecution,
): boolean {
  return (
    execution.status.kind === 'notApplicable' && execution.steps.length === 0
  );
}

/** Pluralizes a severity word (`error`→`errors`, …) for severity-group headings. */
export function pluralizeSeverity(severity: string): string {
  switch (severity) {
    case 'error':
      return 'errors';
    case 'warn':
      return 'warnings';
    case 'info':
      return 'infos';
    case 'hint':
      return 'hints';
    case 'notApplicable':
      return 'not applicable';
    default:
      return severity;
  }
}
