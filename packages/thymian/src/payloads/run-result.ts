import { collectSeverityCounts, isListedInTerminal } from '@thymian/common-cli';
import {
  buildRuleIndex,
  createLocationResolver,
  type Execution,
  type FindingRecord,
  type LocationResolver,
  type Report,
  resolveExecutionSeverity,
  type RuleDescriptor,
  type ToolRun,
} from '@thymian/core';
import { type Static, type TObject, Type } from 'typebox';

const Severity = Type.Union([
  Type.Literal('error'),
  Type.Literal('warn'),
  Type.Literal('hint'),
  Type.Literal('info'),
]);

const Finding = Type.Object(
  {
    kind: Type.Union([
      Type.Literal('informational'),
      Type.Literal('assertion-success'),
      Type.Literal('assertion-failure'),
      Type.Literal('rule-violation'),
    ]),
    title: Type.String(),
    expected: Type.Optional(Type.Unknown()),
    actual: Type.Optional(Type.Unknown()),
  },
  {
    description:
      'A finding the terminal shows. `expected` and `actual` come with an `assertion-failure` that has both.',
  },
);

const ExecutionFields = {
  ruleId: Type.Optional(Type.String()),
  status: Type.Union([Type.Literal('failed'), Type.Literal('skipped')]),
  severity: Type.Optional(Severity),
  message: Type.Optional(
    Type.String({
      description:
        "The status's reason, or, without one, the rule's summary or description: the text the terminal shows.",
    }),
  ),
  durationMilliseconds: Type.Optional(Type.Number()),
};

const LeafExecution = Type.Object(
  {
    ...ExecutionFields,
    location: Type.String({
      description: 'The location as the terminal renders it.',
    }),
    findings: Type.Array(Finding),
  },
  { description: 'A failed or skipped lint or analyze Execution.' },
);

const TestCaseExecution = Type.Object(
  {
    ...ExecutionFields,
    name: Type.String({ description: 'The test case.' }),
    findings: Type.Array(Finding, {
      description:
        'The findings of a test case with one step. Empty when it has more.',
    }),
    steps: Type.Optional(
      Type.Array(
        Type.Object({
          name: Type.String(),
          location: Type.String({
            description: 'The location as the terminal renders it.',
          }),
          findings: Type.Array(Finding),
        }),
        { description: 'The steps of a test case with more than one.' },
      ),
    ),
  },
  { description: 'A failed or skipped test case.' },
);

const Run = Type.Union([
  Type.Object({
    tool: Type.String(),
    runType: Type.Union([Type.Literal('lint'), Type.Literal('analyze')]),
    executions: Type.Array(LeafExecution),
  }),
  Type.Object({
    tool: Type.String(),
    runType: Type.Literal('test'),
    executions: Type.Array(TestCaseExecution),
  }),
]);

const runResultFields = {
  summary: Type.Object(
    {
      errors: Type.Integer(),
      warnings: Type.Integer(),
      hints: Type.Integer(),
      infos: Type.Integer(),
    },
    { description: 'The failed Executions per severity.' },
  ),
  runs: Type.Array(Run, {
    description:
      'Each run of the Report, with the Executions the terminal lists: failed and skipped, in Report order. Passed and notApplicable ones are left out (ADR-0033).',
  }),
};

function runResultPayload(command: string): TObject<typeof runResultFields> {
  return Type.Object(runResultFields, {
    title: `thymian ${command} --json`,
    description:
      'What the command shows in the terminal, as data (ADR-0035). The Report itself is not printed; the json formatter writes it as a Report File.',
  });
}

/** The Command Document of `thymian lint --json` (ADR-0035). */
export const LintPayload = runResultPayload('lint');
/** The Command Document of `thymian test --json` (ADR-0035). */
export const TestPayload = runResultPayload('test');
/** The Command Document of `thymian analyze --json` (ADR-0035). */
export const AnalyzePayload = runResultPayload('analyze');

/** The payload `lint`, `test` and `analyze` print under `--json`. */
export type RunResultPayload = Static<typeof LintPayload>;
type RunResult = RunResultPayload['runs'][number];
type PayloadFinding = Static<typeof Finding>;
type PayloadExecutionFields = Pick<
  Static<typeof LeafExecution>,
  keyof typeof ExecutionFields
