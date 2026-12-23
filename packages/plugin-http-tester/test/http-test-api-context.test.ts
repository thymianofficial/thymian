import {
  explicitlyDocumented,
  hasResponseBody,
  type HttpRequest,
  type HttpRequestTemplate,
  type HttpResponse,
  statusCodeRange,
} from '@thymian/core';
import {
  and,
  authorization,
  DEFAULT_HEADER_SERIALIZATION_STYLE,
  type HttpFilterExpression,
  method,
  NoopLogger,
  not,
  or,
  port,
  protocol,
  requestHeader,
  responseHeader,
  responseMediaType,
  responseTrailer,
  responseWith,
  singleTestCase,
  statusCode,
  ThymianFormat,
} from '@thymian/core';
import { createHttpTestContext, type HttpTestContext } from '@thymian/core';
import {
  createHttpRequest,
  createHttpResponse,
  createThymianFormat,
  createThymianFormatWithTransaction,
  createThymianFormatWithTransactions,
} from '@thymian/core-testing';
import { describe, expect, it, vi } from 'vitest';

import { HttpTestApiContext } from '../src/http-test-api-context.js';

function createMockHttpTestContext(
  override: Partial<{
    format: ThymianFormat;
    sampleRequest: HttpTestContext['sampleRequest'];
    runRequest: HttpTestContext['runRequest'];
    runHook: HttpTestContext['runHook'];
  }>,
): HttpTestContext {
  const implementations = {
    sampleRequest: vi
      .fn()
      .mockImplementation(async (transaction): Promise<HttpRequestTemplate> => {
        return {
          method: transaction.thymianReq.method,
          origin: 'https://api.example.com',
          path: transaction.thymianReq.path,
          headers: transaction.thymianReq.headers ?? {},
          pathParameters: {},
          query: {},
          authorize: true,
          cookies: {},
        };
      }),
    runRequest: vi.fn().mockImplementation(async (): Promise<HttpResponse> => {
      return {
        statusCode: 200,
        duration: 0,
        trailers: {},
        headers: { 'content-type': 'application/json' },
      };
    }),
    runHook: vi.fn().mockImplementation(async (hookName, hook) => {
      return {
        result: hook.value,
      };
    }),
    format: createThymianFormat(),
    ...override,
  };

  return createHttpTestContext({
    format: implementations.format,
    logger: new NoopLogger(),
    locals: {},
    sampleRequest: implementations.sampleRequest,
    runRequest: implementations.runRequest,
    runHook: implementations.runHook,
  });
}

