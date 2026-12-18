import {
  type CapturedTrace,
  type CapturedTransaction,
  type HttpParticipantRole,
  type Rule,
  ThymianFormat,
} from '@thymian/core';
import { createRuleTester } from '@thymian/rules-testing';
import { describe, expect, it } from 'vitest';

import { hop, type HopOptions } from '../../../../test/captured-hop.js';
import mayRule from './proxy-may-transform-content-without-no-transform-directive.rule.js';
import mustRule from './proxy-must-not-transform-content-with-no-transform-directive.rule.js';

type CapturedResponse = Pick<HopOptions, 'body' | 'bodyEncoding'> & {
  headers?: Record<string, string>;
};

/** One hop whose response carries `headers`, `body` and `bodyEncoding`. */
function responseHop(
  from: HttpParticipantRole,
  to: HttpParticipantRole,
  { headers = {}, body, bodyEncoding }: CapturedResponse,
): CapturedTransaction {
  return hop(from, to, headers, { side: 'response', body, bodyEncoding });
}

/**
 * A proxy hop: the proxy forwarded `forwarded` downstream to the user agent
 * after receiving `received` from the origin server.
 */
function proxyTrace(
  forwarded: CapturedResponse,
  received: CapturedResponse,
): CapturedTrace {
  return [
    responseHop('user-agent', 'proxy', forwarded),
    responseHop('proxy', 'origin server', received),
  ];
}

/** Runs a rule in analytics against a single trace, with no format. */
const runOnTrace = (rule: Rule, trace: CapturedTrace) =>
  createRuleTester(rule).runAnalyze(new ThymianFormat(), { traffic: [trace] });

const noTransform = { 'cache-control': 'no-transform' };

describe('proxy-must-not-transform-content-with-no-transform-directive', () => {
  it('does not report a proxy that forwards no-transform content unchanged', async () => {
    const trace = proxyTrace(
      { body: 'hello' },
      { body: 'hello', headers: noTransform },
    );

    expect(await runOnTrace(mustRule, trace)).toEqual([]);
  });

  it('reports a proxy that changes no-transform content', async () => {
    const trace = proxyTrace(
      { body: 'HELLO' },
      { body: 'hello', headers: noTransform },
    );

    expect(await runOnTrace(mustRule, trace)).toMatchObject([
      {
        status: 'failed',
        message:
          'Proxy transformed the content of a response carrying Cache-Control: no-transform.',
      },
    ]);
  });

  it('reports changed content when no-transform sits inside a comma list', async () => {
    const trace = proxyTrace(
      { body: 'HELLO' },
      {
        body: 'hello',
        headers: { 'cache-control': 'max-age=60, no-transform' },
      },
    );

    expect(await runOnTrace(mustRule, trace)).toMatchObject([
      { status: 'failed' },
    ]);
  });

  it('reports a proxy that strips no-transform before changing the content', async () => {
    const trace = proxyTrace(
      { body: 'HELLO', headers: {} },
      { body: 'hello', headers: noTransform },
    );

    expect(await runOnTrace(mustRule, trace)).toMatchObject([
      { status: 'failed' },
    ]);
  });

  it('does not report changed content without the no-transform directive', async () => {
    const trace = proxyTrace(
      { body: 'HELLO' },
      { body: 'hello', headers: { 'cache-control': 'max-age=60' } },
    );

    expect(await runOnTrace(mustRule, trace)).toEqual([]);
  });

  it('does not report a hop whose body was not captured on either side', async () => {
    expect(
      await runOnTrace(
        mustRule,
        proxyTrace({}, { body: 'hello', headers: noTransform }),
      ),
    ).toEqual([]);
    expect(
      await runOnTrace(
        mustRule,
        proxyTrace({ body: 'hello' }, { headers: noTransform }),
      ),
    ).toEqual([]);
  });

  it('does not report the same bytes recorded as base64 and as text', async () => {
    const trace = proxyTrace(
      { body: 'aGVsbG8=', bodyEncoding: 'base64' },
      { body: 'hello', headers: noTransform },
    );

    expect(await runOnTrace(mustRule, trace)).toEqual([]);
  });
});

describe('proxy-may-transform-content-without-no-transform-directive', () => {
  it('does not hint on the same bytes recorded as base64 and as text', async () => {
    const trace = proxyTrace(
      { body: 'aGVsbG8=', bodyEncoding: 'base64' },
      { body: 'hello' },
    );

    expect(await runOnTrace(mayRule, trace)).toEqual([]);
  });
});
