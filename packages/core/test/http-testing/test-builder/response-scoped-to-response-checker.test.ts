import { describe, expect, it } from 'vitest';

import type { HttpResponse } from '../../../src/http.js';
import { explicitlyDocumented } from '../../../src/http-filter.js';
import { compileResponseScopedToResponseChecker } from '../../../src/http-testing/test-builder/compilers/response-scoped-to-response-checker.js';

describe('compileResponseScopedToResponseChecker', () => {
  it('passes explicitlyDocumented() on any live response, which really carries its status', () => {
    const response: HttpResponse = {
      statusCode: 402,
      headers: {},
      trailers: {},
      duration: 0,
    };

    expect(
      compileResponseScopedToResponseChecker(explicitlyDocumented(), response),
    ).toBe(true);
  });
});
