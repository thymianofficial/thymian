import { getHeader, type HttpRequest } from '@thymian/core';
import { createHttpRequest, createHttpResponse } from '@thymian/core-testing';
import { describe, expect, it } from 'vitest';

import { runTestRuleCases } from '../../../../test/run-test-rule.js';
import rule from './origin-server-should-send-400-for-unsupported-partial-put.rule.js';

function described(statusCode: number, siblings: number[] = []) {
  return {
    req: createHttpRequest({ method: 'put', path: '/rockets/apollo' }),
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

  it('reports a PUT declared 200 whose ranged replay is answered 200, on the replay', async () => {
    const { results, cases } = await runTestRuleCases(
      rule,
      described(200),
      server(200),
    );

    const replayId = cases[0]?.steps[1]?.transactions[0]?.source?.transactionId;

    expect(replayId).toEqual(expect.any(String));
    expect(results).toEqual([
      expect.objectContaining({
        location: { elementType: 'edge', elementId: replayId },
        violation: {
          message: expect.stringContaining(
            'A PUT carrying Content-Range returned 200',
          ),
        },
      }),
    ]);
  });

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

  it('does not probe a PUT operation that declares a 206', async () => {
    const { results, cases } = await runTestRuleCases(
      rule,
      described(200, [206]),
      server(200),
    );

    expect(cases).toEqual([]);
    expect(results).toEqual([]);
  });
});
