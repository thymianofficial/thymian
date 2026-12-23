import {
  and,
  explicitlyDocumented,
  method,
  not,
  path,
  requestHeader,
  responseHeader,
  responseMediaType,
  responseWith,
  statusCode,
  statusCodeRange,
  successfulStatusCode,
} from '@thymian/core';
import { NoopLogger } from '@thymian/core';
import {
  createHttpRequest,
  createHttpResponse,
  createThymianFormat,
  createThymianFormatWithTransaction,
  createThymianFormatWithTransactions,
} from '@thymian/core-testing';
import { describe, expect, it, vi } from 'vitest';

import { StaticApiContext } from '../../src/static-api-context.js';

describe('StaticApiContext', () => {
  describe('validateCommonHttpTransactions', () => {
    it('should return violations when filter expression matches', () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );
      const edgeId = format.getHttpTransactions()[0]?.[2];

      const context = new StaticApiContext(format, new NoopLogger());

      const result = context.validateCommonHttpTransactions(
        statusCode(200),
        not(method('post')),
      );

      expect(result).toHaveLength(1);
      expect(result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            location: { elementType: 'edge', elementId: edgeId, pointer: '' },
          }),
        ]),
      );
    });

    it('should return empty array when no transactions match filter', () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const context = new StaticApiContext(format, new NoopLogger());

      const result = context.validateCommonHttpTransactions(statusCode(404));

      expect(result).toHaveLength(0);
    });

    it('should return violation for matching validation function', () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const context = new StaticApiContext(format, new NoopLogger());

      const result = context.validateCommonHttpTransactions(
        statusCode(200),
        (req, res, location) => [{ location, violation: {}, findings: [] }],
      );

      expect(result).toHaveLength(1);
    });

    it('should return violation with custom message', () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const context = new StaticApiContext(format, new NoopLogger());

      const result = context.validateCommonHttpTransactions(
        statusCode(200),
        (req, res, location) => [
          {
            location,
            violation: { message: 'Custom violation message' },
            findings: [],
          },
        ],
      );

      expect(result).toHaveLength(1);
      expect(result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            violation: { message: 'Custom violation message' },
          }),
        ]),
      );
    });

    it('should not return violations when validation function returns empty array', () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const context = new StaticApiContext(format, new NoopLogger());

      const result = context.validateCommonHttpTransactions(
        statusCode(200),
        () => [],
      );

      expect(result).toHaveLength(0);
    });

    it('should handle multiple transactions', () => {
      const format = createThymianFormat();
      format.addHttpTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({
          statusCode: 200,
          headers: {},
          mediaType: 'text/plain',
        }),
        'test-source-1',
      );
      format.addHttpTransaction(
        createHttpRequest({ method: 'get', path: '/posts' }),
        createHttpResponse({
          statusCode: 200,
          headers: {},
          mediaType: 'text/plain',
        }),
        'test-source-2',
      );
      const [, , id] = format.addHttpTransaction(
        createHttpRequest({ method: 'get', path: '/comments' }),
        createHttpResponse({
          statusCode: 200,
          mediaType: 'application/json',
        }),
        'test-source-3',
      );

      const context = new StaticApiContext(format, new NoopLogger());

      const result = context.validateCommonHttpTransactions(
        statusCode(200),
        responseMediaType('application/json'),
      );

      expect(result).toHaveLength(1);
      expect(result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            location: { elementType: 'edge', elementId: id, pointer: '' },
          }),
        ]),
      );
    });

    it('should combine filter and validation expressions with and', () => {
      const format = createThymianFormat();
      const [, , id] = format.addHttpTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
        'test-source-1',
      );
      format.addHttpTransaction(
        createHttpRequest({ method: 'post', path: '/users' }),
        createHttpResponse({ statusCode: 201, headers: {} }),
        'test-source-2',
      );

      const context = new StaticApiContext(format, new NoopLogger());

      const result = context.validateCommonHttpTransactions(
        and(method('get'), statusCode(200)),
      );

      expect(result).toHaveLength(1);
      expect(result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            location: {
              elementType: 'edge',
              elementId: id,
              pointer: '',
            },
          }),
        ]),
      );
    });

    it('should ignore skipped origins', () => {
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
        createHttpResponse({ statusCode: 201, headers: {} }),
        'test-source-2',
      );

      const context = new StaticApiContext(
        format,
        new NoopLogger(),
        () => undefined,
        ['*.example.com'],
      );

      const result = context.validateCommonHttpTransactions(path('/users'));

      expect(result).toHaveLength(1);
      expect(result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            location: {
              elementType: 'edge',
              elementId: id,
              pointer: '',
            },
          }),
        ]),
      );
    });
  });

  describe('a header value', () => {
    const format = () =>
      createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );
    const valueError =
      /compares a header value, which only live traffic carries/;

    it('throws when appliesTo compares one', () => {
      const context = new StaticApiContext(format(), new NoopLogger());

      expect(() =>
        context.validateCommonHttpTransactions({
          appliesTo: and(
            requestHeader('expect'),
            not(requestHeader('expect', '100-continue')),
          ),
          violatedWhen: not(statusCode(417)),
        }),
      ).toThrow(valueError);
    });

    it('throws when violatedWhen compares one', () => {
      const context = new StaticApiContext(format(), new NoopLogger());

      expect(() =>
        context.validateCommonHttpTransactions({
          appliesTo: statusCode(200),
          violatedWhen: responseHeader('content-encoding', 'x-gzip'),
        }),
      ).toThrow(valueError);
    });

    it('names the fix in the error', () => {
      const context = new StaticApiContext(format(), new NoopLogger());

      expect(() =>
        context.validateCommonHttpTransactions(
          responseHeader('content-encoding', 'x-gzip'),
        ),
      ).toThrow(
        /compare the value in violatedWhen of a rule for analyze or test/,
      );
    });

    it('still matches a header by name alone', () => {
      const context = new StaticApiContext(
        createThymianFormatWithTransaction(
          createHttpRequest({ method: 'get', path: '/users' }),
          createHttpResponse({
            statusCode: 200,
            headers: {
              'Content-Encoding': {
                required: false,
                schema: { type: 'string' },
                style: { style: 'simple', explode: false },
              },
            },
          }),
        ),
        new NoopLogger(),
      );

      expect(
        context.validateCommonHttpTransactions(
          responseHeader('content-encoding'),
        ),
      ).toHaveLength(1);
    });
  });

  describe('default transactions', () => {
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

    const statusesOf = (
      result: ReturnType<StaticApiContext['validateCommonHttpTransactions']>,
    ): (number | 'default' | undefined)[] =>
      result.map((violation) => {
        const location = violation.location;

        return typeof location !== 'string'
          ? format.getThymianHttpTransactionById(location.elementId)?.thymianRes
              .statusCode
          : undefined;
      });

    it('are seen by lint, but never selected by a status filter', () => {
      const context = new StaticApiContext(format, new NoopLogger());

      expect(
        statusesOf(
          context.validateCommonHttpTransactions(
            statusCodeRange(100, 599),
            method('get'),
          ),
        ),
      ).toStrictEqual([200]);
      expect(
        statusesOf(
          context.validateCommonHttpTransactions(
            successfulStatusCode(),
            method('get'),
          ),
        ),
      ).toStrictEqual([200]);
    });

    it('are selected by the negation of a status filter', () => {
      const context = new StaticApiContext(format, new NoopLogger());

      expect(
        statusesOf(
          context.validateCommonHttpTransactions(
            not(statusCode(200)),
            method('get'),
          ),
        ),
      ).toStrictEqual(['default']);
      expect(
        statusesOf(
          context.validateCommonHttpTransactions(
            not(statusCodeRange(100, 599)),
            method('get'),
          ),
        ),
      ).toStrictEqual(['default']);
    });
  });

  describe('range-derived transactions', () => {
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
      [
        createHttpRequest({ method: 'get', path: '/refunds' }),
        createHttpResponse({ statusCode: 'default', headers: {} }),
      ],
    ]);

    const pathsOf = (
      result: ReturnType<StaticApiContext['validateCommonHttpTransactions']>,
    ): (string | undefined)[] =>
      result.map((violation) => {
        const location = violation.location;

        return typeof location !== 'string'
          ? format.getThymianHttpTransactionById(location.elementId)?.thymianReq
              .path
          : undefined;
      });

    it('are not selected by explicitlyDocumented(), and neither is a default one', () => {
      const context = new StaticApiContext(format, new NoopLogger());

      expect(
        pathsOf(
          context.validateCommonHttpTransactions(
            and(statusCode(402), explicitlyDocumented()),
            method('get'),
          ),
        ),
      ).toStrictEqual(['/invoices']);
      expect(
        pathsOf(
          context.validateCommonHttpTransactions(
            not(explicitlyDocumented()),
            method('get'),
          ),
        ),
      ).toStrictEqual(['/receipts', '/refunds']);
    });

    it('do not count as the response an operation documents under its own code', () => {
      const context = new StaticApiContext(format, new NoopLogger());

      expect(
        pathsOf(
          context.validateCommonHttpTransactions(
            responseWith(and(statusCode(402), explicitlyDocumented())),
            method('get'),
          ),
        ),
      ).toStrictEqual(['/invoices']);
    });

    it('cannot be grouped by explicitlyDocumented()', () => {
      const context = new StaticApiContext(format, new NoopLogger());

      expect(() =>
        context.validateGroupedCommonHttpTransactions(
          method('get'),
          explicitlyDocumented(),
          () => [],
        ),
      ).toThrow(
        expect.objectContaining({ name: 'UnsupportedGroupByExpression' }),
      );
    });
  });

  describe('validateGroupedCommonHttpTransactions', () => {
    it('should group transactions by status code and validate', () => {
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
        createHttpRequest({ method: 'get', path: '/error' }),
        createHttpResponse({ statusCode: 404, headers: {} }),
        'test-source-3',
      );

      const context = new StaticApiContext(format, new NoopLogger());

      const result = context.validateGroupedCommonHttpTransactions(
        method('get'),
        statusCode(),
        (key, transactions) => {
          if (key === '200' && transactions.length !== 3) {
            return [
              {
                location: {
                  elementType: 'node' as const,
                  elementId: 'group-violation',
                },
                violation: {
                  message: `Expected 3 transactions with status 200, got ${transactions.length}`,
                },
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
            location: { elementType: 'node', elementId: 'group-violation' },
            violation: {
              message: 'Expected 3 transactions with status 200, got 2',
            },
          }),
        ]),
      );
    });

    it('locates a result on the group key on the group, naming its member transactions', () => {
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
      format.addHttpTransaction(
        createHttpRequest({ method: 'get', path: '/error' }),
        createHttpResponse({ statusCode: 404, headers: {} }),
        'test-source',
      );

      const context = new StaticApiContext(format, new NoopLogger());

      const result = context.validateGroupedCommonHttpTransactions({
        appliesTo: method('get'),
        groupBy: statusCode(),
        violatedWhen: (key) =>
          key === '200'
            ? [
                {
                  location: key,
                  violation: { message: 'flagged' },
                  findings: [],
                },
              ]
            : [],
      });

      expect(result).toEqual([
        {
          location: {
            elementType: 'group',
            key: '200',
            members: [
              { elementType: 'edge', elementId: usersListed },
              { elementType: 'edge', elementId: postsListed },
            ],
          },
          violation: { message: 'flagged' },
          findings: [],
        },
      ]);
    });

    it('keeps a result on one member of a group on that member', () => {
      const format = createThymianFormat();
      format.addHttpTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
        'test-source',
      );
      const [, , postsListed] = format.addHttpTransaction(
        createHttpRequest({ method: 'get', path: '/posts' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
        'test-source',
      );

      const context = new StaticApiContext(format, new NoopLogger());

      const result = context.validateGroupedCommonHttpTransactions({
        appliesTo: method('get'),
        groupBy: statusCode(),
        violatedWhen: (_key, [, [, , location] = []]) =>
          location ? [{ location, violation: {}, findings: [] }] : [],
      });

      expect(result).toEqual([
        {
          location: { elementType: 'edge', elementId: postsListed },
          violation: {},
          findings: [],
        },
      ]);
    });

    it('should handle empty groups', () => {
      const format = createThymianFormat();

      const context = new StaticApiContext(format, new NoopLogger());

      const result = context.validateGroupedCommonHttpTransactions(
        method('get'),
        statusCode(),
        () => [],
      );

      expect(result).toHaveLength(0);
    });

    it('should group by method', () => {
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

      const context = new StaticApiContext(format, new NoopLogger());

      const groupKeys: string[] = [];
      context.validateGroupedCommonHttpTransactions(
        statusCode(200),
        method(),
        (key) => {
          groupKeys.push(key);
          return [];
        },
      );

      expect(groupKeys).toStrictEqual(['GET']);
    });
  });

  describe('validateHttpTransactions({ appliesTo, violatedWhen })', () => {
    function createContext() {
      const format = createThymianFormat();
      const reqId = format.addRequest(
        createHttpRequest({ method: 'get', path: '/users' }),
      );
      format.addResponseToRequest(
        reqId,
        createHttpResponse({ statusCode: 200 }),
      );
      format.addResponseToRequest(
        reqId,
        createHttpResponse({ statusCode: 404 }),
      );

      return new StaticApiContext(format, new NoopLogger());
    }

    it('calls violatedWhen only for described pairs appliesTo accepts', () => {
      const violatedWhen = vi.fn(() => true);

      const result = createContext().validateHttpTransactions({
        appliesTo: (_req, res) => res.statusCode === 404,
        violatedWhen,
      });

      expect(result).toHaveLength(1);
      expect(violatedWhen).toHaveBeenCalledTimes(1);
      expect(violatedWhen).toHaveBeenCalledWith(
        expect.objectContaining({ path: '/users' }),
        expect.objectContaining({ statusCode: 404 }),
        expect.arrayContaining([expect.objectContaining({ statusCode: 200 })]),
      );
    });

    it('reports the violation violatedWhen returns', () => {
      const result = createContext().validateHttpTransactions({
        appliesTo: (_req, res) => res.statusCode === 404,
        violatedWhen: (req) => ({
          violation: { message: `No 404 for ${req.path}` },
        }),
      });

      expect(result).toEqual([
        expect.objectContaining({
          violation: { message: 'No 404 for /users' },
        }),
      ]);
    });

    it('reports nothing when violatedWhen returns false', () => {
      const result = createContext().validateHttpTransactions({
        appliesTo: () => true,
        violatedWhen: () => false,
      });

      expect(result).toEqual([]);
    });
  });

  describe('validateHttpTransactions', () => {
    it('should validate transactions using filter function', () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const context = new StaticApiContext(format, new NoopLogger());

      const result = context.validateHttpTransactions(
        (req, res) => req.method === 'get' && res.statusCode === 200,
      );

      expect(result).toHaveLength(1);
    });

    it('should validate with custom validation function', () => {
      const format = createThymianFormatWithTransaction(
        createHttpRequest({ method: 'get', path: '/users' }),
        createHttpResponse({ statusCode: 200, headers: {} }),
      );

      const context = new StaticApiContext(format, new NoopLogger());

      const result = context.validateHttpTransactions(
        (req) => req.method === 'get',
        (req) => ({
          violation: { message: `Found GET request to ${req.path}` },
        }),
      );

      expect(result).toHaveLength(1);
      expect(result?.[0]?.violation?.message).toBe(
        'Found GET request to /users',
      );
    });

    it('should handle multiple responses for the same request', () => {
      const format = createThymianFormat();

      const reqId = format.addRequest({
        cookies: {},
        headers: {},
        host: '',
        label: '',
        mediaType: '',
        method: 'get',
        path: '/api/users',
        pathParameters: {},
        port: 8080,
        protocol: 'http',
        queryParameters: {},
        sourceName: '',
        type: 'http-request',
      });

      const [, transactionId] = format.addResponseToRequest(reqId, {
        headers: {},
        label: '',
        mediaType: '',
        sourceName: '',
        statusCode: 200,
        type: 'http-response',
      });

      format.addResponseToRequest(reqId, {
        headers: {},
        label: '',
        mediaType: '',
        sourceName: '',
        statusCode: 400,
        type: 'http-response',
      });

      format.addResponseToRequest(reqId, {
        headers: {},
        label: '',
        mediaType: '',
        sourceName: '',
        statusCode: 404,
        type: 'http-response',
      });

      const context = new StaticApiContext(format, new NoopLogger());

      const result = context.validateHttpTransactions(
        (req, res) => res.statusCode === 200,
      );

      expect(result).toHaveLength(1);
      expect(result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            location: {
              elementType: 'edge',
              elementId: transactionId,
            },
          }),
        ]),
      );
    });
  });
});