>;

const SHOWN_FINDING_KINDS: ReadonlySet<string> = new Set([
  'informational',
  'assertion-success',
  'assertion-failure',
  'rule-violation',
]);

/**
 * The findings the terminal renders, as data. A `rule-violation` repeats the
 * status line, so the terminal shows it only on the steps of a test case with
 * more than one; `withRuleViolations` says whether this is such a step.
 */
function toFindings(
  findings: FindingRecord[],
  withRuleViolations: boolean,
): PayloadFinding[] {
  return findings.flatMap((finding): PayloadFinding[] => {
    if (
      !SHOWN_FINDING_KINDS.has(finding.kind) ||
      (finding.kind === 'rule-violation' && !withRuleViolations)
    ) {
      return [];
    }

    const shown: PayloadFinding = {
      kind: finding.kind as PayloadFinding['kind'],
      title: finding.title,
    };
    if (finding.kind === 'assertion-failure') {
      const { expected, actual } = finding as {
        expected?: unknown;
        actual?: unknown;
      };
      if (expected !== undefined && actual !== undefined) {
        shown.expected = expected;
        shown.actual = actual;
      }
    }
    return [shown];
  });
}

function toExecutionFields(
  execution: Execution,
  ruleIndex: ReadonlyMap<string, RuleDescriptor>,
): PayloadExecutionFields {
  const { status } = execution;
  const rule = execution.ruleId ? ruleIndex.get(execution.ruleId) : undefined;
  const reason = 'reason' in status ? status.reason : undefined;
  const message = reason ?? rule?.summary?.text ?? rule?.description?.text;
  const severity = resolveExecutionSeverity(execution, ruleIndex);

  return {
    ...(execution.ruleId !== undefined ? { ruleId: execution.ruleId } : {}),
    status: status.kind === 'failed' ? 'failed' : 'skipped',
    ...(severity !== undefined ? { severity } : {}),
    ...(message !== undefined ? { message } : {}),
    ...('durationMilliseconds' in status &&
    status.durationMilliseconds !== undefined
      ? { durationMilliseconds: status.durationMilliseconds }
      : {}),
  };
}

function toRun(run: ToolRun, resolveLocation: LocationResolver): RunResult {
  const ruleIndex = buildRuleIndex(run.rules);
  const at = (location: Parameters<LocationResolver>[0]) =>
    resolveLocation(location, run.thymianFormatVersion);

  if (run.runType === 'test') {
    return {
      tool: run.tool.name,
      runType: 'test',
      executions: (run.executions ?? [])
        .filter(isListedInTerminal)
        .map((execution) => {
          const [onlyStep, ...more] = execution.steps;
          return {
            ...toExecutionFields(execution, ruleIndex),
            name: execution.name,
            findings:
              onlyStep && more.length === 0
                ? toFindings(onlyStep.findings, false)
                : [],
            ...(more.length > 0
              ? {
                  steps: execution.steps.map((step) => ({
                    name: step.name,
                    location: at(step.location),
                    findings: toFindings(step.findings, true),
                  })),
                }
              : {}),
          };
        }),
    };
  }

  return {
    tool: run.tool.name,
    runType: run.runType,
    executions: (run.executions ?? [])
      .filter(isListedInTerminal)
      .map((execution) => ({
        ...toExecutionFields(execution, ruleIndex),
        location: at(execution.location),
        findings: toFindings(execution.findings, false),
      })),
  };
}

/**
 * The payload of `lint`, `test` and `analyze` under `--json`: what the
 * terminal shows for the Report, as data (ADR-0035 §2). It lists the
 * Executions the terminal lists, with the location, severity and message the
 * terminal renders, and the summary counts.
 */
export function toRunResultPayload(report: Report): RunResultPayload {
  const resolveLocation = createLocationResolver(report);
  const counts = collectSeverityCounts(report);

  return {
    summary: {
      errors: counts.error,
      warnings: counts.warn,
      hints: counts.hint,
      infos: counts.info,
    },
    runs: report.runs.map((run) => toRun(run, resolveLocation)),
  };
}
