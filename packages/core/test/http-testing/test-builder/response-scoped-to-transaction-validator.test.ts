import { AssertionError } from 'node:assert';

import { describe, expect, it } from 'vitest';

import {
  and,
  constant,
  explicitlyDocumented,
  hasResponseBody,
  not,
  or,
  responseHeader,
  responseMediaType,
  responseTrailer,
  statusCode,
  xor,
} from '../../../src/http-filter.js';
import type { HttpTestCaseStepTransaction } from '../../../src/http-testing/http-test/index.js';
import { compileResponseScopedExpressionToTransactionValidationFn } from '../../../src/http-testing/test-builder/compilers/response-scoped-to-transaction-validator.js';
import type { HttpFilterExpression } from '../../../src/index.js';

function transactionWithResponse(
  response: Record<string, unknown>,
): HttpTestCaseStepTransaction {
  return { response } as unknown as HttpTestCaseStepTransaction;
}

describe('compileResponseScopedExpressionToTransactionValidationFn', () => {
  it('throws a descriptive AssertionError for a status code mismatch', () => {
    const validate = compileResponseScopedExpressionToTransactionValidationFn(
      statusCode(200),
    );
    const transaction = transactionWithResponse({
      statusCode: 500,
      headers: {},
      trailers: {},
      duration: 0,
    });

    expect(() => validate(transaction)).toThrow(
      /Response status code should be 200/,
    );

    try {
      validate(transaction);
    } catch (error) {
      expect(error).toBeInstanceOf(AssertionError);
      expect((error as AssertionError).expected).toBe(200);
      expect((error as AssertionError).actual).toBe(500);
    }
  });

  it('describes a content-type mismatch', () => {
    const validate = compileResponseScopedExpressionToTransactionValidationFn(
      responseMediaType('application/json'),
    );
    const transaction = transactionWithResponse({
      statusCode: 200,
      headers: { 'content-type': 'text/plain' },
      trailers: {},
      duration: 0,
    });

    expect(() => validate(transaction)).toThrow(
      /Response Content-Type should be "application\/json"/,
    );
  });

  it('passes when the response matches', () => {
    const validate = compileResponseScopedExpressionToTransactionValidationFn(
      statusCode(200),
    );
    const transaction = transactionWithResponse({
      statusCode: 200,
      headers: {},
      trailers: {},
      duration: 0,
    });

    expect(() => validate(transaction)).not.toThrow();
  });

  it('passes explicitlyDocumented() on any live response, which really carries its status', () => {
    const validate = compileResponseScopedExpressionToTransactionValidationFn(
      explicitlyDocumented(),
    );
    const transaction = transactionWithResponse({
      statusCode: 402,
      headers: {},
      trailers: {},
      duration: 0,
    });

    expect(() => validate(transaction)).not.toThrow();
  });

  describe('combinators', () => {
    const ok = transactionWithResponse({
      statusCode: 200,
      headers: {},
      trailers: {},
      duration: 0,
    });

    function failureOf(
      expression: HttpFilterExpression,
      transaction: HttpTestCaseStepTransaction = ok,
    ): AssertionError {
      try {
        compileResponseScopedExpressionToTransactionValidationFn(expression)(
          transaction,
        );
      } catch (error) {
        expect(error).toBeInstanceOf(AssertionError);
        return error as AssertionError;
      }
      throw new Error('expected the validation to fail');
    }

    function passes(
      expression: HttpFilterExpression,
      transaction: HttpTestCaseStepTransaction = ok,
    ): void {
      expect(() =>
        compileResponseScopedExpressionToTransactionValidationFn(expression)(
          transaction,
        ),
      ).not.toThrow();
    }

    it('passes or() when one branch holds', () => {
      passes(or(statusCode(404), statusCode(200)));
      passes(or(statusCode(200), statusCode(404)));
    });

    it('fails or() when no branch holds, listing every alternative and why it failed', () => {
      const error = failureOf(or(statusCode(404), statusCode(500)));

      expect(error.message).toContain(
        'Response should satisfy at least one of: Response status code should be 404; Response status code should be 500',
      );
      expect(error.message).toContain('Response status code should be 404');
      expect(error.message).toContain('Response status code should be 500');
      expect(error.operator).toBe('or');
      expect(error.expected).toBeUndefined();
      expect(error.actual).toBeUndefined();
    });

    it('passes xor() when exactly one branch holds', () => {
      passes(xor(statusCode(200), statusCode(404)));
      passes(xor(statusCode(404), statusCode(200)));
    });

    it('fails xor() when both branches hold', () => {
      const error = failureOf(xor(statusCode(200), hasResponseBody(false)));

      expect(error.message).toBe(
        'Response should satisfy exactly one of: Response status code should be 200; Response should not have a body — both held',
      );
      expect(error.operator).toBe('xor');
      expect(error.expected).toBeUndefined();
      expect(error.actual).toBeUndefined();
    });

    it('fails xor() when neither branch holds', () => {
      const error = failureOf(xor(statusCode(404), statusCode(500)));

      expect(error.message).toBe(
        'Response should satisfy exactly one of: Response status code should be 404; Response status code should be 500 — neither held',
      );
      expect(error.operator).toBe('xor');
    });

    it('reports the first failing branch of and() unchanged', () => {
      const error = failureOf(
        and(statusCode(200), statusCode(404), statusCode(500)),
      );

      expect(error.message).toBe(failureOf(statusCode(404)).message);
      expect(error.operator).toBe('strictEqual');
      expect(error.expected).toBe(404);
      expect(error.actual).toBe(200);
    });

    it('passes and() when every branch holds', () => {
      passes(and(statusCode(200), hasResponseBody(false)));
    });

    it('passes not() over a failing check', () => {
      passes(not(statusCode(404)));
      passes(not(constant(false)));
    });

    it('fails not() over a passing check, naming what must not hold', () => {
      const error = failureOf(not(statusCode(200)));

      expect(error.message).toBe(
        'Response should not: Response status code should be 200',
      );
      expect(error.operator).toBe('not');
      expect(error.expected).toBeUndefined();
      expect(error.actual).toBeUndefined();
    });

    it('fails not(constant(true))', () => {
      expect(failureOf(not(constant(true))).operator).toBe('not');
    });
  });

  describe('single checks', () => {
    function response(
      fields: Record<string, unknown>,
    ): HttpTestCaseStepTransaction {
      return transactionWithResponse({
        statusCode: 200,
        headers: {},
        trailers: {},
        duration: 0,
        ...fields,
      });
    }

    function validate(
      expression: HttpFilterExpression,
      transaction: HttpTestCaseStepTransaction,
    ): () => void {
      return () =>
        compileResponseScopedExpressionToTransactionValidationFn(expression)(
          transaction,
        );
    }

    it('fails constant(false) and passes constant(true)', () => {
      expect(validate(constant(false), response({}))).toThrow(AssertionError);
      expect(validate(constant(true), response({}))).not.toThrow();
    });

    it('passes hasResponseBody(false) without a body', () => {
      expect(validate(hasResponseBody(false), response({}))).not.toThrow();
      expect(
        validate(hasResponseBody(false), response({ body: null })),
      ).not.toThrow();
    });

    it('fails hasResponseBody(false) with a body', () => {
      expect(
        validate(hasResponseBody(false), response({ body: '{}' })),
      ).toThrow(/Response should not have a body/);
    });

    it('keeps hasResponseBody() requiring a body', () => {
      expect(validate(hasResponseBody(), response({}))).toThrow(
        /Response should have a body/,
      );
      expect(
        validate(hasResponseBody(true), response({ body: '{}' })),
      ).not.toThrow();
    });

    it('fails responseHeader(name, value) on a different value', () => {
      const transaction = response({ headers: { 'X-Mode': 'b' } });

      expect(validate(responseHeader('x-mode', 'a'), transaction)).toThrow(
        /Response header "x-mode" should be "a"/,
      );
      expect(
        validate(responseHeader('x-mode', 'b'), transaction),
      ).not.toThrow();
    });

    it('keeps responseHeader(name) requiring presence, case-insensitively', () => {
      const transaction = response({ headers: { 'X-Mode': 'b' } });

      expect(validate(responseHeader('x-mode'), transaction)).not.toThrow();
      expect(validate(responseHeader('x-other'), transaction)).toThrow(
        /Response should include header "x-other"/,
      );
    });

    it('passes responseMediaType() when the content-type carries parameters', () => {
      expect(
        validate(
          responseMediaType('application/json'),
          response({
            headers: { 'content-type': 'application/json; charset=utf-8' },
          }),
        ),
      ).not.toThrow();
    });

    it('keeps the expected and actual values of a content-type mismatch', () => {
      try {
        validate(
          responseMediaType('application/json'),
          response({ headers: { 'content-type': 'text/plain' } }),
        )();
        expect.unreachable();
      } catch (error) {
        expect((error as AssertionError).expected).toBe('application/json');
        expect((error as AssertionError).actual).toBe('text/plain');
      }
    });

    it('looks responseTrailer() names up case-insensitively', () => {
      const transaction = response({ trailers: { 'Server-Timing': 'x' } });

      expect(
        validate(responseTrailer('server-timing'), transaction),
      ).not.toThrow();
      expect(
        validate(responseTrailer('server-timing', 'x'), transaction),
      ).not.toThrow();
      expect(
        validate(responseTrailer('server-timing', 'y'), transaction),
      ).toThrow(/Response trailer "server-timing" should be "y"/);
    });
  });
});
