import { lastValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ThymianFormat } from '../../../src/format/index.js';
import type {
  HttpTestCase,
  HttpTestContext,
  HttpTestHooks,
  PipelineItem,
} from '../../../src/http-testing/http-test/index.js';
import { runRequests } from '../../../src/http-testing/operators/run-requests.operator.js';
import {
  type HttpRequestTemplate,
  type HttpResponse,
  ThymianBaseError,
  type ThymianHttpResponse,
} from '../../../src/index.js';

function oneTransaction() {
  const format = new ThymianFormat();

  format.addHttpTransaction(
    {
      type: 'http-request',
      host: 'api.example.test',
      port: 443,
      protocol: 'https',
      path: '/launches',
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
      mediaType: 'application/json',
    },
    'test-source',
  );

  const [transaction] = format.getThymianHttpTransactions();

  if (!transaction) {
    throw new Error('the format has no transaction');
  }

  return transaction;
}

const TEMPLATE: HttpRequestTemplate = {
  origin: 'https://api.example.test',
  path: '/launches',
  pathParameters: {},
  method: 'GET',
  query: {},
  authorize: true,
  headers: {},
  cookies: {},
};

const RESPONSE: HttpResponse = {
  statusCode: 200,
  headers: {},
  trailers: {},
  duration: 0,
};

/**
 * A Seed a hook sends that cannot be built as described — here a request body
 * the sampler cannot generate — reaches `runRequests` as the hook's error, and
 * the sampler keeps its name when it attributes it to the hook.
 */
function seedCannotBeSent(): ThymianBaseError {
  return new ThymianBaseError(
    'The seed "POST /uploads" cannot be sent: Thymian cannot sample a request body of type multipart/form-data yet.',
    {
      name: 'UnsupportedContentTypeError',
      severity: 'warn',
      suggestions: ['Raised by the hook exported as "seed".'],
    },
  );
}

async function run(
  failingHook: keyof HttpTestHooks,
  error: unknown = seedCannotBeSent(),
) {
  const source = oneTransaction();
  const current = {
    start: 0,
    status: 'running',
    name: 'case',
    steps: [
      {
        type: 'single',
        source,
        transactions: [{ requestTemplate: TEMPLATE, source }],
      },
    ],
    results: [],
  } as unknown as HttpTestCase;

  const ctx = {
    logger: { warn: vi.fn(), debug: vi.fn() },
    runRequest: async () => RESPONSE,
    runHook: async (
      name: keyof HttpTestHooks,
      { value }: { value: unknown },
    ) => {
      if (name === failingHook) {
        throw error;
      }

      return { result: value };
    },
    skip: (skipped: HttpTestCase, reason?: string) => {
      skipped.status = 'skipped';
      skipped.reason = reason;
      return { current: skipped, ctx };
    },
  } as unknown as HttpTestContext;

  const item: PipelineItem<HttpTestCase> = { current, ctx };

  const { current: after } = await lastValueFrom(
    of(item).pipe(runRequests({ checkStatusCode: false })),
  );

  return { source, current: after };
}

describe('runRequests operator, when a hook sends a request that cannot be built', () => {
  it.each(['beforeRequest', 'authorize', 'afterResponse'] as const)(
    'skips the case, naming the reason, when the %s hook raises it',
    async (hook) => {
      const { source, current } = await run(hook);

      expect(current.status).toBe('skipped');
      expect(current.reason).toBe(seedCannotBeSent().message);
      expect(current.results).toEqual([
        {
          type: 'invalid-transaction',
          message: seedCannotBeSent().message,
          transaction: source,
          timestamp: expect.any(Number),
          details: 'Raised by the hook exported as "seed".',
        },
      ]);
    },
  );

  it('lets any other hook failure end the pipeline', async () => {
    await expect(
      run('beforeRequest', new Error('the hook broke')),
    ).rejects.toThrow('the hook broke');
  });
});

type Exchange = {
  /** The documented response: media type, schema and headers. */
  documented: Pick<ThymianHttpResponse, 'mediaType'> &
    Partial<Pick<ThymianHttpResponse, 'schema' | 'headers'>>;
  /** What the server sends back. */
  received: HttpResponse;
};

const HTML: Exchange = {
  documented: { mediaType: 'text/html' },
  received: {
    ...RESPONSE,
    headers: { 'content-type': 'text/html' },
    body: '<html></html>',
  },
};

