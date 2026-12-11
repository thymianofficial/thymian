import { lastValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ThymianFormat } from '../../../src/format/index.js';
import type {
  HttpTestCase,
  HttpTestContext,
  PipelineItem,
} from '../../../src/http-testing/http-test/index.js';
import { validateResponses } from '../../../src/http-testing/operators/validate-responses.operator.js';
import type { HttpResponse, ThymianHttpResponse } from '../../../src/index.js';

const HTML_RESPONSE: HttpResponse = {
  statusCode: 200,
  headers: { 'content-type': 'text/html' },
  trailers: {},
  duration: 0,
  body: '<html></html>',
};

/** Validates one received HTML response against the documented one. */
async function validate(documented: Partial<ThymianHttpResponse>) {
  const format = new ThymianFormat();

  format.addHttpTransaction(
    {
      type: 'http-request',
      host: 'api.example.test',
      port: 443,
      protocol: 'https',
      path: '/page',
      method: 'GET',
      headers: {},
      queryParameters: {},
      cookies: {},
      pathParameters: {},
      mediaType: '',
    },
    {
      type: 'http-response',
      statusCode: 200,
      headers: {},
      mediaType: 'text/html',
      ...documented,
    },
    'test-source',
  );

  const [source] = format.getThymianHttpTransactions();
  const current = {
    start: 0,
    status: 'running',
    name: 'case',
    steps: [
      {
        type: 'single',
        transactions: [{ source, response: HTML_RESPONSE }],
      },
    ],
    results: [],
  } as unknown as HttpTestCase;

  const ctx = {
    format,
    logger: { warn: vi.fn(), debug: vi.fn() },
    skip: (testCase: HttpTestCase, reason?: string) => {
      testCase.status = 'skipped';
      testCase.reason = reason;
      return { current: testCase, ctx };
    },
    fail: (testCase: HttpTestCase, reason?: string) => {
      testCase.status = 'failed';
      testCase.reason = reason;
      return { current: testCase, ctx };
    },
  } as unknown as HttpTestContext;

  const { current: after } = await lastValueFrom(
    of({ current, ctx } as PipelineItem<HttpTestCase>).pipe(
      validateResponses(),
    ),
  );

  return after;
}

describe('validateResponses operator, when a response body cannot be validated', () => {
  it('skips the case when nothing fails', async () => {
    const current = await validate({});

    expect(current.status).toBe('skipped');
    expect(current.reason).toBe(
      'Skipped: Thymian cannot validate text/html response bodies yet.',
    );
  });

  it('fails the case when something else fails', async () => {
    const current = await validate({
      headers: {
        'x-request-id': {
          required: true,
          schema: { type: 'string' },
          style: { style: 'simple', explode: false },
        },
      },
    });

    expect(current.status).toBe('failed');
  });
});
