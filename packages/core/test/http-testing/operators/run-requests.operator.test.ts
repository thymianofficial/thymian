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
      suggestions: ['Raised by the beforeEach hook exported as "seed".'],
    },
  );
}

function run(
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

  return {
    source,
    result: lastValueFrom(
      of(item).pipe(runRequests({ checkStatusCode: false })),
    ),
  };
}

describe('runRequests operator, when a hook sends a request that cannot be built', () => {
  it.each(['beforeRequest', 'authorize', 'afterResponse'] as const)(
    'skips the case, naming the reason, when the %s hook raises it',
    async (hook) => {
      const { source, result } = run(hook);
      const { current } = await result;

      expect(current.status).toBe('skipped');
      expect(current.reason).toBe(seedCannotBeSent().message);
      expect(current.results).toEqual([
        {
          type: 'invalid-transaction',
          message: seedCannotBeSent().message,
          transaction: source,
          timestamp: expect.any(Number),
          details: 'Raised by the beforeEach hook exported as "seed".',
        },
      ]);
    },
  );

  it('lets any other hook failure end the pipeline', async () => {
    await expect(
      run('beforeRequest', new Error('the hook broke')).result,
    ).rejects.toThrow('the hook broke');
  });
});
