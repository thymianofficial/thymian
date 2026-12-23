import { describe, expect, it } from 'vitest';

import { httpFilterExpressionToGroupByFn } from '../../src/format/http-filter-expression-to-group-by-fn.js';
import { ThymianFormat } from '../../src/format/thymian-format.js';
import {
  and,
  type HttpFilterExpression,
  method,
  path,
  queryParameter,
  requestHeader,
  responseHeader,
  url,
} from '../../src/index.js';

// A header's or query parameter's value is a fact only live traffic carries,
// so it cannot be a grouping key over the specification.
const unsupported: [string, HttpFilterExpression][] = [
  ['requestHeader', requestHeader('x-tenant')],
  ['responseHeader', responseHeader('etag')],
  ['queryParam', queryParameter('page')],
  ['requestHeader without a name', { type: 'requestHeader', kind: 'request' }],
  ['responseHeader without a name', responseHeader()],
  ['queryParam without a name', queryParameter()],
];

describe('httpFilterExpressionToGroupByFn', () => {
  it.each(unsupported)('throws when compiling %s', (_, expression) => {
    expect(() => httpFilterExpressionToGroupByFn(expression)).toThrow(
      expect.objectContaining({ name: 'UnsupportedGroupByExpression' }),
    );
  });

  it.each(unsupported)(
    'throws when compiling %s nested in and(), with no transaction grouped',
    (_, expression) => {
      expect(() =>
        httpFilterExpressionToGroupByFn(and(url(), expression)),
      ).toThrow(
        expect.objectContaining({ name: 'UnsupportedGroupByExpression' }),
      );
    },
  );

  it('keeps grouping by supported expressions', () => {
    const sourceName = 'test-source';
    const format = new ThymianFormat();
    format.addHttpTransaction(
      {
        type: 'http-request',
        host: 'localhost',
        port: 8080,
        protocol: 'http',
        path: '/users',
        method: 'get',
        headers: {},
        queryParameters: {},
        cookies: {},
        pathParameters: {},
        mediaType: '',
        label: 'GET http://localhost:8080/users',
        sourceName,
      },
      {
        type: 'http-response',
        headers: {},
        mediaType: 'application/json',
        statusCode: 200,
        label: '200 OK',
        sourceName,
      },
      sourceName,
    );
    const [transaction] = format.getThymianHttpTransactions();
    if (!transaction) {
      throw new Error('fixture has no transaction');
    }

    const key = httpFilterExpressionToGroupByFn(and(method(), path()))(
      transaction,
      format,
    );

    expect(key).toBe('GET /users');
  });
});
