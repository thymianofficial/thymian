import {
  type AnalyzeExecution,
  type CapturedTrace,
  type CapturedTransaction,
  constant,
  createLocationResolver,
  createReport,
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
import { createHttpRequest, createHttpResponse } from '@thymian/core-testing';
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

  it('renders an Undocumented Request in the report by the media type it was sent with', async () => {
    const thymian = new Thymian();
    await thymian.register(httpAnalyzerPlugin, {}).ready();

    const format = new ThymianFormat();
    format.addHttpTransaction(
      createHttpRequest({
        method: 'POST',
        path: '/v2/clock',
        host: 'api.example.com',
        mediaType: 'application/json',
      }),
      createHttpResponse({ statusCode: 200, mediaType: 'application/json' }),
      'test-source',
    );
    const exported = format.export();
    const rule = httpRule('test/undocumented-request')
      .severity('error')
      .type('analytics')
      .rule((ctx) =>
        ctx.validateHttpTransactions({
          appliesTo: constant(true),
          violatedWhen: (_request, _response, location) => [
            { location, violation: { message: 'undocumented' }, findings: [] },
          ],
        }),
      )
      .done();

    const runs = await thymian.emitter.emitAction(
      'core.analyze',
      {
        rules: [rule],
        rulesConfig: {},
        format: exported,
        traffic: {
          transactions: [
            {
              request: {
                data: {
                  origin: 'https://api.example.com',
                  path: '/v2/clock',
                  method: 'POST',
                  headers: { 'content-type': 'text/plain' },
                  body: 'noon',
                },
                meta: {},
              },
              response: {
                data: {
                  statusCode: 415,
                  headers: {},
                  trailers: {},
                  duration: 0,
                },
                meta: {},
              },
            },
          ],
          traces: [],
        },
      },
      { strategy: 'first' },
    );

    const [run] = runs;
    const resolve = createLocationResolver(
      createReport(runs, { [exported.attributes.hash]: exported }),
    );

    expect(run?.executions).toHaveLength(1);
    expect(
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      resolve(run!.executions[0]!.location, run!.thymianFormatVersion),
    ).toBe('POST /v2/clock (text/plain)');

    await thymian.close();
  });
});