const JSON_SCHEMA = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string' } },
} as ThymianHttpResponse['schema'];

const VALID_JSON: Exchange = {
  documented: { mediaType: 'application/json', schema: JSON_SCHEMA },
  received: {
    ...RESPONSE,
    headers: { 'content-type': 'application/json' },
    body: '{"id":"a"}',
  },
};

const INVALID_JSON: Exchange = {
  documented: { mediaType: 'application/json', schema: JSON_SCHEMA },
  received: {
    ...RESPONSE,
    headers: { 'content-type': 'application/json' },
    body: '{}',
  },
};

const HTML_MISSING_HEADER: Exchange = {
  documented: {
    mediaType: 'text/html',
    headers: {
      'x-request-id': {
        required: true,
        schema: { type: 'string' },
        style: { style: 'simple', explode: false },
      },
    },
  },
  received: HTML.received,
};

const HTML_SKIP = {
  type: 'skip',
  message: 'Skipped: Thymian cannot validate text/html response bodies yet.',
  timestamp: expect.any(Number),
};

/** Runs one step whose transactions receive the given exchanges, in order. */
async function runStep(exchanges: Exchange[]) {
  const format = new ThymianFormat();

  exchanges.forEach(({ documented }, idx) => {
    format.addHttpTransaction(
      {
        type: 'http-request',
        host: 'api.example.test',
        port: 443,
        protocol: 'https',
        path: `/pages/${idx}`,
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
        ...documented,
      },
      'test-source',
    );
  });

  const sources = format.getThymianHttpTransactions();
  const current = {
    start: 0,
    status: 'running',
    name: 'case',
    steps: [
      {
        type: 'single',
        transactions: sources.map((source, idx) => ({
          requestTemplate: { ...TEMPLATE, path: `/pages/${idx}` },
          source,
        })),
      },
    ],
    results: [],
  } as unknown as HttpTestCase;

  const sent: string[] = [];

  const ctx = {
    format,
    logger: { warn: vi.fn(), debug: vi.fn() },
    runRequest: async (request: { path: string }) => {
      sent.push(request.path);
      const idx = Number(request.path.split('/').at(-1));

      return exchanges[idx]?.received;
    },
    runHook: async (
      _name: keyof HttpTestHooks,
      { value }: { value: unknown },
    ) => ({
      result: value,
    }),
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
      runRequests({ checkResponse: true }),
    ),
  );

  return { current: after, sent };
}

describe('runRequests operator, when a response body cannot be validated', () => {
  it('skips the case, naming the media type', async () => {
    const { current } = await runStep([HTML]);

    expect(current.status).toBe('skipped');
    expect(current.reason).toBe(HTML_SKIP.message);
    expect(current.results).toEqual([
      { ...HTML_SKIP, location: { stepIdx: 0, transactionIdx: 0 } },
    ]);
  });

  it('fails the case when the same transaction also fails, keeping the skip', async () => {
    const { current } = await runStep([HTML_MISSING_HEADER]);

    expect(current.status).toBe('failed');
    expect(current.results).toEqual(
      expect.arrayContaining([
        { ...HTML_SKIP, location: { stepIdx: 0, transactionIdx: 0 } },
        expect.objectContaining({
          type: 'assertion-failure',
          message:
            'Header "x-request-id" is required but not included in the response.',
          location: { stepIdx: 0, transactionIdx: 0 },
        }),
      ]),
    );
  });

  it('keeps running the step, and fails it when a later transaction fails', async () => {
    const { current, sent } = await runStep([HTML, INVALID_JSON]);

    expect(sent).toEqual(['/pages/0', '/pages/1']);
    expect(current.status).toBe('failed');
    expect(current.results).toEqual(
      expect.arrayContaining([
        { ...HTML_SKIP, location: { stepIdx: 0, transactionIdx: 0 } },
        expect.objectContaining({
          type: 'assertion-failure',
          location: { stepIdx: 0, transactionIdx: 1 },
        }),
      ]),
    );
  });

  it('skips the step when a later transaction passes', async () => {
    const { current, sent } = await runStep([HTML, VALID_JSON]);

    expect(sent).toEqual(['/pages/0', '/pages/1']);
    expect(current.status).toBe('skipped');
    expect(current.reason).toBe(HTML_SKIP.message);
  });
});
