import {
  type AnalyzeExecution,
  type CapturedTrace,
  type CapturedTransaction,
  httpRule,
  method,
  NOT_APPLICABLE_EXECUTION_NAME,
  NOT_APPLICABLE_REASONS,
  responseHeader,
  type Rule,
  type RulesConfiguration,
  statusCode,
  Thymian,
  ThymianFormat,
} from '@thymian/core';
import { describe, expect, it } from 'vitest';

import httpAnalyzerPlugin from '../src/index.js';

describe('plugin-http-analyzer integration', () => {
  it('returns tool runs from core.analyze', async () => {
    const thymian = new Thymian();
    await thymian.register(httpAnalyzerPlugin, {}).ready();

    const runs = await thymian.emitter.emitAction(
      'core.analyze',
      {
        rules: [],
        rulesConfig: {},
        traffic: { transactions: [], traces: [] },
      },
      { strategy: 'first' },
    );

    expect(runs).toHaveLength(1);
    expect(runs[0]?.tool.name).toBe('@thymian/plugin-http-analyzer');
    // No rules or transactions → a single placeholder "analyze" execution.
    expect(runs[0]?.executions).toHaveLength(0);
    expect(runs[0]?.rules).toBeUndefined();
    // No `format` was passed, so the plugin falls back to an empty
    // ThymianFormat — its `thymianFormatVersion` must still be set to that
    // format's hash rather than left `undefined`.
    expect(runs[0]?.thymianFormatVersion).toBe(new ThymianFormat().toHash());

    await thymian.close();
  });

  it('populates ToolRun.rules from the executed rules', async () => {
    const thymian = new Thymian();
    await thymian.register(httpAnalyzerPlugin, {}).ready();

    const rule = httpRule('test/analyzer-rule')
      .severity('error')
      .type('analytics')
      .rule(() => [
        {
          location: 'example',
          violation: { message: 'violation' },
          findings: [],
        },
      ])
      .done();

    const runs = await thymian.emitter.emitAction(
      'core.analyze',
      {
        rules: [rule],
        rulesConfig: {},
        traffic: { transactions: [], traces: [] },
      },
      { strategy: 'first' },
    );

    expect(runs).toHaveLength(1);
    expect(runs[0]?.rules).toEqual([
      { id: 'test/analyzer-rule', severity: 'error' },
    ]);

    await thymian.close();
  });

  describe('a rule that applies to no recorded transaction', () => {
    const recordedGet: CapturedTransaction = {
      request: {
        data: {
          method: 'get',
          origin: 'https://api.example.com',
          path: '/users',
          headers: {},
        },
        meta: { role: 'user-agent' },
      },
      response: {
        data: { statusCode: 200, headers: {}, trailers: {}, duration: 1 },
        meta: { role: 'origin server' },
      },
    };

    async function analyze(
      rule: Rule,
      traffic: {
        transactions?: CapturedTransaction[];
        traces?: CapturedTrace[];
      } = { transactions: [recordedGet] },
      rulesConfig: RulesConfiguration = {},
    ): Promise<AnalyzeExecution[]> {
      const thymian = new Thymian();
      await thymian.register(httpAnalyzerPlugin, {}).ready();

      try {
        const runs = await thymian.emitter.emitAction(
          'core.analyze',
          { rules: [rule], rulesConfig, traffic },
          { strategy: 'first' },
        );

        return (runs[0]?.executions ?? []) as AnalyzeExecution[];
      } finally {
        await thymian.close();
      }
    }

    const notApplicable = (reason: string): AnalyzeExecution => ({
      kind: 'analyze',
      ruleId: 'test/not-applicable',
      status: { kind: 'notApplicable', reason },
      location: { type: 'custom', value: NOT_APPLICABLE_EXECUTION_NAME },
      findings: [],
    });

    it('is reported once as notApplicable, because the traffic has no transaction it applies to', async () => {
      const rule = httpRule('test/not-applicable')
        .severity('error')
        .type('analytics')
        .rule((ctx) =>
          ctx.validateCommonHttpTransactions({
            appliesTo: method('post'),
            violatedWhen: () => [],
          }),
        )
        .done();

      expect(await analyze(rule)).toEqual([
        notApplicable(NOT_APPLICABLE_REASONS.noTransaction),
      ]);
    });

    it('names skipOrigins as the cause when it excluded every transaction the rule applies to', async () => {
      const rule = httpRule('test/not-applicable')
        .severity('error')
        .type('analytics')
        .rule((ctx) =>
          ctx.validateHttpTransactions({
            appliesTo: method('get'),
            violatedWhen: () => [],
          }),
        )
        .done();

      expect(
        await analyze(
          rule,
          { transactions: [recordedGet] },
          {
            'test/not-applicable': {
              severity: 'error',
              skipOrigins: ['https://api.example.com'],
            },
          },
        ),
      ).toEqual([notApplicable(NOT_APPLICABLE_REASONS.skipOrigins)]);
    });

    it('names skipOrigins as the cause for a rule without a filtered call when it excluded every recorded transaction', async () => {
      const rule = httpRule('test/not-applicable')
        .severity('error')
        .type('analytics')
        .rule(() => [])
        .done();

      expect(
        await analyze(
          rule,
          { transactions: [recordedGet] },
          {
            'test/not-applicable': {
              severity: 'error',
              skipOrigins: ['https://api.example.com'],
            },
          },
        ),
      ).toEqual([notApplicable(NOT_APPLICABLE_REASONS.skipOrigins)]);
    });

    it('is not reported when its filter applied but found no violation', async () => {
      const rule = httpRule('test/not-applicable')
        .severity('error')
        .type('analytics')
        .rule((ctx) =>
          ctx.validateCommonHttpTransactions({
            appliesTo: statusCode(200),
            violatedWhen: responseHeader('x-forbidden'),
          }),
        )
        .done();

      expect(await analyze(rule)).toEqual([]);
    });

    it('is reported for a rule that judges traces when the traffic has no trace', async () => {
      const rule = httpRule('test/not-applicable')
        .severity('error')
        .type('analytics')
        .rule((ctx) => ctx.validateCapturedHttpTraces(() => []))
        .done();

      // Each recorded transaction is a trace of its own, so only traffic
      // without any recording has no trace.
      expect(await analyze(rule, { transactions: [], traces: [] })).toEqual([
        notApplicable(NOT_APPLICABLE_REASONS.noTransaction),
      ]);
    });

    it('is reported for a rule restricted to roles the traffic lacks', async () => {
      const rule = httpRule('test/not-applicable')
        .severity('error')
        .type('analytics')
        .appliesTo('proxy')
        .rule((ctx) =>
          ctx.validateCommonHttpTransactions({
            appliesTo: method('get'),
            violatedWhen: () => [],
          }),
        )
        .done();

      expect(await analyze(rule)).toEqual([
        notApplicable(NOT_APPLICABLE_REASONS.noTransaction),
      ]);
    });

    it('is not reported for a rule that accepted nothing but returned a result of its own', async () => {
      const rule = httpRule('test/not-applicable')
        .severity('error')
        .type('analytics')
        .rule((ctx) => [
          ...ctx.validateCommonHttpTransactions({
            appliesTo: method('post'),
            violatedWhen: () => [],
          }),
          { location: 'elsewhere', findings: [] },
        ])
        .done();

      expect(await analyze(rule)).toMatchObject([
        { status: { kind: 'passed' }, location: { value: 'elsewhere' } },
      ]);
    });
  });
  describe('a rule that breaks (ADR-0034)', () => {
    function recorded(path: string, headers = {}): CapturedTransaction {
      return {
        request: {
          data: {
            method: 'get',
            origin: 'https://api.example.com',
            path,
            headers,
          },
          meta: { role: 'user-agent' },
        },
        response: {
          data: { statusCode: 200, headers: {}, trailers: {}, duration: 1 },
          meta: { role: 'origin server' },
        },
      };
    }

    const traffic = {
      transactions: [
        recorded('/users'),
        recorded('/videos', { range: 'bytes=0-' }),
        recorded('/pets'),
      ],
    };

    const breaksOnRange = httpRule('test/breaks-on-range')
      .severity('error')
      .type('analytics')
      .rule((ctx) =>
        ctx.validateCommonHttpTransactions({
          appliesTo: method('get'),
          violatedWhen: (req, _res, location) => {
            if (req.path === '/videos') {
              throw new RangeError('bytes=0- is out of range');
            }
            return [
              { location, violation: { message: 'judged' }, findings: [] },
            ];
          },
        }),
      )
      .done();

    const throwsOutright = httpRule('test/throws-outright')
      .severity('error')
      .type('analytics')
      .rule(() => {
        throw new TypeError('rule code is broken');
      })
      .done();

    async function emit<
      Action extends 'core.analyze' | 'http-analyzer.lint-analytics',
    >(action: Action, rules: Rule[]) {
      const thymian = new Thymian();
      await thymian.register(httpAnalyzerPlugin, {}).ready();
      try {
        return action === 'core.analyze'
          ? {
              runs: await thymian.emitter.emitAction(
                'core.analyze',
                { rules, rulesConfig: {}, traffic },
                { strategy: 'first' },
              ),
              valid: undefined,
            }
          : await thymian.emitter.emitAction(
              'http-analyzer.lint-analytics',
              { rules, rulesConfig: {}, transactions: traffic.transactions },
              { strategy: 'first' },
            );
      } finally {
        await thymian.close();
      }
    }

    it('is reported errored at the recorded transaction it broke on, and the others are still judged', async () => {
      const { runs } = await emit('core.analyze', [breaksOnRange]);

      expect(
        (runs[0]?.executions as AnalyzeExecution[]).map(
          ({ status, location }) => ({ status, location }),
        ),
      ).toEqual([
        {
          status: { kind: 'failed', reason: 'judged' },
          location: {
            type: 'custom',
            value: expect.stringContaining('/users'),
          },
        },
        {
          status: {
            kind: 'errored',
            name: 'RangeError',
            message: 'bytes=0- is out of range',
          },
          location: {
            type: 'custom',
            value: expect.stringContaining('/videos'),
          },
        },
        {
          status: { kind: 'failed', reason: 'judged' },
          location: { type: 'custom', value: expect.stringContaining('/pets') },
        },
      ]);
    });

    it('is reported errored outside any transaction when it throws outright, and not also notApplicable', async () => {
      const { runs } = await emit('core.analyze', [throwsOutright]);

      expect(runs[0]?.executions).toEqual([
        {
          kind: 'analyze',
          ruleId: 'test/throws-outright',
          status: {
            kind: 'errored',
            name: 'TypeError',
            message: 'rule code is broken',
          },
          location: { type: 'custom', value: 'outside any transaction' },
          findings: [],
        },
      ]);
    });

    it('counts as having applied when it broke on a transaction', async () => {
      const breaksOnEveryOne = httpRule('test/breaks-on-every-one')
        .severity('error')
        .type('analytics')
        .rule((ctx) =>
          ctx.validateCommonHttpTransactions({
            appliesTo: method('get'),
            violatedWhen: () => {
              throw new RangeError('broken');
            },
          }),
        )
        .done();

      const { runs } = await emit('core.analyze', [breaksOnEveryOne]);

      expect(runs[0]?.executions?.map(({ status }) => status.kind)).toEqual([
        'errored',
        'errored',
        'errored',
      ]);
    });

    it('makes the lint-analytics reply invalid, even without a violation', async () => {
      const reply = await emit('http-analyzer.lint-analytics', [
        throwsOutright,
      ]);

      expect(reply.violations).toEqual([]);
      expect(reply.valid).toBe(false);
    });
  });
});
