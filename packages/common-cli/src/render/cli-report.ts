import { ux } from '@oclif/core';
import {
  type AnalyzeExecution,
  buildRuleIndex,
  createLocationResolver,
  erroredSymbol,
  type LintExecution,
  type Report,
  resolveExecutionSeverity,
  type Severity,
  SEVERITY_COLORS,
  type SortReportsBy,
  type TestCaseExecution,
  type ThymianFormat,
  walkExecutions,
} from '@thymian/core';

import {
  createExecutionsRenderer,
  selectEntry,
  selectGroupBy,
  selectHeading,
} from './create-execution-renderer.js';
import { renderLintAndAnalyzeExecution } from './lint-analyze-executions.js';
import {
  groupTestCaseExecutions,
  renderTestCaseExecution,
} from './test-executions.js';
import {
  pluralize,
  sortRecordByKey,
  sortRecordBySeverity,
  terminalWidth,
  wrap,
} from './utils.js';

export function collectSeverityCounts(
  report: Report,
): Record<Severity, number> {
  const counts: Record<Severity, number> = {
    error: 0,
    warn: 0,
    info: 0,
    hint: 0,
  };

  for (const run of report.runs) {
    const ruleIndex = buildRuleIndex(run.rules);
    for (const execution of walkExecutions(run.executions)) {
      const severity = resolveExecutionSeverity(execution, ruleIndex);
      if (severity !== undefined) {
        counts[severity] += 1;
      }
    }
  }

  return counts;
}

/**
 * The rules that broke in a report, in the order they first broke, and how
 * many executions are `errored` (ADR-0034).
 */
export function brokenRules(report: Report): {
  rules: string[];
  executions: number;
} {
  const rules = new Set<string>();
  let executions = 0;

  for (const run of report.runs) {
    for (const execution of walkExecutions(run.executions)) {
      if (execution.status.kind === 'errored') {
        executions += 1;
        if (execution.ruleId !== undefined) {
          rules.add(execution.ruleId);
        }
      }
    }
  }

  return { rules: [...rules], executions };
}

/**
 * The one guidance line for a report in which rules broke: which ones, how to
 * run without them, and how to report the bug. `undefined` when none broke.
 */
export function brokenRulesGuidance(report: Report): string | undefined {
  const { rules, executions } = brokenRules(report);

  if (executions === 0) {
    return undefined;
  }

  const named = rules.length > 0 ? rules.join(', ') : 'a rule';
  const off =
    rules.length > 0
      ? `rules: { ${rules.map((rule) => `${rule}: off`).join(', ')} }`
      : 'rules: { <rule>: off }';

  return `\n${erroredSymbol} Thymian could not finish judging, because ${rules.length > 1 ? 'these rules' : 'this rule'} broke: ${named}. To run without ${rules.length > 1 ? 'them' : 'it'}, set ${off} in your configuration, and run "thymian feedback" to report the bug.`;
}

/**
 * `tool · type · ────` run separator, sized so the rule line fills the terminal
 * width like the rest of the render layer (falling back to 80 columns when there
 * is no finite width, e.g. piped output). The dash run always keeps at least one
 * character so narrow terminals still show a divider.
 */
function runHeading(toolName: string, runType: string): string {
  const prefix = `${toolName} · ${runType} · `;
  const width = terminalWidth();
  const fill = Number.isFinite(width) ? width : 80;

  return prefix + '─'.repeat(Math.max(1, fill - prefix.length));
}

export function renderReport(
  report: Report,
  options: { format?: ThymianFormat; sortReportsBy?: SortReportsBy } = {},
): string {
  const sortReportsBy: SortReportsBy = options.sortReportsBy ?? 'endpoint';
  if (report.runs.length === 0) {
    return 'No tool runs were reported.';
  }

  const lines: string[] = [''];
  const reportForLocationResolution =
    options.format !== undefined
      ? {
          ...report,
          thymianFormat: {
            ...(report.thymianFormat ?? {}),
            [options.format.toHash()]: options.format.export(),
          },
        }
      : report;
  const resolveLocation = createLocationResolver(reportForLocationResolution);

  for (const [idx, run] of report.runs.entries()) {
    lines.push(runHeading(run.tool.name, run.runType));
    lines.push('');

    const ruleIndex = buildRuleIndex(run.rules);

    // undefined or length === 0
    if (!run.executions?.length) {
      continue;
    }

    // `endpoint` (default) keeps each surface's historical grouping; `rule` and
    // `severity` regroup uniformly across run types. `severity` orders its groups
    // by `SEVERITY_GROUP_ORDER`; the others fall back to alphabetical.
    const sortGroups =
      sortReportsBy === 'severity' ? sortRecordBySeverity : sortRecordByKey;

    if (run.runType === 'lint' || run.runType === 'analyze') {
      const render = createExecutionsRenderer<LintExecution | AnalyzeExecution>(
        selectGroupBy(sortReportsBy, ruleIndex, (execution) =>
          resolveLocation(execution.location, run.thymianFormatVersion),
        ),
        selectHeading(sortReportsBy),
        selectEntry(
          sortReportsBy,
          renderLintAndAnalyzeExecution,
          (execution, locationResolver, toolRun) =>
            locationResolver(execution.location, toolRun.thymianFormatVersion),
        ),
        1,
        sortGroups,
      );

      // `ToolRun` is a discriminated union on `runType`, so a lint/analyze run's
      // executions are already lint/analyze — no runtime filtering needed.
      const executions: (LintExecution | AnalyzeExecution)[] = run.executions;

      lines.push(...render(executions, ruleIndex, resolveLocation, run));
    } else {
      const render = createExecutionsRenderer<TestCaseExecution>(
        selectGroupBy(sortReportsBy, ruleIndex, groupTestCaseExecutions),
        selectHeading(sortReportsBy),
        selectEntry(
          sortReportsBy,
          renderTestCaseExecution,
          (execution) => execution.name,
        ),
        1,
        sortGroups,
      );

      const executions: TestCaseExecution[] = run.executions;

      lines.push(...render(executions, ruleIndex, resolveLocation, run));
    }

    if (idx < report.runs.length - 1) {
      lines.push('');
      lines.push('');
    }
  }

  const counts = collectSeverityCounts(report);
  const errored = brokenRules(report).executions;
  // The errored count is only shown when a rule broke, so a run in which none
  // did reads as it always has.
  const erroredCount = errored > 0 ? `, ${errored} errored` : '';
  lines.push('');
  lines.push('');
  lines.push(
    wrap(
      `Summary: ${counts.error} ${ux.colorize(SEVERITY_COLORS.error, pluralize('error', counts.error))}, ${counts.warn} ${ux.colorize(SEVERITY_COLORS.warn, pluralize('warning', counts.warn))}, ${counts.hint} ${ux.colorize(SEVERITY_COLORS.hint, pluralize('hint', counts.hint))}, ${counts.info} ${ux.colorize(SEVERITY_COLORS.info, pluralize('info', counts.info))}${erroredCount}.`,
    ),
  );

  return lines.join('\n').trimEnd();
}
