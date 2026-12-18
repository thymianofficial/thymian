import { ThymianFormat } from '@thymian/core';
import { createRuleTester, type RecordedPair } from '@thymian/rules-testing';
import { describe, expect, it } from 'vitest';

import rule from './accept-ranges-may-be-sent-in-trailer.rule.js';

function recording(response: {
  headers?: Record<string, string>;
  trailers?: Record<string, string>;
}): RecordedPair {
  return {
    request: {
      method: 'get',
      origin: 'https://example.com',
      path: '/downloads/rocket-manual.pdf',
      headers: {},
    },
    response: {
      statusCode: 200,
      headers: response.headers ?? {},
      trailers: response.trailers ?? {},
      duration: 1,
    },
  };
}

/** Runs the rule in analytics against the recordings, with no format. */
const analyze = (...traffic: RecordedPair[]) =>
  createRuleTester(rule).runAnalyze(new ThymianFormat(), { traffic });

describe('rfc9110/accept-ranges-may-be-sent-in-trailer (analytics)', () => {
  it('hints when the response sends Accept-Ranges in its trailer section', async () => {
    expect(
      await analyze(recording({ trailers: { 'accept-ranges': 'bytes' } })),
    ).toMatchObject([{ status: 'failed' }]);
  });

  it('hints when the response sends Accept-Ranges as both a header field and a trailer', async () => {
    expect(
      await analyze(
        recording({
          headers: { 'accept-ranges': 'bytes' },
          trailers: { 'accept-ranges': 'bytes' },
        }),
      ),
    ).toMatchObject([{ status: 'failed' }]);
  });

  it('stays silent when the response sends Accept-Ranges as a header field', async () => {
    expect(
      await analyze(recording({ headers: { 'accept-ranges': 'bytes' } })),
    ).toEqual([]);
  });

  it('stays silent when the response sends no Accept-Ranges at all', async () => {
    expect(await analyze(recording({}))).toEqual([]);
  });
});
