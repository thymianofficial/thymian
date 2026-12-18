import { ThymianFormat } from '@thymian/core';
import { createHttpRequest, createHttpResponse } from '@thymian/core-testing';
import { createRuleTester, type RecordedPair } from '@thymian/rules-testing';
import { describe, expect, it } from 'vitest';

import { runTestRule } from '../../../../../test/run-test-rule.js';
import rule from './sender-may-send-etag-in-trailer.rule.js';

const described = {
  req: createHttpRequest({ method: 'get', path: '/rocket-types' }),
  res: createHttpResponse({ statusCode: 200 }),
};

function recording(response: {
  statusCode?: number;
  headers?: Record<string, string>;
  trailers?: Record<string, string>;
}): RecordedPair {
  return {
    request: {
      method: 'get',
      origin: 'https://example.com',
      path: '/rocket-types',
      headers: {},
    },
    response: {
      statusCode: response.statusCode ?? 200,
      headers: response.headers ?? {},
      trailers: response.trailers ?? {},
      duration: 1,
    },
  };
}

/** Runs the rule in analytics against the recordings, with no format. */
const analyze = (...traffic: RecordedPair[]) =>
  createRuleTester(rule).runAnalyze(new ThymianFormat(), { traffic });

describe('rfc9110/sender-may-send-etag-in-trailer (test)', () => {
  it('hints when the live 2xx response sends ETag in its trailer section', async () => {
    const results = await runTestRule(rule, described, {
      statusCode: 200,
      headers: {},
      trailers: { etag: '"v1"' },
      duration: 0,
    });

    expect(results).toHaveLength(1);
  });

  it('hints when the live 2xx response sends ETag as both a header field and a trailer', async () => {
    const results = await runTestRule(rule, described, {
      statusCode: 200,
      headers: { etag: '"v1"' },
      trailers: { etag: '"v1"' },
      duration: 0,
    });

    expect(results).toHaveLength(1);
  });

  it('stays silent when the live 2xx response sends ETag as a header field', async () => {
    const results = await runTestRule(rule, described, {
      statusCode: 200,
      headers: { etag: '"v1"' },
      trailers: {},
      duration: 0,
    });

    expect(results).toEqual([]);
  });

  it('stays silent when the live 2xx response sends no ETag at all', async () => {
    const results = await runTestRule(rule, described, {
      statusCode: 200,
      headers: {},
      trailers: {},
      duration: 0,
    });

    expect(results).toEqual([]);
  });

  it('stays silent when the response is not 2xx, even with an ETag trailer', async () => {
    const results = await runTestRule(
      rule,
      {
        req: described.req,
        res: createHttpResponse({ statusCode: 404 }),
      },
      {
        statusCode: 404,
        headers: {},
        trailers: { etag: '"v1"' },
        duration: 0,
      },
    );

    expect(results).toEqual([]);
  });
});

describe('rfc9110/sender-may-send-etag-in-trailer (analytics)', () => {
  it('hints when a 2xx response sends ETag in its trailer section', async () => {
    expect(
      await analyze(recording({ trailers: { etag: '"v1"' } })),
    ).toMatchObject([{ status: 'failed' }]);
  });

  it('hints when a 2xx response sends ETag as both a header field and a trailer', async () => {
    expect(
      await analyze(
        recording({
          headers: { etag: '"v1"' },
          trailers: { etag: '"v1"' },
        }),
      ),
    ).toMatchObject([{ status: 'failed' }]);
  });

  it('stays silent when a 2xx response sends ETag as a header field', async () => {
    expect(await analyze(recording({ headers: { etag: '"v1"' } }))).toEqual([]);
  });

  it('stays silent when a 2xx response sends no ETag at all', async () => {
    expect(await analyze(recording({}))).toEqual([]);
  });

  it('stays silent when a non-2xx response sends ETag in its trailer section', async () => {
    expect(
      await analyze(recording({ statusCode: 404, trailers: { etag: '"v1"' } })),
    ).toEqual([]);
  });
});
