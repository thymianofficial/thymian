import type { Command } from '@oclif/core';
import { ux } from '@oclif/core';
import type { Execution, Report, SortReportsBy } from '@thymian/core';

import { renderReport } from './render/cli-report.js';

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
  // Technical "couldn't run" now maps to a `failed` status (there is no distinct
  // tool-error signal in the model), so by default nothing is a tool error;
  // callers may still opt in via a custom predicate.
  const isToolError = options.isToolError ?? (() => false);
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
  if (classification !== 'findings') {
    return;
  }

  const totalViolations = collectExecutions(report).filter(
    (execution) => execution.status.kind === 'failed',
  ).length;

  if (totalViolations > HIGH_COUNT_THRESHOLD) {
    command.guidance(
      `\n${String.fromCodePoint(0x2139)} Running Thymian on an existing API often surfaces many findings. This doesn't mean your API is broken — it means there are conformance and API description findings to address. Start with errors and work through them incrementally.`,
    );
  }
}

/**
 * The end of every Report-producing command (`lint`, `test`, `analyze`,
 * `report convert`, `report merge`): classify the Report, give Guidance, and
 * end with exit `0` on a clean run or `1` on findings. It returns the Report,
 * which the command returns in turn.
 *
 * Without `--json`, the Report is rendered for people on stdout. Under
 * `--json` it is not: the command returns a Command Document (ADR-0035),
 * which the base command prints once the run is over. `report convert` and
 * `report merge` return the Report itself; `lint`, `test` and `analyze` turn
 * it into the payload of what the terminal shows. A findings
 * run then sets exit code `1` instead of exiting through oclif's error path,
 * which would end the run before the document is printed. A tool error ends in
 * the Error Document, since exit `2` always means that shape.
 */
export function handleWorkflowOutcome(
  command: Pick<Command, 'error' | 'exit' | 'jsonEnabled'> & {
    guidance(message: string): void;
  },
  report: Report,
  options: ReportClassificationOptions = {},
  renderOptions: { sortReportsBy?: SortReportsBy } = {},
): Report {
  const json = command.jsonEnabled();

  if (!json) {
    ux.stdout(renderReport(report, renderOptions));
  }

  const classification = classifyReport(report, options);

  emitGuidance(command, report, classification);

  const exitCode = classificationToExitCode(classification);

  if (json && classification === 'findings') {
    process.exitCode = exitCode;
  } else if (json && classification === 'tool-error') {
    command.error('The run ended in a tool error.', { exit: exitCode });
  } else if (exitCode !== 0) {
    command.exit(exitCode);
  }

  return report;
}
