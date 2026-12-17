import {
  type CapturedTransaction,
  NoopLogger,
  type RuleFnResult,
  runRules,
  ThymianFormat,
} from '@thymian/core';
import { createHttpRequest, createHttpResponse } from '@thymian/core-testing';
import {
  AnalyticsApiContext,
  SqliteHttpTransactionRepository,
} from '@thymian/plugin-http-analyzer';
import { describe, expect, it } from 'vitest';

import rule from '../src/rules/request-must-be-documented.rule.js';

const NAME = 'thymian/request-must-be-documented';

/**
 * `POST /v2/clock` takes an `application/json` or `application/xml` body and
 * documents 200.
 */
function specification(): { format: ThymianFormat; ids: string[] } {
  const format = new ThymianFormat();
  const ids = ['application/json', 'application/xml'].map(
    (mediaType) =>
      format.addHttpTransaction(
        createHttpRequest({
          method: 'POST',
          path: '/v2/clock',
          host: 'api.example.com',
          mediaType,
          bodyRequired: true,
        }),
        createHttpResponse({ statusCode: 200, mediaType: 'application/json' }),
        'test-source',
      )[0],
  );

  return { format, ids };
}

function recorded(
  contentType: string | undefined,
  { statusCode = 200, path = '/v2/clock' } = {},
): CapturedTransaction {
  return {
    request: {
      data: {
        origin: 'https://api.example.com',
        path,
        method: 'POST',
        headers: contentType ? { 'content-type': contentType } : {},
        body: '{}',
      },
      meta: {},
    },
    response: {
      data: {
        statusCode,
        headers: { 'content-type': 'application/json' },
        trailers: {},
        duration: 0,
      },
      meta: {},
    },
  };
}

async function analyze(
  format: ThymianFormat,
  transactions: CapturedTransaction[],
): Promise<RuleFnResult[]> {
  const logger = new NoopLogger();
  const repository = new SqliteHttpTransactionRepository(':memory:', logger);
  await repository.init();

  for (const transaction of transactions) {
    repository.insertHttpTransaction(transaction);
  }

  try {
    const results = await runRules(
      logger,
      [rule],
      format,
      {},
      {
        errorName: 'AnalyticsRuleError',
        mode: 'analytics',
        getRuleFn: (r) => r.analyzeRule,
        createContext: () =>
          new AnalyticsApiContext({ repository, logger, format }),
      },
    );

    return results[NAME]?.ruleFnResult ?? [];
  } finally {
    repository.close();
  }
}

describe(NAME, () => {
  it('is an analytics-only error rule', () => {
    expect(rule.meta).toMatchObject({
      name: NAME,
      severity: 'error',
      type: ['analytics'],
    });
  });

  it('reports an undocumented request media type, listing the documented media types', async () => {
    const { format, ids } = specification();

    const results = await analyze(format, [recorded('text/plain')]);

    expect(results).toEqual([
      {
        location: {
          elementType: 'node',
          elementId: ids[0],
          label: 'POST /v2/clock (text/plain)',
        },
        violation: {
          message:
            'Request media type text/plain is not documented for POST /v2/clock. Documented: application/json, application/xml.',
        },
        findings: [],
      },
    ]);
  });

  it('names a missing Content-Type as (none)', async () => {
    const { format } = specification();

    const results = await analyze(format, [recorded(undefined)]);

    expect(results.map(({ violation }) => violation?.message)).toEqual([
      'Request media type (none) is not documented for POST /v2/clock. Documented: application/json, application/xml.',
    ]);
  });

  it('names the Media Type of a Content-Type with parameters', async () => {
    const { format, ids } = specification();

    const results = await analyze(format, [
      recorded('Text/Plain; charset=utf-8'),
    ]);

    expect(results).toEqual([
      {
        location: {
          elementType: 'node',
          elementId: ids[0],
          label: 'POST /v2/clock (text/plain)',
        },
        violation: {
          message:
            'Request media type text/plain is not documented for POST /v2/clock. Documented: application/json, application/xml.',
        },
        findings: [],
      },
    ]);
  });

  it('reports a body sent where no request body is declared, documenting none', async () => {
    const format = new ThymianFormat();
    const [requestId] = format.addHttpTransaction(
      createHttpRequest({
        method: 'POST',
        path: '/v2/clock',
        host: 'api.example.com',
      }),
      createHttpResponse({ statusCode: 200, mediaType: 'application/json' }),
      'test-source',
    );

    const results = await analyze(format, [recorded('application/json')]);

    expect(results).toEqual([
      {
        location: {
          elementType: 'node',
          elementId: requestId,
          label: 'POST /v2/clock (application/json)',
        },
        violation: {
          message:
            'Request media type application/json is not documented for POST /v2/clock. Documented: none.',
        },
        findings: [],
      },
    ]);
  });

  it('passes a documented request', async () => {
    const { format } = specification();

    const results = await analyze(format, [recorded('application/xml')]);

    expect(results).toEqual([
      {
        location: expect.objectContaining({ elementType: 'edge' }),
        findings: [],
      },
    ]);
  });

  it('passes a documented request whose response is undocumented', async () => {
    const { format, ids } = specification();

    const results = await analyze(format, [
      recorded('application/json', { statusCode: 503 }),
    ]);

    expect(results).toEqual([
      { location: { elementType: 'node', elementId: ids[0] }, findings: [] },
    ]);
  });

  it('skips an unknown operation with the unknown-endpoint message', async () => {
    const { format } = specification();

    const results = await analyze(format, [
      recorded('text/plain', { path: '/v2/unknown' }),
    ]);

    expect(results).toEqual([
      {
        location: expect.any(String),
        findings: [
          {
            title: NAME,
            kind: 'rule-skip',
            message:
              'No matching endpoint found in corresponding API description document.',
          },
        ],
      },
    ]);
  });
});
