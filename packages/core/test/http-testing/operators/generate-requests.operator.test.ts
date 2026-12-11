import { lastValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import type {
  HttpTestCase,
  HttpTestCaseStep,
  HttpTestContext,
  PipelineItem,
} from '../../../src/http-testing/http-test/index.js';
import { generateRequests } from '../../../src/http-testing/operators/generate-requests.operator.js';
import {
  type HttpRequestTemplate,
  ThymianBaseError,
  type ThymianHttpTransaction,
} from '../../../src/index.js';

const SOURCE = {
  transactionId: 'tx-upload',
} as unknown as ThymianHttpTransaction;

const TEMPLATE: HttpRequestTemplate = {
  origin: 'http://localhost:3000',
  path: '/uploads',
  pathParameters: {},
  method: 'POST',
  query: {},
  authorize: false,
  headers: {},
  cookies: {},
};

function makeItem(
  sampleRequest: HttpTestContext['sampleRequest'],
  grouped?: ThymianHttpTransaction[],
): PipelineItem<HttpTestCase<[HttpTestCaseStep]>> {
  const step = grouped
    ? {
        type: 'grouped',
        source: { key: 'group', transactions: grouped },
        transactions: [],
      }
    : { type: 'single', source: SOURCE, transactions: [] };
  const current = {
    start: 0,
    status: 'running',
    name: 'case',
    steps: [step],
    results: [],
  } as unknown as HttpTestCase<[HttpTestCaseStep]>;

  const ctx = {
    logger: { warn: vi.fn(), debug: vi.fn() },
    sampleRequest,
    skip: (skipped: HttpTestCase, reason?: string) => {
      skipped.status = 'skipped';
      skipped.reason = reason;
      return { current: skipped, ctx };
    },
  } as unknown as HttpTestContext;

  return { current, ctx };
}

function unsupportedContentType(): ThymianBaseError {
  return new ThymianBaseError(
    'Thymian cannot sample a request body of type multipart/form-data yet; supply one with a defineSample hook on this selector.',
    {
      name: 'UnsupportedContentTypeError',
      severity: 'warn',
      suggestions: ['A multipart body needs its own boundary.'],
    },
  );
}

describe('generateRequests operator', () => {
  it('adds the sampled request template to the step', async () => {
    const result = await lastValueFrom(
      of(makeItem(async () => TEMPLATE)).pipe(generateRequests()),
    );

    expect(result.current.status).toBe('running');
    expect(result.current.steps[0]?.transactions).toEqual([
      { requestTemplate: TEMPLATE, source: SOURCE },
    ]);
  });

  it('skips the case, naming the reason, when the request cannot be sampled', async () => {
    const result = await lastValueFrom(
      of(
        makeItem(async () => {
          throw unsupportedContentType();
        }),
      ).pipe(generateRequests()),
    );

    expect(result.current.status).toBe('skipped');
    expect(result.current.reason).toBe(unsupportedContentType().message);
    expect(result.current.results).toEqual([
      {
        type: 'invalid-transaction',
        message: unsupportedContentType().message,
        transaction: SOURCE,
        timestamp: expect.any(Number),
        details: 'A multipart body needs its own boundary.',
      },
    ]);
  });

  it('skips a grouped case at the first transaction that cannot be sampled, sampling none after it', async () => {
    const transaction = (transactionId: string) =>
      ({ transactionId }) as unknown as ThymianHttpTransaction;
    const first = transaction('tx-a');
    const unsamplable = transaction('tx-b');
    const last = transaction('tx-c');
    const sampleRequest = vi.fn(async (transaction: ThymianHttpTransaction) => {
      if (transaction === unsamplable) {
        throw unsupportedContentType();
      }

      return TEMPLATE;
    });

    const result = await lastValueFrom(
      of(makeItem(sampleRequest, [first, unsamplable, last])).pipe(
        generateRequests(),
      ),
    );

    expect(result.current.status).toBe('skipped');
    expect(result.current.reason).toBe(unsupportedContentType().message);
    expect(result.current.results).toEqual([
      expect.objectContaining({
        type: 'invalid-transaction',
        transaction: unsamplable,
      }),
    ]);
    expect(result.current.steps[0]?.transactions).toEqual([
      { requestTemplate: TEMPLATE, source: first },
    ]);
    expect(sampleRequest).toHaveBeenCalledTimes(2);
  });

  it('skips the case when the request cannot be serialized as described', async () => {
    const result = await lastValueFrom(
      of(
        makeItem(async () => {
          throw new ThymianBaseError('Missing value for path parameter "id".', {
            name: 'RequestSerializationError',
          });
        }),
      ).pipe(generateRequests()),
    );

    expect(result.current.status).toBe('skipped');
    expect(result.current.reason).toBe(
      'Missing value for path parameter "id".',
    );
  });

  it('lets any other sampling failure end the pipeline', async () => {
    await expect(
      lastValueFrom(
        of(
          makeItem(async () => {
            throw new Error('the sampler broke');
          }),
        ).pipe(generateRequests()),
      ),
    ).rejects.toThrow('the sampler broke');
  });
});
