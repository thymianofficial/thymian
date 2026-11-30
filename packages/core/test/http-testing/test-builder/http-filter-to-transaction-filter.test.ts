import { describe, expect, it } from 'vitest';

import type { ThymianHttpRequest } from '../../../src/format/nodes/http-request.node.js';
import type { ThymianHttpResponse } from '../../../src/format/nodes/http-response.node.js';
import { explicitlyDocumented } from '../../../src/http-filter.js';
import { responseScopeHttpFilterToTransactionFilter } from '../../../src/http-testing/test-builder/compilers/http-filter-to-transaction-filter.js';

const request: ThymianHttpRequest = {
  type: 'http-request',
  label: 'GET /resource',
  sourceName: 'test',
  host: 'localhost',
  port: 8080,
  protocol: 'http',
  path: '/resource',
  method: 'GET',
  headers: {},
  queryParameters: {},
  cookies: {},
  pathParameters: {},
  mediaType: '',
};

function responseNode(
  overrides: Partial<ThymianHttpResponse>,
): ThymianHttpResponse {
  return {
    type: 'http-response',
    label: 'response',
    sourceName: 'test',
    headers: {},
    mediaType: 'application/json',
    statusCode: 200,
    ...overrides,
  };
}

function matchesExplicitlyDocumented(response: ThymianHttpResponse): boolean {
  const filter = responseScopeHttpFilterToTransactionFilter(
    explicitlyDocumented(),
  );

  return filter(request, 'req', response, 'res', [['res', response]]);
}

describe('responseScopeHttpFilterToTransactionFilter', () => {
  it('rejects a range-derived response for explicitlyDocumented()', () => {
    expect(
      matchesExplicitlyDocumented(
        responseNode({ statusCode: 402, derivedFromRange: '4XX' }),
      ),
    ).toBe(false);
  });

  it('rejects the default response for explicitlyDocumented()', () => {
    expect(
      matchesExplicitlyDocumented(responseNode({ statusCode: 'default' })),
    ).toBe(false);
  });

  it('accepts a response documented under its own code for explicitlyDocumented()', () => {
    expect(matchesExplicitlyDocumented(responseNode({ statusCode: 402 }))).toBe(
      true,
    );
  });
});