describe('HttpTestApiContext', () => {
  describe('validateCommonHttpTransactions', () => {
    it('should validate transactions with filter expression', async () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({
          statusCode: 200,
          headers: {},
          mediaType: 'text/plain',
        }),
      );

      const mockContext = createMockHttpTestContext({
        format,
      });
      vi.mocked(mockContext.runRequest).mockResolvedValue({
        body: '',
        bodyEncoding: '',
        duration: 0,
        trailers: {},
        statusCode: 200,
        headers: {},
      });

      const context = new HttpTestApiContext('test-rule', mockContext);

      const result = await context.validateCommonHttpTransactions(
        statusCode(200),
        not(responseMediaType('application/json')),
      );

      expect(result).toHaveLength(1);
    });

    it('never tests a default transaction, not even through a negated status filter', async () => {
      const format = createThymianFormatWithTransactions([
        [
          createHttpRequest({ method: 'get', path: '/users' }),
          createHttpResponse({ statusCode: 200, headers: {} }),
        ],
        [
          createHttpRequest({ method: 'get', path: '/users' }),
          createHttpResponse({ statusCode: 'default', headers: {} }),
        ],
      ]);
      const mockContext = createMockHttpTestContext({ format });
      const context = new HttpTestApiContext('test-rule', mockContext);

      const result = await context.validateCommonHttpTransactions(
        not(statusCode(200)),
        method('get'),
      );

      expect(result).toHaveLength(0);
      expect(mockContext.runRequest).toHaveBeenCalledTimes(0);
    });

    it('should return empty array when no transactions match', async () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const mockContext = createMockHttpTestContext({ format });

      const context = new HttpTestApiContext('test-rule', mockContext);

      const result = await context.validateCommonHttpTransactions(
        statusCode(404),
      );

      expect(result).toHaveLength(0);
    });

    it('should support custom validation function', async () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const mockContext = createMockHttpTestContext({ format });
      vi.mocked(mockContext.runRequest).mockResolvedValue({
        duration: 0,
        trailers: {},
        statusCode: 200,
        headers: {
          // this should be there
          //'content-type': 'application/json',
        },
      });

      const context = new HttpTestApiContext('test-rule', mockContext);

      const result = await context.validateCommonHttpTransactions(
        statusCode(200),
        (req, res, location) => {
          if (res.statusCode === 200 && !res.headers.includes('content-type')) {
            return [{ location, violation: {}, findings: [] }];
          }
          return [];
        },
      );

      expect(result).toHaveLength(1);
    });

    it('should support validation function returning violation object', async () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const mockContext = createMockHttpTestContext({ format });
      vi.mocked(mockContext.runRequest).mockResolvedValue({
        statusCode: 200,
        headers: {},
        duration: 0,
        trailers: {},
      });

      const context = new HttpTestApiContext('test-rule', mockContext);

      const result = await context.validateCommonHttpTransactions(
        statusCode(200),
        (req, res, location) => [
          {
            location,
            violation: { message: 'Custom violation' },
            findings: [],
          },
        ],
      );

      expect(result).toHaveLength(1);
      expect(result?.[0]?.violation?.message).toBe('Custom violation');
    });

    it('should ignore the skipped origins', async () => {
      const format = createThymianFormat();
      const [, , id] = format.addHttpTransaction(
        createHttpRequest({ method: 'get', path: '/users', host: 'localhost' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
        'test-source-1',
      );
      format.addHttpTransaction(
        createHttpRequest({
          method: 'post',
          path: '/users',
          host: 'api.example.com',
        }),
        createHttpResponse({ statusCode: 200, headers: {} }),
        'test-source-2',
      );

      const mockContext = createMockHttpTestContext({ format });
      vi.mocked(mockContext.runRequest).mockResolvedValue({
        statusCode: 200,
        headers: {},
        duration: 0,
        trailers: {},
      });

      const context = new HttpTestApiContext('test-rule', mockContext, [
        '*.example.com',
      ]);

      const result = await context.validateCommonHttpTransactions(
        statusCode(200),
        (req, res, location) => [
          {
            location,
            violation: { message: 'Custom violation' },
            findings: [],
          },
        ],
      );

      expect(result).toHaveLength(1);
      expect(result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            location: { elementType: 'edge', elementId: id },
          }),
        ]),
      );
    });
  });

  describe('validateGroupedCommonHttpTransactions', () => {
    it('should group and validate transactions', async () => {
      const format = createThymianFormat();
      format.addHttpTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
        'test-source-1',
      );
      format.addHttpTransaction(
        createHttpRequest({ method: 'get', path: '/posts' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
        'test-source-2',
      );
      format.addHttpTransaction(
        createHttpRequest({ method: 'post', path: '/users' }),
        createHttpResponse({ statusCode: 201, headers: {} }),
        'test-source-3',
      );

      const mockContext = createMockHttpTestContext({
        format,
        runRequest: async (req: HttpRequest): Promise<HttpResponse> => {
          if (req.method === 'get') {
            return {
              duration: 0,
              trailers: {},
              statusCode: 200,
              headers: {},
            };
          }
          return {
            duration: 0,
            trailers: {},
            statusCode: 201,
            headers: {},
          };
        },
      });

      const context = new HttpTestApiContext('test-rule', mockContext);

      const groupKeys: string[] = [];
      const result = await context.validateGroupedCommonHttpTransactions(
        or(statusCode(200), statusCode(201)),
        method(),
        (key) => {
          groupKeys.push(key);
          return [];
        },
      );

      expect(groupKeys).toEqual(expect.arrayContaining(['GET', 'POST']));
      expect(result).toHaveLength(0);
    });

    it('should return violations from validation function', async () => {
      const format = createThymianFormat();
      format.addHttpTransaction(
        createHttpRequest({ method: 'get', path: '/users', port: 3000 }),
        createHttpResponse({ statusCode: 200, headers: {} }),
        'test-source-1',
      );
      format.addHttpTransaction(
        createHttpRequest({ method: 'get', path: '/posts', port: 8080 }),
        createHttpResponse({
          statusCode: 200,
          headers: {
            etag: {
              required: true,
              style: DEFAULT_HEADER_SERIALIZATION_STYLE,
              schema: {
                type: 'string',
              },
            },
          },
        }),
        'test-source-2',
      );
      format.addHttpTransaction(
        createHttpRequest({ method: 'get', path: '/posts', port: 3000 }),
        createHttpResponse({
          statusCode: 200,
          headers: {
            etag: {
              required: true,
              style: DEFAULT_HEADER_SERIALIZATION_STYLE,
              schema: {
                type: 'string',
              },
            },
          },
        }),
        'test-source-2',
      );

      const mockContext = createMockHttpTestContext({
        format,

        runRequest: async (req: HttpRequest): Promise<HttpResponse> => {
          if (req.path === '/users') {
            return {
              duration: 0,
              trailers: {},
              statusCode: 200,
              headers: {},
            };
          }
          return {
            duration: 0,
            trailers: {},
            statusCode: 200,
            headers: {
              etag: '"12345"',
            },
          };
        },
      });

      const context = new HttpTestApiContext('test-rule', mockContext);

      const result = await context.validateGroupedCommonHttpTransactions(
        method('get'),
        port(),
        (key, transactions) => {
          if (!transactions.every(([, res]) => res.headers.includes('etag'))) {
            return [
              {
                location: {
                  elementType: 'node' as const,
                  elementId: 'test-violation',
                },
                violation: { message: `no etag` },
                findings: [],
              },
            ];
          }
          return [];
        },
      );

      expect(result).toHaveLength(1);
      expect(result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            violation: { message: `no etag` },
          }),
        ]),
      );
    });

    it('locates a result on the group key on the group, naming its member transactions', async () => {
      const format = createThymianFormat();
      const [, , usersListed] = format.addHttpTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
        'test-source',
      );
      const [, , postsListed] = format.addHttpTransaction(
        createHttpRequest({ method: 'get', path: '/posts' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
        'test-source',
      );

      const context = new HttpTestApiContext(
        'test-rule',
        createMockHttpTestContext({ format }),
      );

      const result = await context.validateGroupedCommonHttpTransactions({
        appliesTo: statusCode(200),
        groupBy: method(),
        violatedWhen: (key) => [
          { location: key, violation: { message: 'flagged' }, findings: [] },
        ],
      });

      expect(result).toEqual([
        {
          location: {
            elementType: 'group',
            key: 'GET',
            members: [
              { elementType: 'edge', elementId: usersListed },
              { elementType: 'edge', elementId: postsListed },
            ],
          },
          violation: { message: 'flagged' },
          findings: [],
        },
      ]);
      // The result fails the test case of its group.
      expect(
        context.getRuleExecutionDiagnostics().calls[0]?.placements,
      ).toEqual([{ result: result[0], testCaseIndex: 0, stepIndex: 0 }]);
    });
  });

  describe('validateHttpTransactions', () => {
    it('should validate with filter expression', async () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const mockContext = createMockHttpTestContext({ format });
      vi.mocked(mockContext.runRequest).mockResolvedValue({
        duration: 0,
        trailers: {},
        statusCode: 200,
        headers: {},
      });

      const context = new HttpTestApiContext('test-rule', mockContext);

      const result = await context.validateHttpTransactions(
        and(method('get'), statusCode(200)),
        not(responseHeader('x-custom-header')),
      );

      expect(result).toHaveLength(1);
    });

    it('should validate with custom function', async () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const mockContext = createMockHttpTestContext({ format });
      vi.mocked(mockContext.runRequest).mockResolvedValue({
        duration: 0,
        trailers: {},
        statusCode: 200,
        headers: {},
      });

      const context = new HttpTestApiContext('test-rule', mockContext);

      const result = await context.validateHttpTransactions(
        method('get'),
        (req, res, location) => [
          {
            location,
            violation: {
              message: `Request to ${req.path} returned ${res.statusCode}`,
            },
            findings: [],
          },
        ],
      );

      expect(result).toHaveLength(1);
      expect(result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            violation: { message: `Request to /users returned 200` },
          }),
        ]),
      );
    });

    it('should not return violations when validation returns false', async () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const mockContext = createMockHttpTestContext({ format });
      vi.mocked(mockContext.runRequest).mockResolvedValue({
        statusCode: 200,
        headers: { 'x-custom-header': 'value' },
        duration: 0,
        trailers: {},
      });

      const context = new HttpTestApiContext('test-rule', mockContext);

      const result = await context.validateHttpTransactions(
        method('get'),
        () => [],
      );

      expect(result).toHaveLength(0);
    });
  });

  describe('getRuleExecutionDiagnostics', () => {
    it('should record no call when no tests have been run', () => {
      const format = createThymianFormat();
      const mockContext = createMockHttpTestContext({ format });
      const context = new HttpTestApiContext('test', mockContext);

      expect(context.getRuleExecutionDiagnostics().calls).toEqual([]);
    });

    it('should expose skipped test cases as rule diagnostics', async () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const mockContext = createMockHttpTestContext({
        format,
        runRequest: async (req: HttpRequest): Promise<HttpResponse> => ({
          duration: 0,
          trailers: {},
          statusCode: req.method === 'post' ? 201 : 200,
          headers: {},
        }),
      });
      const context = new HttpTestApiContext('diagnostic-test', mockContext);

      await context.httpTest(
        singleTestCase()
          .forTransactionsWith(method('get'))
          .run()
          .skipIf(statusCode(200), 'Skip because status is 200')
          .done(),
      );

      const diagnostics = context.getRuleExecutionDiagnostics().calls;
      expect(diagnostics).toHaveLength(1);
      const skippedCase = diagnostics?.[0]?.testResult.cases.find(
        (c) => c.status === 'skipped',
      );
      expect(skippedCase).toMatchObject({
        name: expect.any(String),
        reason: 'Skip because status is 200',
      });
    });

    it('should accumulate diagnostics across multiple httpTest calls', async () => {
      const format = createThymianFormat();
      format.addHttpTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
        'test-source-1',
      );
      format.addHttpTransaction(
        createHttpRequest({ method: 'post', path: '/users' }),
        createHttpResponse({ statusCode: 201, headers: {} }),
        'test-source-2',
      );

      const mockContext = createMockHttpTestContext({ format });
      const context = new HttpTestApiContext('diagnostic-test', mockContext);

      await context.httpTest(
        singleTestCase()
          .forTransactionsWith(method('get'))
          .run()
          .skipIf(statusCode(200), 'Skip because status is 200')
          .done(),
      );

      const diagnosticsAfterFirst = context.getRuleExecutionDiagnostics().calls;
      expect(diagnosticsAfterFirst).toHaveLength(1);
      const casesAfterFirst =
        diagnosticsAfterFirst?.[0]?.testResult.cases ?? [];
      expect(
        casesAfterFirst.filter((c) => c.status === 'skipped'),
      ).toHaveLength(1);
      expect(casesAfterFirst.filter((c) => c.status === 'failed')).toHaveLength(
        0,
      );
      expect(casesAfterFirst.filter((c) => c.status === 'passed')).toHaveLength(
        0,
      );

      await context.httpTest(
        singleTestCase()
          .forTransactionsWith(method('get'))
          .run()
          .skipIf(statusCode(200), 'Skip GET second time')
          .done(),
      );

      const diagnosticsAfterSecond =
        context.getRuleExecutionDiagnostics().calls;
      expect(diagnosticsAfterSecond).toHaveLength(2);
      const allCases =
        diagnosticsAfterSecond?.flatMap((r) => r.testResult.cases) ?? [];
      const skippedCases = allCases.filter((c) => c.status === 'skipped');
      expect(skippedCases).toMatchObject(
        expect.arrayContaining([
          expect.objectContaining({ reason: 'Skip because status is 200' }),
          expect.objectContaining({ reason: 'Skip GET second time' }),
        ]),
      );
    });

    it('should record passed test cases', async () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const mockContext = createMockHttpTestContext({ format });
      vi.mocked(mockContext.runRequest).mockResolvedValue({
        statusCode: 200,
        headers: {},
        duration: 0,
        trailers: {},
      });

      const context = new HttpTestApiContext('pass-test', mockContext);

      await context.httpTest(
        singleTestCase().forTransactionsWith(method('get')).run().done(),
      );

      const diagnostics = context.getRuleExecutionDiagnostics().calls;
      expect(diagnostics).toHaveLength(1);
      const passedCases =
        diagnostics?.[0]?.testResult.cases.filter(
          (c) => c.status === 'passed',
        ) ?? [];
      expect(passedCases).toHaveLength(1);
      expect(passedCases[0]?.name).toEqual(expect.any(String));
      expect(
        diagnostics?.[0]?.testResult.cases.filter(
          (c) => c.status === 'skipped',
        ),
      ).toHaveLength(0);
      expect(
        diagnostics?.[0]?.testResult.cases.filter((c) => c.status === 'failed'),
      ).toHaveLength(0);
    });

    it('should capture dispatched http transactions in step data', async () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const mockContext = createMockHttpTestContext({ format });
      vi.mocked(mockContext.runRequest).mockResolvedValue({
        statusCode: 200,
        headers: {},
        duration: 0,
        trailers: {},
      });

      const context = new HttpTestApiContext('transaction-test', mockContext);

      await context.httpTest(
        singleTestCase()
          .forTransactionsWith(method('get'))
          .run()
          .skipIf(statusCode(200), 'Skip because status is 200')
          .done(),
      );

      await context.httpTest(
        singleTestCase().forTransactionsWith(method('get')).run().done(),
      );

      const diagnostics = context.getRuleExecutionDiagnostics().calls;
      const allCases = diagnostics?.flatMap((r) => r.testResult.cases) ?? [];
      const skippedCase = allCases.find((c) => c.status === 'skipped');
      const passedCase = allCases.find((c) => c.status === 'passed');

      const getStepTransactions = (
        testCase: (typeof allCases)[number] | undefined,
      ) =>
        testCase?.steps.flatMap((s) =>
          s.transactions
            .filter((t) => t.request && t.response)
            .map((t) => ({ request: t.request!, response: t.response! })),
        ) ?? [];

      expect(getStepTransactions(skippedCase)).toMatchObject([
        {
          request: expect.objectContaining({ method: 'get' }),
          response: expect.objectContaining({ statusCode: 200 }),
        },
      ]);
      expect(getStepTransactions(passedCase)).toMatchObject([
        {
          request: expect.objectContaining({ method: 'get' }),
          response: expect.objectContaining({ statusCode: 200 }),
        },
      ]);
    });
  });

  describe('placement skip for divergent locations', () => {
    it('creates a placement when validateCommonHttpTransactions callback returns the provided location', async () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/items' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const mockContext = createMockHttpTestContext({ format });
      vi.mocked(mockContext.runRequest).mockResolvedValue({
        statusCode: 200,
        headers: {},
        duration: 0,
        trailers: {},
      });

      const context = new HttpTestApiContext('test-rule', mockContext);

      await context.validateCommonHttpTransactions(
        statusCode(200),
        (_req, _res, location) => [{ location, violation: {}, findings: [] }],
      );

      const diagnostics = context.getRuleExecutionDiagnostics().calls;
      expect(diagnostics?.[0]?.placements).toHaveLength(1);
    });

    it('skips placement when validateCommonHttpTransactions callback returns a different location', async () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/items' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const mockContext = createMockHttpTestContext({ format });
      vi.mocked(mockContext.runRequest).mockResolvedValue({
        statusCode: 200,
        headers: {},
        duration: 0,
        trailers: {},
      });

      const context = new HttpTestApiContext('test-rule', mockContext);

      await context.validateCommonHttpTransactions(statusCode(200), () => [
        {
          location: { elementType: 'edge', elementId: 'other-transaction' },
          violation: {},
          findings: [],
        },
      ]);

      const diagnostics = context.getRuleExecutionDiagnostics().calls;
      // result is included in the returned violations but has no placement
      expect(diagnostics?.[0]?.placements).toHaveLength(0);
    });

    it('creates a placement when validateHttpTransactions callback returns the provided location', async () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/items' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const mockContext = createMockHttpTestContext({ format });
      vi.mocked(mockContext.runRequest).mockResolvedValue({
        statusCode: 200,
        headers: {},
        duration: 0,
        trailers: {},
      });

      const context = new HttpTestApiContext('test-rule', mockContext);

      await context.validateHttpTransactions(
        statusCode(200),
        (_req, _res, location) => [{ location, violation: {}, findings: [] }],
      );

      const diagnostics = context.getRuleExecutionDiagnostics().calls;
      expect(diagnostics?.[0]?.placements).toHaveLength(1);
    });

    it('skips placement when validateHttpTransactions callback returns a different location', async () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/items' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const mockContext = createMockHttpTestContext({ format });
      vi.mocked(mockContext.runRequest).mockResolvedValue({
        statusCode: 200,
        headers: {},
        duration: 0,
        trailers: {},
      });

      const context = new HttpTestApiContext('test-rule', mockContext);

      await context.validateHttpTransactions(statusCode(200), () => [
        {
          location: { elementType: 'node', elementId: 'some-node' },
          violation: {},
          findings: [],
        },
      ]);

      const diagnostics = context.getRuleExecutionDiagnostics().calls;
      expect(diagnostics?.[0]?.placements).toHaveLength(0);
    });
  });
  describe.each([
    'validateCommonHttpTransactions',
    'validateHttpTransactions',
  ] as const)('%s with a header value', (validate) => {
    function context(): HttpTestApiContext {
      return new HttpTestApiContext(
        'test-rule',
        createMockHttpTestContext({
          format: createThymianFormatWithTransaction(
            createHttpRequest({ method: 'GET', path: '/users' }),
            createHttpResponse({ statusCode: 200 }),
          ),
        }),
      );
    }

    it('throws when appliesTo compares one, since appliesTo is also asked of the specification', async () => {
      await expect(
        context()[validate]({
          appliesTo: and(
            requestHeader('expect'),
            not(requestHeader('expect', '100-continue')),
          ),
          violatedWhen: not(statusCode(417)),
        }),
      ).rejects.toThrow(
        /compares a header value, which only live traffic carries/,
      );
    });

    it.each([
      ['a different expectation', 'foo', 1],
      ['100-continue', '100-continue', 0],
    ])(
      'honours the same value in violatedWhen against the live request with %s',
      async (_, expect_, violations) => {
        const live = new HttpTestApiContext(
          'test-rule',
          createMockHttpTestContext({
            format: createThymianFormatWithTransaction(
              createHttpRequest({ method: 'GET', path: '/users' }),
              createHttpResponse({ statusCode: 200 }),
            ),
            sampleRequest: async (transaction) => ({
              method: transaction.thymianReq.method,
              origin: 'https://api.example.com',
              path: transaction.thymianReq.path,
              headers: { expect: expect_ },
              pathParameters: {},
              query: {},
              authorize: true,
              cookies: {},
            }),
            runRequest: async () => ({
              statusCode: 200,
              duration: 0,
              headers: {},
              trailers: {},
            }),
          }),
        );

        await expect(
          live[validate]({
            appliesTo: statusCode(200),
            violatedWhen: not(requestHeader('expect', '100-continue')),
          }),
        ).resolves.toHaveLength(violations);
      },
    );
  });

  it('validateGroupedCommonHttpTransactions throws when appliesTo compares a header value', async () => {
    const context = new HttpTestApiContext(
      'test-rule',
      createMockHttpTestContext({
        format: createThymianFormatWithTransaction(
          createHttpRequest({ method: 'GET', path: '/users' }),
          createHttpResponse({ statusCode: 200 }),
        ),
      }),
    );

    await expect(
      context.validateGroupedCommonHttpTransactions(
        responseHeader('content-encoding', 'x-gzip'),
        method(),
        () => false,
      ),
    ).rejects.toThrow(
      /compares a header value, which only live traffic carries/,
    );
  });

  describe.each([
    'validateCommonHttpTransactions',
    'validateHttpTransactions',
  ] as const)(
    '%s evaluates an expression against the live pair like the specification side and SQL do',
    (validate) => {
      async function countMatches(
        expression: HttpFilterExpression,
        live: {
          format?: ThymianFormat;
          request?: Partial<HttpRequestTemplate>;
          response?: Partial<HttpResponse>;
        } = {},
      ): Promise<number> {
        const mockContext = createMockHttpTestContext({
          format:
            live.format ??
            createThymianFormatWithTransaction(
              createHttpRequest({ method: 'GET', path: '/users' }),
              createHttpResponse({ statusCode: 200 }),
            ),
          sampleRequest: async (transaction) => ({
            method: transaction.thymianReq.method,
            origin: 'https://api.example.com',
            path: transaction.thymianReq.path,
            headers: {},
            pathParameters: {},
            query: {},
            authorize: true,
            cookies: {},
            ...live.request,
          }),
          runRequest: async () => ({
            statusCode: 200,
            duration: 0,
            headers: {},
            trailers: {},
            ...live.response,
          }),
        });

        const context = new HttpTestApiContext('test-rule', mockContext);
        const results = await context[validate](statusCode(200), expression);

        return results.length;
      }

      function formatWithSecurity(secured: boolean): ThymianFormat {
        const format = new ThymianFormat();
        const [reqId] = format.addHttpTransaction(
          createHttpRequest({ method: 'GET', path: '/users' }),
          createHttpResponse({ statusCode: 200 }),
          'test-source',
        );

        if (secured) {
          const schemeId = format.addSecurityScheme({
            label: 'basic',
            scheme: 'basic',
            sourceName: 'test-source',
            type: 'security-scheme',
          });
          format.addEdge(reqId, schemeId, {
            label: 'basic',
            type: 'is-secured',
            sourceName: 'test-source',
          });
        }

        return format;
      }

      it.each([
        ['GET', 'get'],
        ['get', 'GET'],
      ])(
        'matches method(%j) against a live request with method %j',
        async (expected, actual) => {
          await expect(
            countMatches(method(expected), { request: { method: actual } }),
          ).resolves.toBe(1);
        },
      );

      it('does not match method() against a different live method', async () => {
        await expect(
          countMatches(method('POST'), { request: { method: 'get' } }),
        ).resolves.toBe(0);
      });

      it.each([
        ['X-Api-Key', 'x-api-key'],
        ['x-api-key', 'X-Api-Key'],
      ])(
        'matches requestHeader(%j) against a live request header named %j',
        async (expected, actual) => {
          await expect(
            countMatches(requestHeader(expected), {
              request: { headers: { [actual]: 'secret' } },
            }),
          ).resolves.toBe(1);
        },
      );

      it('keeps comparing request header values exactly', async () => {
        const live = { request: { headers: { 'X-Api-Key': 'secret' } } };

        await expect(
          countMatches(requestHeader('x-api-key', 'secret'), live),
        ).resolves.toBe(1);
        await expect(
          countMatches(requestHeader('x-api-key', 'SECRET'), live),
        ).resolves.toBe(0);
      });

      it.each([
        ['Content-Type', 'content-type'],
        ['content-type', 'Content-Type'],
      ])(
        'matches responseHeader(%j) against a live response header named %j',
        async (expected, actual) => {
          await expect(
            countMatches(responseHeader(expected), {
              response: { headers: { [actual]: 'application/json' } },
            }),
          ).resolves.toBe(1);
        },
      );

      it('keeps comparing response header values exactly', async () => {
        const live = {
          response: { headers: { 'Content-Type': 'text/plain' } },
        };

        await expect(
          countMatches(responseHeader('content-type', 'text/plain'), live),
        ).resolves.toBe(1);
        await expect(
          countMatches(responseHeader('content-type', 'TEXT/PLAIN'), live),
        ).resolves.toBe(0);
      });

      it.each([
        ['Server-Timing', 'server-timing'],
        ['server-timing', 'Server-Timing'],
      ])(
        'matches responseTrailer(%j) against a live trailer named %j',
        async (expected, actual) => {
          await expect(
            countMatches(responseTrailer(expected), {
              response: { trailers: { [actual]: 'total;dur=1' } },
            }),
          ).resolves.toBe(1);
        },
      );

      it.each([
        ['https', 'https://api.example.com', 1],
        ['https', 'http://api.example.com', 0],
        ['http', 'http://api.example.com', 1],
        ['http', 'https://api.example.com', 0],
      ] as const)(
        'evaluates protocol(%j) from the live origin %j',
        async (expected, origin, matches) => {
          await expect(
            countMatches(protocol(expected), { request: { origin } }),
          ).resolves.toBe(matches);
        },
      );

      it.each([
        [true, true, 1],
        [true, false, 0],
        [false, false, 1],
        [false, true, 0],
      ])(
        'evaluates authorization(%j) from the specification, whose request is secured: %j',
        async (isAuthorized, secured, matches) => {
          await expect(
            countMatches(authorization(isAuthorized), {
              format: formatWithSecurity(secured),
            }),
          ).resolves.toBe(matches);
        },
      );

      it('evaluates explicitlyDocumented() as true on a live response, even one the specification derives from a range', async () => {
        await expect(
          countMatches(explicitlyDocumented(), {
            format: rangeDerivedFormat(),
          }),
        ).resolves.toBe(1);
      });

      it('evaluates explicitlyDocumented() inside responseWith() on the declared responses', async () => {
        await expect(
          countMatches(
            responseWith(and(statusCode(200), explicitlyDocumented())),
            { format: rangeDerivedFormat() },
          ),
        ).resolves.toBe(0);
        await expect(
          countMatches(
            responseWith(and(statusCode(200), explicitlyDocumented())),
          ),
        ).resolves.toBe(1);
      });
    },
  );

  describe('range-derived transactions', () => {
    it('sends no request for a transaction explicitlyDocumented() excludes on the specification side', async () => {
      const format = createThymianFormatWithTransactions([
        [
          createHttpRequest({ method: 'get', path: '/invoices' }),
          createHttpResponse({ statusCode: 402, headers: {} }),
        ],
        [
          createHttpRequest({ method: 'get', path: '/receipts' }),
          createHttpResponse({
            statusCode: 402,
            derivedFromRange: '4XX',
            headers: {},
          }),
        ],
      ]);
      const mockContext = createMockHttpTestContext({ format });
      vi.mocked(mockContext.runRequest).mockResolvedValue({
        statusCode: 402,
        duration: 0,
        trailers: {},
        headers: {},
      });
      const context = new HttpTestApiContext('test-rule', mockContext);

      const result = await context.validateCommonHttpTransactions(
        and(statusCode(402), explicitlyDocumented()),
        (_req, _res, location) => [{ location, violation: {}, findings: [] }],
      );

      expect(mockContext.runRequest).toHaveBeenCalledTimes(1);
      expect(mockContext.runRequest).toHaveBeenCalledWith(
        expect.objectContaining({ path: '/invoices' }),
      );
      expect(result).toHaveLength(1);
    });

    it('cannot group by explicitlyDocumented()', async () => {
      const context = new HttpTestApiContext(
        'test-rule',
        createMockHttpTestContext({ format: rangeDerivedFormat() }),
      );

      await expect(
        context.validateGroupedCommonHttpTransactions(
          method('get'),
          explicitlyDocumented(),
          () => [],
        ),
      ).rejects.toThrow(
        expect.objectContaining({ name: 'UnsupportedGroupByExpression' }),
      );
    });
  });

  describe('a live status that differs from the declared one', () => {
    function contextAnswering(
      ...statusCodes: [
        path: string,
        live: number,
        headers?: HttpResponse['headers'],
      ][]
    ): {
      context: HttpTestApiContext;
      transactionIds: string[];
    } {
      const format = new ThymianFormat();
      const transactionIds = statusCodes.map(([path]) => {
        const [, , transactionId] = format.addHttpTransaction(
          createHttpRequest({ method: 'GET', path }),
          createHttpResponse({ statusCode: 401 }),
          'test-source',
        );
        return transactionId;
      });

      const mockContext = createMockHttpTestContext({
        format,
        runRequest: async (req: HttpRequest): Promise<HttpResponse> => {
          const answer = statusCodes.find(([path]) => path === req.path);
          return {
            statusCode: answer?.[1] ?? 401,
            duration: 0,
            trailers: {},
            headers: answer?.[2] ?? {},
          };
        },
      });

      return {
        context: new HttpTestApiContext('test-rule', mockContext),
        transactionIds,
      };
    }

    describe.each([
      'validateCommonHttpTransactions',
      'validateHttpTransactions',
    ] as const)('%s, named form', (validate) => {
      it('returns nothing for a pair the live re-check rejects and records it as a rejected case, naming both statuses', async () => {
        const { context } = contextAnswering(['/users', 200]);

        const results = await context[validate]({
          appliesTo: statusCode(401),
          violatedWhen: not(responseHeader('www-authenticate')),
        });

        expect(results).toEqual([]);
        const [call] = context.getRuleExecutionDiagnostics().calls;
        expect(call?.placements).toEqual([]);
        expect(call?.rejectedCases).toEqual([
          {
            testCaseIndex: 0,
            reason:
              "The live pair is outside the rule's applicability (the specification declares 401, the server answered 200).",
            rejected: [
              {
                transactionIndex: 0,
                reason:
                  "The live pair is outside the rule's applicability (the specification declares 401, the server answered 200).",
              },
            ],
          },
        ]);
      });

      it('records a pair the live re-check rejects with the declared status, naming no status', async () => {
        const { context } = contextAnswering([
          '/users',
          401,
          { 'x-rate-limit': '10' },
        ]);

        const results = await context[validate]({
          appliesTo: not(responseHeader('x-rate-limit')),
          violatedWhen: statusCode(401),
        });

        expect(results).toEqual([]);
        expect(
          context.getRuleExecutionDiagnostics().calls[0]?.rejectedCases,
        ).toEqual([
          expect.objectContaining({
            reason: "The live pair is outside the rule's applicability.",
          }),
        ]);
      });

      it('judges an applicable pair and notes the status drift', async () => {
        const { context, transactionIds } = contextAnswering(['/users', 501]);

        const results = await context[validate]({
          appliesTo: method('GET'),
          violatedWhen: statusCode(501),
        });

        expect(results).toEqual([
          expect.objectContaining({ violation: {}, findings: [] }),
          {
            location: expect.objectContaining({
              elementType: 'edge',
              elementId: transactionIds[0],
            }),
            findings: [
              expect.objectContaining({
                kind: 'informational',
                message: expect.stringContaining(
                  'the specification declares 401, the server answered 501',
                ),
              }),
            ],
          },
        ]);
        expect(
          context.getRuleExecutionDiagnostics().calls[0]?.placements,
        ).toHaveLength(2);
        expect(
          context.getRuleExecutionDiagnostics().calls[0]?.rejectedCases,
        ).toBeUndefined();
      });

      it('notes no drift when the live status is the declared one', async () => {
        const { context } = contextAnswering(['/users', 401]);

        const results = await context[validate]({
          appliesTo: method('GET'),
          violatedWhen: statusCode(501),
        });

        expect(results).toEqual([]);
      });
    });

    describe.each([
      'validateCommonHttpTransactions',
      'validateHttpTransactions',
    ] as const)('%s, positional form', (validate) => {
      it('keeps skipping the test case on a status mismatch', async () => {
        const { context } = contextAnswering(['/users', 501]);

        const results = await context[validate](method('GET'), statusCode(501));

        expect(results).toEqual([]);
        expect(
          context.getRuleExecutionDiagnostics().calls[0]?.testResult.cases[0],
        ).toMatchObject({ status: 'skipped' });
      });
    });

    describe('validateGroupedCommonHttpTransactions', () => {
      it('returns nothing for a group none of whose pairs passes the live re-check, and records it with the group reason naming both statuses', async () => {
        const { context } = contextAnswering(['/a', 200], ['/b', 500]);

        const results = await context.validateGroupedCommonHttpTransactions({
          appliesTo: statusCode(401),
          groupBy: method(),
          violatedWhen: () => [],
        });

        expect(results).toEqual([]);
        const [call] = context.getRuleExecutionDiagnostics().calls;
        expect(call?.placements).toEqual([]);
        expect(call?.rejectedCases).toEqual([
          {
            testCaseIndex: 0,
            reason: expect.stringMatching(
              /^No live pair of the group is inside the rule's applicability \(.*the specification declares 401, the server answered 200.*the specification declares 401, the server answered 500\)\.$/,
            ),
            rejected: [
              {
                transactionIndex: 0,
                reason: expect.stringContaining(
                  'the specification declares 401, the server answered 200',
                ),
              },
              {
                transactionIndex: 1,
                reason: expect.stringContaining(
                  'the specification declares 401, the server answered 500',
                ),
              },
            ],
          },
        ]);
      });

      it('judges the applicable pairs of a partly applicable group and says nothing about the rest', async () => {
        const { context, transactionIds } = contextAnswering(
          ['/a', 401],
          ['/b', 500],
        );
        const judged: unknown[] = [];

        const results = await context.validateGroupedCommonHttpTransactions({
          appliesTo: statusCode(401),
          groupBy: method(),
          violatedWhen: (_key, pairs) => {
            judged.push(...pairs.map(([, , location]) => location));
            return [];
          },
        });

        expect(judged).toEqual([
          expect.objectContaining({ elementId: transactionIds[0] }),
        ]);
        expect(results).toEqual([]);
        expect(
          context.getRuleExecutionDiagnostics().calls[0]?.rejectedCases,
        ).toEqual([
          {
            testCaseIndex: 0,
            rejected: [
              {
                transactionIndex: 1,
                reason:
                  "The live pair is outside the rule's applicability (the specification declares 401, the server answered 500).",
              },
            ],
          },
        ]);
      });

      it('notes the status drift of a judged pair', async () => {
        const { context, transactionIds } = contextAnswering(
          ['/a', 401],
          ['/b', 501],
        );

        const results = await context.validateGroupedCommonHttpTransactions({
          appliesTo: method('GET'),
          groupBy: method(),
          violatedWhen: () => [],
        });

        expect(results).toEqual([
          {
            location: expect.objectContaining({
              elementType: 'edge',
              elementId: transactionIds[1],
            }),
            findings: [
              expect.objectContaining({
                kind: 'informational',
                transactionIndex: 1,
                message: expect.stringContaining(
                  'the specification declares 401, the server answered 501',
                ),
              }),
            ],
          },
        ]);
      });
    });
  });

  describe('selecting by protocol on the specification side', () => {
    it('sends requests only for transactions described with that protocol', async () => {
      const format = new ThymianFormat();
      const [, , httpsId] = format.addHttpTransaction(
        createHttpRequest({ protocol: 'https', path: '/secure' }),
        createHttpResponse({ statusCode: 200 }),
        'test-source',
      );
      format.addHttpTransaction(
        createHttpRequest({ protocol: 'http', port: 80, path: '/plain' }),
        createHttpResponse({ statusCode: 200 }),
        'test-source',
      );

      const context = new HttpTestApiContext(
        'test-rule',
        createMockHttpTestContext({ format }),
      );

      const result = await context.validateCommonHttpTransactions(
        protocol('https'),
        (_req, _res, location) => [{ location, violation: {}, findings: [] }],
      );

      expect(result).toEqual([
        expect.objectContaining({
          location: { elementType: 'edge', elementId: httpsId },
        }),
      ]);
    });
  });
});

/** A GET /users whose 200 the specification documents only through `2XX`. */
function rangeDerivedFormat(): ThymianFormat {
  return createThymianFormatWithTransaction(
    createHttpRequest({ method: 'GET', path: '/users' }),
    createHttpResponse({ statusCode: 200, derivedFromRange: '2XX' }),
  );
}
