import { describe, expect, it } from 'vitest';

import { ThymianFormat } from '../src/index.js';
import {
  createReport,
  createToolRun,
  executionsFromRunRulesResult,
  httpTestResultToRuleFindings,
  rulesToRuleDescriptors,
} from '../src/report/index.js';
import { httpRule } from '../src/rules/rule-builder.js';

describe('report builders', () => {
  it('creates reports and tool runs with generated identifiers', () => {
    const run = createToolRun({
      tool: { name: 'tool' },
      runType: 'lint',
      executions: [],
    });

    const report = createReport([run]);

    expect(run.runId).toBeTruthy();
    expect(run.runAt).toContain('T');
    expect(report.reportId).toBeTruthy();
  });

  it('maps http test results to rule findings (test-case outcomes are status now)', () => {
    const findings = httpTestResultToRuleFindings([
      {
        type: 'assertion-failure',
        message: 'status should match',
        expected: 200,
        actual: 500,
      },
      {
        type: 'skip',
        message: 'skipped case',
        reason: 'missing dependency',
      },
    ]);

    expect(findings).toHaveLength(2);
    // Findings carry no severity — it is resolved from the execution's ruleId/status.
    expect(findings[0]).toMatchObject({
      kind: 'assertion-failure',
    });
    expect(findings[0]).not.toHaveProperty('severity');
    // `skip`/`timeout`/`invalid-transaction` are dead in the lint/analyze path
    // and map defensively to `informational` (test-case outcomes are `status`).
    expect(findings[1]).toMatchObject({ kind: 'informational' });
  });

  describe('executionsFromRunRulesResult', () => {
    const rule = httpRule('rfc9110/example')
      .severity('error')
      .type('analytics')
      .summary('Example summary')
      .rule(() => [])
      .done();
    const format = new ThymianFormat();

    it('maps a violation to a failed status', () => {
      const executions = executionsFromRunRulesResult(
        {
          'rfc9110/example': {
            diagnostics: undefined,
            ruleFnResult: [
              {
                location: 'custom/loc',
                violation: { message: 'boom' },
                findings: [],
              },
            ],
          },
        },
        [rule],
        format,
      );

      expect(executions).toHaveLength(1);
      expect(executions[0]).toMatchObject({
        kind: 'lint',
        ruleId: 'rfc9110/example',
        status: { kind: 'failed', reason: 'boom' },
        findings: [],
      });
      // Severity is not stored on the status; it resolves from the ruleId.
      expect(
        (executions[0]?.status as { severity?: unknown }).severity,
      ).toBeUndefined();
    });

    it('surfaces findings on a passing result with no violation', () => {
      const executions = executionsFromRunRulesResult(
        {
          'rfc9110/example': {
            diagnostics: undefined,
            ruleFnResult: [
              {
                location: 'custom/loc',
                findings: [{ kind: 'assertion-success', title: 'ok' }],
              },
            ],
          },
        },
        [rule],
        format,
      );

      expect(executions).toHaveLength(1);
      expect(executions[0]?.status.kind).toBe('passed');
      expect((executions[0] as { findings: unknown[] }).findings).toEqual([
        expect.objectContaining({ kind: 'assertion-success', title: 'ok' }),
      ]);
    });

    it('keeps detail findings alongside a violation status (no synthetic rule-violation)', () => {
      const executions = executionsFromRunRulesResult(
        {
          'rfc9110/example': {
            diagnostics: undefined,
            ruleFnResult: [
              {
                location: 'custom/loc',
                violation: { message: 'boom' },
                findings: [{ kind: 'assertion-failure', title: 'bad' }],
              },
            ],
          },
        },
        [rule],
        format,
      );

      expect(executions).toHaveLength(1);
      expect(executions[0]?.status.kind).toBe('failed');
      const findings = (executions[0] as { findings: { kind: string }[] })
        .findings;
      expect(findings.map((f) => f.kind)).toEqual(['assertion-failure']);
    });

    it('emits a passed execution for a pure-pass result', () => {
      const executions = executionsFromRunRulesResult(
        {
          'rfc9110/example': {
            diagnostics: undefined,
            ruleFnResult: [{ location: 'custom/loc', findings: [] }],
          },
        },
        [rule],
        format,
      );

      expect(executions).toHaveLength(1);
      expect(executions[0]?.status.kind).toBe('passed');
      expect((executions[0] as { findings: unknown[] }).findings).toEqual([]);
    });

    it('maps a rule-skip-only result to a skipped status', () => {
      const executions = executionsFromRunRulesResult(
        {
          'rfc9110/example': {
            diagnostics: undefined,
            ruleFnResult: [
              {
                location: 'custom/loc',
                findings: [
                  { kind: 'rule-skip', title: 'skip', reason: 'no endpoint' },
                ],
              },
            ],
          },
        },
        [rule],
        format,
      );

      expect(executions).toHaveLength(1);
      expect(executions[0]?.status).toMatchObject({
        kind: 'skipped',
        reason: 'no endpoint',
      });
      // rule-skip is a producer signal, never a report finding.
      expect((executions[0] as { findings: unknown[] }).findings).toEqual([]);
    });

    it('maps a rule-skip alongside another finding to skipped, not passed', () => {
      const executions = executionsFromRunRulesResult(
        {
          'rfc9110/example': {
            diagnostics: undefined,
            ruleFnResult: [
              {
                location: 'custom/loc',
                findings: [
                  { kind: 'rule-skip', title: 'skip', reason: 'no endpoint' },
                  { kind: 'informational', title: 'noted', message: 'fyi' },
                ],
              },
            ],
          },
        },
        [rule],
        format,
      );

      expect(executions).toHaveLength(1);
      expect(executions[0]?.status).toMatchObject({
        kind: 'skipped',
        reason: 'no endpoint',
      });
      // The co-occurring informational finding is not discarded.
      const findings = (executions[0] as { findings: { kind: string }[] })
        .findings;
      expect(findings.map((f) => f.kind)).toEqual(['informational']);
    });

    it('joins multiple rule-skip reasons on a single entry', () => {
      const executions = executionsFromRunRulesResult(
        {
          'rfc9110/example': {
            diagnostics: undefined,
            ruleFnResult: [
              {
                location: 'custom/loc',
                findings: [
                  { kind: 'rule-skip', title: 'skip 1', reason: 'reason A' },
                  { kind: 'rule-skip', title: 'skip 2', reason: 'reason B' },
                ],
              },
            ],
          },
        },
        [rule],
        format,
      );

      expect(executions[0]?.status).toMatchObject({
        kind: 'skipped',
        reason: 'reason A; reason B',
      });
    });

    it('marks the execution kind as analyze when requested', () => {
      const executions = executionsFromRunRulesResult(
        {
          'rfc9110/example': {
            diagnostics: undefined,
            ruleFnResult: [{ location: 'custom/loc', findings: [] }],
          },
        },
        [rule],
        format,
        'analyze',
      );

      expect(executions[0]?.kind).toBe('analyze');
    });

    it('falls back to the rule summary when the violation has no message', () => {
      const executions = executionsFromRunRulesResult(
        {
          'rfc9110/example': {
            diagnostics: undefined,
            ruleFnResult: [
              { location: 'custom/loc', violation: {}, findings: [] },
            ],
          },
        },
        [rule],
        format,
      );

      expect(executions[0]?.status).toMatchObject({
        kind: 'failed',
        reason: 'Example summary',
      });
    });

    it('reports a result a rule broke on errored, at its location', () => {
      const executions = executionsFromRunRulesResult(
        {
          'rfc9110/example': {
            diagnostics: undefined,
            ruleFnResult: [
              {
                location: 'GET /users → 200',
                findings: [],
                error: new TypeError('x is undefined'),
              },
            ],
          },
        },
        [rule],
        format,
      );

      expect(executions).toEqual([
        {
          kind: 'lint',
          ruleId: 'rfc9110/example',
          location: { type: 'custom', value: 'GET /users → 200' },
          status: {
            kind: 'errored',
            name: 'TypeError',
            message: 'x is undefined',
          },
          findings: [],
        },
      ]);
    });

    it('reports a result at a location that names nothing in the format errored, outside any transaction', () => {
      const executions = executionsFromRunRulesResult(
        {
          'rfc9110/example': {
            diagnostics: undefined,
            ruleFnResult: [
              {
                location: { elementType: 'edge', elementId: 'no-such-edge' },
                violation: {},
                findings: [],
              },
              { location: 'custom/loc', findings: [] },
            ],
          },
        },
        [rule],
        format,
      );

      expect(executions).toEqual([
        expect.objectContaining({
          location: { type: 'custom', value: 'outside any transaction' },
          status: {
            kind: 'errored',
            name: 'InvalidRuleViolationLocationError',
            message:
              'Invalid rule violation location for rule rfc9110/example.',
          },
        }),
        expect.objectContaining({ status: { kind: 'passed' } }),
      ]);
    });
  });

  describe('rulesToRuleDescriptors', () => {
    it('maps rule metadata to rule descriptors', () => {
      const rule = httpRule('rfc9110/example')
        .severity('warn')
        .type('static', 'test')
        .description('Longer rule description')
        .summary('Short summary')
        .explanation('Detailed explanation')
        .url('https://example.com/docs/example')
        .rule(() => [])
        .done();

      expect(rulesToRuleDescriptors([rule], 'test')).toEqual([
        {
          id: 'rfc9110/example',
          severity: 'warn',
          description: { text: 'Longer rule description' },
          summary: { text: 'Short summary' },
          explanation: { text: 'Detailed explanation' },
          helpUri: 'https://example.com/docs/example',
        },
      ]);
    });

    it('omits optional descriptor fields that are not set on the rule', () => {
      const rule = httpRule('rfc9110/minimal')
        .severity('error')
        .type('test')
        .rule(() => [])
        .done();

      expect(rulesToRuleDescriptors([rule], 'test')).toEqual([
        { id: 'rfc9110/minimal', severity: 'error' },
      ]);
    });

    it('filters rules that are turned off or informational-only', () => {
      const offRule = httpRule('rfc9110/disabled')
        .severity('off')
        .type('test')
        .rule(() => [])
        .done();
      const informationalRule = httpRule('rfc9110/info-only')
        .severity('warn')
        .type('informational', 'nothing-to-check', 'documentation-only')
        .done();
      const activeRule = httpRule('rfc9110/active')
        .severity('hint')
        .type('test')
        .rule(() => [])
        .done();

      expect(
        rulesToRuleDescriptors(
          [offRule, informationalRule, activeRule],
          'test',
        ),
      ).toEqual([{ id: 'rfc9110/active', severity: 'hint' }]);
    });

    it('excludes rules that the adapter mode does not run', () => {
      const staticOnlyRule = httpRule('rfc9110/static-only')
        .severity('warn')
        .type('static')
        .rule(() => [])
        .done();
      const testRule = httpRule('rfc9110/test-only')
        .severity('error')
        .type('test')
        .rule(() => [])
        .done();

      expect(
        rulesToRuleDescriptors([staticOnlyRule, testRule], 'test'),
      ).toEqual([{ id: 'rfc9110/test-only', severity: 'error' }]);
    });
  });
});
