import type { Command } from '@oclif/core';
import { ux } from '@oclif/core';
import type { Execution, Report, SortReportsBy } from '@thymian/core';

import { brokenRulesGuidance, renderReport } from './render/cli-report.js';
import { errorOfFirstErroredExecution } from './write-error-record.js';

export const HIGH_COUNT_THRESHOLD = 20;

/**
 * Predicates that decide the CLI outcome from a report's executions. Outcomes
 * are now carried by each execution's `status` (a `failed` status ≡ a rule
 * violation), so classification is execution-based rather than finding-based.
 */
export interface ReportClassificationOptions {
  isFinding?: (execution: Execution) => boolean;
  isToolError?: (execution: Execution) => boolean;
}

type CliReportClassification = 'clean-run' | 'findings' | 'tool-error';

export function classificationToExitCode(
  classification: CliReportClassification,
): 0 | 1 | 2 {
  switch (classification) {
    case 'clean-run':
      return 0;
    case 'findings':
      return 1;
    case 'tool-error':
      return 2;
  }
}

function collectExecutions(report: Report): Execution[] {
  return report.runs.flatMap((run): Execution[] => run.executions ?? []);
}

export function classifyReport(
  report: Report,
  options: ReportClassificationOptions = {},
): CliReportClassification {
  const executions = collectExecutions(report);
  // A rule that broke makes its execution `errored`: Thymian could not finish
  // judging, which outranks any finding (ADR-0015, amended by ADR-0034).
  const isToolError =
    options.isToolError ??
    ((execution: Execution) => execution.status.kind === 'errored');
  const isFinding =
    options.isFinding ??
    ((execution: Execution) => execution.status.kind === 'failed');

  if (executions.some(isToolError)) {
    return 'tool-error';
  }

  if (executions.some(isFinding)) {
    return 'findings';
  }

  return 'clean-run';
}

function emitGuidance(
  command: { guidance(message: string): void },
  report: Report,
  classification: CliReportClassification,
): void {
  const brokenRules = brokenRulesGuidance(report);
  if (brokenRules !== undefined) {
    command.guidance(brokenRules);
  }

  if (classification !== 'findings') {
    return;
  }

  const totalViolations = collectExecutions(report).filter(
    (execution) => execution.status.kind === 'failed',
  ).length;

  if (totalViolations > HIGH_COUNT_THRESHOLD) {
    command.guidance(
      `\n${String.fromCodePoint(0x2139)} Running Thymian on an existing API often surfaces many findings. This doesn't mean your API is broken — it means there are HTTP conformance improvements available. Start with errors and work through them incrementally.`,
    );
  }
}

/**
 * Renders the report, then exits with the code its executions call for. The
 * report is always rendered first, so a run that exits `2` because a rule
 * broke still leaves it (ADR-0034). The error of the first rule that broke is
 * handed to `recordBrokenRule`, so the command can write it to the error
 * record that `thymian feedback` files.
 */
export function handleWorkflowOutcome(
  command: Pick<Command, 'exit'> & {
    guidance(message: string): void;
    recordBrokenRule?(error: Error): void;
  },
  report: Report,
  options: ReportClassificationOptions = {},
  renderOptions: { sortReportsBy?: SortReportsBy } = {},
): void {
  ux.stdout(renderReport(report, renderOptions));

  const classification = classifyReport(report, options);

  emitGuidance(command, report, classification);

  const brokenRule = errorOfFirstErroredExecution(report);
  if (brokenRule !== undefined) {
    command.recordBrokenRule?.(brokenRule);
  }

  const exitCode = classificationToExitCode(classification);

  if (exitCode !== 0) {
    command.exit(exitCode);
  }
}
