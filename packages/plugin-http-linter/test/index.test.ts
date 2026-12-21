import { join } from 'node:path';

import {
  httpRule,
  loadRules,
  method,
  Thymian,
  ThymianFormat,
} from '@thymian/core';
import {
  createHttpRequest,
  createHttpResponse,
  createThymianFormatWithTransaction,
  createThymianFormatWithTransactions,
} from '@thymian/core-testing';
import { describe, expect, it } from 'vitest';

import httpLinterPlugin from '../src/index.js';

describe('http-linter', { timeout: 10000 }, () => {
  it('http-linter.lint-static should return thymian reports', async () => {
    const thymian = new Thymian();
    await thymian.register(httpLinterPlugin, {}).ready();

    const rules = await loadRules(
      join(
        import.meta.dirname,
        'fixtures/rules/should-send-validator-fields.rule.mjs',
      ),
    );

    const format = createThymianFormatWithTransaction(
      createHttpRequest({ method: 'get' }),
      createHttpResponse({ statusCode: 200 }),
    );

    const result = await thymian.emitter.emitAction(
      'http-linter.lint-static',
      {
        format: format.export(),
        rules,
      },
      {
        strategy: 'first',
      },
    );

    expect(result.valid).toBeFalsy();
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({
      ruleName: 'rfc9110/server-should-send-validator-fields',
      severity: 'warn',
    });
    expect(result.runs).toHaveLength(1);
    expect(result.runs[0]?.rules).toEqual([
      {
        id: 'rfc9110/server-should-send-validator-fields',
        severity: 'warn',
      },
    ]);

    await thymian.close();
  });
  describe('a rule that breaks on one transaction (ADR-0034)', () => {
    const breaksOnOrders = httpRule('test/breaks-on-orders')
      .severity('error')
      .type('static')
      .rule((ctx) =>
        ctx.validateCommonHttpTransactions({
          appliesTo: method('get'),
          violatedWhen: (req, _res, location) => {
            if (req.path === '/orders') {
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
      .type('static')
      .rule(() => {
        throw new TypeError('rule code is broken');
      })
      .done();

    async function lint(rules = [breaksOnOrders, throwsOutright]) {
      const thymian = new Thymian();
      await thymian.register(httpLinterPlugin, {}).ready();

      const format = createThymianFormatWithTransactions([
        [
          createHttpRequest({ method: 'get', path: '/users' }),
          createHttpResponse({ statusCode: 200 }),
        ],
        [
          createHttpRequest({ method: 'get', path: '/orders' }),
          createHttpResponse({ statusCode: 200 }),
        ],
        [
          createHttpRequest({ method: 'get', path: '/pets' }),
          createHttpResponse({ statusCode: 200 }),
        ],
      ]);
      const [users, orders, pets] = format
        .getHttpTransactions()
        .map(([, , transactionId]) => transactionId);

      try {
        const result = await thymian.emitter.emitAction(
          'http-linter.lint-static',
          { format: format.export(), rules },
          { strategy: 'first' },
        );
        return { result, users, orders, pets };
      } finally {
        await thymian.close();
      }
    }

    it('reports it errored at that transaction, judges the others, and reports a rule that throws outright errored too', async () => {
      const { result, users, orders, pets } = await lint();

      expect(
        result.runs[0]?.executions?.map(({ ruleId, status, ...rest }) => ({
          ruleId,
          status,
          location: 'location' in rest ? rest.location : undefined,
        })),
      ).toEqual([
        {
          ruleId: 'test/breaks-on-orders',
          status: { kind: 'failed', reason: 'judged' },
          location: expect.objectContaining({ elementId: users }),
        },
        {
          ruleId: 'test/breaks-on-orders',
          status: {
            kind: 'errored',
            name: 'RangeError',
            message: 'bytes=0- is out of range',
          },
          location: expect.objectContaining({ elementId: orders }),
        },
        {
          ruleId: 'test/breaks-on-orders',
          status: { kind: 'failed', reason: 'judged' },
          location: expect.objectContaining({ elementId: pets }),
        },
        {
          ruleId: 'test/throws-outright',
          status: {
            kind: 'errored',
            name: 'TypeError',
            message: 'rule code is broken',
          },
          location: { type: 'custom', value: 'outside any transaction' },
        },
      ]);
    });

    it('is never valid, even without a violation', async () => {
      const { result } = await lint([throwsOutright]);

      expect(result.violations).toEqual([]);
      expect(result.valid).toBe(false);
    });
  });
});
