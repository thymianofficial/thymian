import { join } from 'node:path';

import {
  createAnalyzeExecution,
  createLintExecution,
  createReport,
  createTestCaseExecution,
  createTestStep,
  createToolRun,
  NoopLogger,
  type RuleDescriptor,
} from '@thymian/core';
import { describe, expect, it } from 'vitest';

import { analyze } from '../src/formatter.js';
import { reportToCsvLines } from '../src/formatters/csv.js';
import { MarkdownFormatter } from '../src/formatters/markdown.js';

const rules: RuleDescriptor[] = [
  {
    id: 'rfc9110/host',
    severity: 'error',
    name: 'Host header required',
    summary: { text: 'Requests must carry a Host header' },
    helpUri: 'https://example.com/rules/host',
  },
];

// A lint run (failed/passed/skipped executions) plus a test run whose cases
// carry their outcome as `status` and their detail on step findings.
const report = createReport([
  createToolRun({
    tool: { name: '@thymian/plugin-http-linter' },
    runType: 'lint',
    rules,
    executions: [
      createLintExecution({
        location: { type: 'custom', value: 'GET /pets' },
        ruleId: 'rfc9110/host',
        status: { kind: 'failed', reason: 'Missing Host header' },
      }),
      createLintExecution({
        location: { type: 'custom', value: 'GET /cats' },
        ruleId: 'rfc9110/host',
        status: { kind: 'passed' },
        findings: [{ id: 'info-1', kind: 'informational', title: 'noted' }],
      }),
      createLintExecution({
        location: { type: 'custom', value: 'GET /dogs' },
        ruleId: 'rfc9110/host',
        status: { kind: 'skipped', reason: 'rule disabled in config' },
      }),
    ],
  }),
  createToolRun({
    tool: { name: '@thymian/plugin-http-tester' },
    runType: 'test',
    rules,
    executions: [
      createTestCaseExecution({
        name: 'GET /pets returns 200',
        ruleId: 'rfc9110/host',
        status: { kind: 'passed', durationMilliseconds: 12 },
        steps: [
          createTestStep({
            name: 'Step 1',
            location: { type: 'custom', value: 'GET /pets' },
            findings: [
              { id: 'as-1', kind: 'assertion-success', title: 'status is 200' },
            ],
          }),
        ],
      }),
      createTestCaseExecution({
        name: 'POST /pets fails',
        ruleId: 'rfc9110/host',
        status: {
          kind: 'failed',
          reason: 'assertion failed',
          durationMilliseconds: 34,
        },
        steps: [
          createTestStep({
            name: 'Step 1',
            location: { type: 'custom', value: 'POST /pets' },
            findings: [
              {
                id: 'af-1',
                kind: 'assertion-failure',
                title: 'status mismatch',
                expected: 200,
                actual: 500,
              },
            ],
          }),
        ],
      }),
      createTestCaseExecution({
        name: 'DELETE /pets skipped',
        ruleId: 'rfc9110/host',
        status: { kind: 'skipped', reason: 'no auth token' },
        steps: [],
      }),
    ],
  }),
]);

describe('analyze statistics', () => {
  it('counts statuses, resolved severities and surviving finding kinds', () => {
    const { statistics } = analyze([report]);

    // passed: lint /cats + test GET; failed: lint /pets + test POST;
    // skipped: lint /dogs + test DELETE.
    expect(statistics.statusCounts).toEqual({
      passed: 2,
      failed: 2,
      skipped: 2,
      notApplicable: 0,
      errored: 0,
    });
    // Each failed execution counted once at its resolved severity (host=error).
    expect(statistics.severityCounts).toEqual({
      error: 2,
      warn: 0,
      hint: 0,
      info: 0,
    });
    // Only surviving finding kinds remain.
    expect(statistics.kindCounts).toEqual({
      informational: 1,
      'assertion-success': 1,
      'assertion-failure': 1,
    });
    expect(statistics.numberOfFindings).toBe(3);
  });
});

describe('CSV flattening', () => {
  it('emits a row per execution and per finding', () => {
    const lines = reportToCsvLines(report);

    // A failed lint execution keeps a row even though it has no findings.
    const failedExecution = lines.find(
      (l) => l.includes(',execution,failed,') && l.includes('GET /pets'),
    );
    expect(failedExecution).toBeDefined();
    expect(failedExecution).toContain('error');

    // The assertion-failure finding carries its expected/actual detail.
    // Match the finding_id as a full CSV column — a bare substring match can
    // collide with random run UUIDs (e.g. '431273af-181a-…' contains 'af-1').
    const assertion = lines.find((l) => l.includes(',af-1,'));
    expect(assertion).toContain('finding');
    expect(assertion).toContain('expected=200');
  });
});

