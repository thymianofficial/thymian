import { getHeader, type HttpRequest } from '@thymian/core';
import {
  addTransaction,
  createHttpRequest,
  createHttpResponse,
  createOptionalParameter,
  createThymianFormat,
} from '@thymian/core-testing';
import { createRuleTester } from '@thymian/rules-testing';
import { describe, expect, it } from 'vitest';

import { runTestRuleCases } from '../../../../test/run-test-rule.js';
import rule from './origin-server-should-send-400-for-unsupported-partial-put.rule.js';

// A PUT on /rockets/apollo, optionally documenting a Content-Range request
// header: the rule's signal that the operation supports partial PUT.
function putRequest({ contentRange = false } = {}) {
  return createHttpRequest({
    method: 'put',
    path: '/rockets/apollo',
    headers: contentRange ? { 'Content-Range': createOptionalParameter() } : {},
  });
}

function described(
  statusCode: number,
  siblings: number[] = [],
  { contentRange = false } = {},
) {
  return {
    req: putRequest({ contentRange }),
    res: createHttpResponse({ statusCode }),
    siblings: siblings.map((code) => createHttpResponse({ statusCode: code })),
  };
}

// Answers the seeding request with `seedStatus` and the replay, which carries
// Content-Range, with `replayStatus`.
function server(replayStatus: number, seedStatus = 200) {
  return (request: HttpRequest) => ({
    statusCode:
      getHeader(request.headers ?? {}, 'content-range') === undefined
        ? seedStatus
        : replayStatus,
    headers: {},
    trailers: {},
    duration: 0,
  });
}

describe('rfc9110/origin-server-should-send-400-for-unsupported-partial-put (test)', () => {
  it.each([401, 403, 404, 409, 302, 500])(
    'does not probe a PUT declared %i',
    async (statusCode) => {
      const { results, cases } = await runTestRuleCases(
        rule,
        described(statusCode),
        server(200, statusCode),
      );

      expect(cases).toEqual([]);
      expect(results).toEqual([]);
    },
  );

  it.each([
    [200, 'was accepted with 200, risking data loss'],
    [206, 'was accepted with 206, risking data loss'],
    [422, 'was refused with 422 instead of 400'],
  ])(
    'reports a PUT declared 200 whose ranged replay is answered %i, on the replay',
    async (replayStatus, message) => {
      const { results, cases } = await runTestRuleCases(
        rule,
        described(200),
        server(replayStatus),
      );

      const replayId =
        cases[0]?.steps[1]?.transactions[0]?.source?.transactionId;

      expect(replayId).toEqual(expect.any(String));
      expect(results).toEqual([
        expect.objectContaining({
          location: { elementType: 'edge', elementId: replayId },
          violation: { message: expect.stringContaining(message) },
        }),
      ]);
    },
  );

  it('passes a PUT declared 200 whose ranged replay is answered 400', async () => {
    const { results, cases } = await runTestRuleCases(
      rule,
      described(200),
      server(400),
    );

    expect(cases.map((c) => c.status)).toEqual(['passed']);
    expect(results).toEqual([]);
  });

  it('keeps the seeding step gated on the declared status', async () => {
    const { results, cases } = await runTestRuleCases(
      rule,
      described(200),
      server(200, 500),
    );

    expect(cases.map((c) => c.status)).toEqual(['skipped']);
    expect(results).toEqual([]);
  });

  it('probes a PUT operation that declares a 206', async () => {
    const { results, cases } = await runTestRuleCases(
      rule,
      described(200, [206]),
      server(200),
    );

    expect(cases).not.toEqual([]);
    expect(results).toEqual([
      expect.objectContaining({
        violation: {
          message: expect.stringContaining('was accepted with 200'),
        },
      }),
    ]);
  });

  it('does not probe a PUT operation that documents a Content-Range request header', async () => {
    const { results, cases } = await runTestRuleCases(
      rule,
      described(200, [], { contentRange: true }),
      server(200),
    );

    expect(cases).toEqual([]);
    expect(results).toEqual([]);
  });
});

describe('rfc9110/origin-server-should-send-400-for-unsupported-partial-put (static)', () => {
  const ruleTester = createRuleTester(rule);

  it('flags, once, a PUT that documents neither Content-Range nor a 400', async () => {
    const format = createThymianFormat();
    const ok = addTransaction(
      format,
      putRequest(),
      createHttpResponse({ statusCode: 200 }),
    );
    addTransaction(
      format,
      putRequest(),
      createHttpResponse({ statusCode: 404 }),
    );

    const executions = await ruleTester.runLint(format);

    expect(executions.filter((e) => e.status === 'failed')).toMatchObject([
      {
        location: { elementId: ok },
        message: expect.stringContaining(
          'document Content-Range if this operation supports partial PUT',
        ),
      },
    ]);
  });

  it('flags a PUT that declares 206 but no 400', async () => {
    const format = createThymianFormat();
    const partial = addTransaction(
      format,
      putRequest(),
      createHttpResponse({ statusCode: 206 }),
    );

    const executions = await ruleTester.runLint(format);

    expect(executions.filter((e) => e.status === 'failed')).toMatchObject([
      { location: { elementId: partial } },
    ]);
  });

  it.each([
    ['declares a 400', createHttpResponse({ statusCode: 400 })],
    [
      'declares only 4XX',
      createHttpResponse({ statusCode: 400, derivedFromRange: '4XX' }),
    ],
  ])('passes a PUT that %s', async (_name, badRequest) => {
    const format = createThymianFormat();
    addTransaction(
      format,
      putRequest(),
      createHttpResponse({ statusCode: 200 }),
    );
    addTransaction(format, putRequest(), badRequest);

    const executions = await ruleTester.runLint(format);

    expect(executions.map((e) => e.status)).not.toContain('failed');
  });

  it('passes a PUT that documents a Content-Range request header', async () => {
    const format = createThymianFormat();
    addTransaction(
      format,
      putRequest({ contentRange: true }),
      createHttpResponse({ statusCode: 200 }),
    );

    const executions = await ruleTester.runLint(format);

    expect(executions.map((e) => e.status)).not.toContain('failed');
  });
});
