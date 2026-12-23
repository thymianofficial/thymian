import {
  and,
  type HttpFilterExpression,
  method,
  path,
  queryParameter,
  requestHeader,
  responseHeader,
  url,
} from '@thymian/core';
import {
  createHttpRequest,
  createHttpResponse,
  createThymianFormatWithTransaction,
} from '@thymian/core-testing';
import { describe, expect, it } from 'vitest';

import { httpFilterToGroupByFn } from '../../src/visitors/http-filter-to-static-by-fn.js';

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

describe('httpFilterToGroupByFn', () => {
  it.each(unsupported)('throws when compiling %s', (_, expression) => {
    expect(() => httpFilterToGroupByFn(expression)).toThrow(
      expect.objectContaining({ name: 'UnsupportedGroupByExpression' }),
    );
  });

  it.each(unsupported)(
    'throws when compiling %s nested in and(), with no transaction grouped',
    (_, expression) => {
      expect(() => httpFilterToGroupByFn(and(url(), expression))).toThrow(
        expect.objectContaining({ name: 'UnsupportedGroupByExpression' }),
      );
    },
  );

  it('keeps grouping by supported expressions', () => {
    const format = createThymianFormatWithTransaction(
      createHttpRequest({ method: 'get', path: '/users' }),
      createHttpResponse({ statusCode: 200 }),
    );
    const [transaction] = format.getThymianHttpTransactions();
    if (!transaction) {
      throw new Error('fixture has no transaction');
    }

    const key = httpFilterToGroupByFn(and(method(), path()))(
      transaction,
      format,
    );

    expect(key).toBe('GET /users');
  });
});