describe('MarkdownFormatter rendering', () => {
  it('renders the human layout for lint status rows and test step findings', async () => {
    const formatter = new MarkdownFormatter(new NoopLogger());
    formatter.init({ cwd: join(process.cwd(), 'tmp', 'formatters') });
    await formatter.report(report);

    const output = (await formatter.flush()) ?? '';

    // The rule has a `helpUri`, so the rule cell renders as a linked code label
    // (an HTML anchor, so a `helpUri` containing `)`/whitespace can't break out).
    const ruleLink =
      '<a href="https://example.com/rules/host"><code>rfc9110/host</code></a>';
    expect(output).toContain('### GET /pets');
    expect(output).toContain(
      `| error | failed | ${ruleLink} | Missing Host header |`,
    );
    expect(output).toContain('### GET /dogs');
    expect(output).toContain(
      `|  | skipped | ${ruleLink} | rule disabled in config |`,
    );
    expect(output).toContain('### POST /pets fails · _✖ failed_');
    expect(output).toContain('— expected: 200, actual: 500');
    expect(output).not.toContain('GET /pets returns 200');
    // GET /cats passed but carries an informational finding: it gets its own
    // row, and the finding — which has no `message` — falls back to its
    // (always-present) title in the collapsed block beneath the table.
    expect(output).toContain(
      `|  | passed | ${ruleLink} | Requests must carry a Host header |`,
    );
    expect(output).toContain('| info | noted |');
  });
});

describe('notApplicable executions (ADR-0030)', () => {
  // A rule that applied to nothing (one case without steps) and a case whose
  // live response fell outside the rule's applicability (a case with a step).
  const notApplicableReport = createReport([
    createToolRun({
      tool: { name: '@thymian/plugin-http-tester' },
      runType: 'test',
      rules,
      executions: [
        createTestCaseExecution({
          name: 'no applicable transaction',
          ruleId: 'rfc9110/host',
          status: {
            kind: 'notApplicable',
            reason: 'The input has no transaction this rule applies to.',
          },
          steps: [],
        }),
        createTestCaseExecution({
          name: 'POST /pets ruled out',
          ruleId: 'rfc9110/host',
          status: { kind: 'notApplicable' },
          steps: [
            createTestStep({
              name: 'Step 1',
              location: { type: 'custom', value: 'POST /pets' },
              findings: [],
            }),
          ],
        }),
        createTestCaseExecution({
          name: 'GET /pets returns 200',
          ruleId: 'rfc9110/host',
          status: { kind: 'passed' },
          steps: [],
        }),
      ],
    }),
  ]);

  it('counts them in the statistics, never as a severity', () => {
    const { statistics } = analyze([notApplicableReport]);

    expect(statistics.statusCounts).toEqual({
      passed: 1,
      failed: 0,
      skipped: 0,
      notApplicable: 2,
      errored: 0,
    });
    expect(statistics.severityCounts).toEqual({
      error: 0,
      warn: 0,
      hint: 0,
      info: 0,
    });
  });

  it('gives each one a CSV row with its status and reason', () => {
    const rows = reportToCsvLines(notApplicableReport).filter((line) =>
      line.includes(',execution,notApplicable,'),
    );

    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain(
      'The input has no transaction this rule applies to.',
    );
  });

  it('lists the rule-level one with its reason and only counts the case-level one in markdown', async () => {
    const formatter = new MarkdownFormatter(new NoopLogger());
    formatter.init({ cwd: join(process.cwd(), 'tmp', 'formatters-na') });
    await formatter.report(notApplicableReport);

    const output = (await formatter.flush()) ?? '';

    expect(output).toContain(
      '| @thymian/plugin-http-tester | test | ✖ 0 failed · ⏭ 0 skipped · ∅ 2 not applicable · ✓ 1 passed |',
    );
    expect(output).toContain(
      '### no applicable transaction · _∅ notApplicable_',
    );
    expect(output).toContain(
      'The input has no transaction this rule applies to.',
    );
    expect(output).not.toContain('POST /pets ruled out');
  });
});

describe('errored executions (ADR-0034)', () => {
  const erroredReport = createReport([
    createToolRun({
      tool: { name: '@thymian/plugin-http-analyzer' },
      runType: 'analyze',
      rules,
      executions: [
        createAnalyzeExecution({
          ruleId: 'rfc9110/host',
          location: { type: 'custom', value: 'GET /videos' },
          status: {
            kind: 'errored',
            name: 'RangeError',
            message: 'bytes=0- is out of range',
          },
        }),
        createAnalyzeExecution({
          ruleId: 'rfc9110/host',
          location: { type: 'custom', value: 'GET /users' },
          status: { kind: 'passed' },
        }),
      ],
    }),
  ]);

  it('counts them in the statistics, never as a severity', () => {
    const { statistics } = analyze([erroredReport]);

    expect(statistics.statusCounts).toMatchObject({ errored: 1, passed: 1 });
    expect(statistics.severityCounts).toEqual({
      error: 0,
      warn: 0,
      hint: 0,
      info: 0,
    });
  });

  it('gives each one a CSV row at its location, with its error as the message', () => {
    const rows = reportToCsvLines(erroredReport).filter((line) =>
      line.includes(',execution,errored,'),
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('GET /videos');
    expect(rows[0]).toContain('RangeError: bytes=0- is out of range');
  });

  it('renders each one in markdown at its location, as errored with its error, and counts it in the overview', async () => {
    const formatter = new MarkdownFormatter(new NoopLogger());
    formatter.init({ cwd: join(process.cwd(), 'tmp', 'formatters-errored') });
    await formatter.report(erroredReport);

    const output = (await formatter.flush()) ?? '';

    expect(output).toContain(
      '| @thymian/plugin-http-analyzer | analyze | ✖ 0 failed · ⏭ 0 skipped · ∅ 0 not applicable · ⊗ 1 errored · ✓ 1 passed |',
    );
    expect(output).toContain('GET /videos');
    expect(output).toMatch(
      /\| errored \|.*\| RangeError: bytes=0- is out of range \|/,
    );
  });
});
