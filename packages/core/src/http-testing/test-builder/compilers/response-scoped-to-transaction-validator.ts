import { AssertionError } from 'node:assert';

import type { HttpFilterExpression } from '../../../index.js';
import { getHeader } from '../../../index.js';
import type { HttpTestCaseStepTransaction } from '../../http-test/index.js';
import type { HttpTestCaseTransactionValidationFn } from '../../operators/index.js';

/**
 * Whether a response filter holds for one transaction. Every verdict carries a
 * description, so a combinator can name a branch that held as well as one that
 * failed. Internal: only the compiled function below turns it into a throw.
 */
type Verdict =
  | { holds: true; description: string }
  | {
      holds: false;
      description: string;
      message: string;
      operator?: string;
      expected?: unknown;
      actual?: unknown;
    };

type Evaluate = (transaction: HttpTestCaseStepTransaction) => Verdict;

/**
 * Compiles a response filter into a validation function for builder
 * `.expectForTransactions`. The filter is evaluated to a verdict, so `or`,
 * `xor` and `not` combine as booleans; a failing verdict is thrown once, here,
 * as the `AssertionError` the `expectForTransactions` operator records.
 */
export function compileResponseScopedExpressionToTransactionValidationFn(
  expression: HttpFilterExpression,
): HttpTestCaseTransactionValidationFn {
  const evaluate = compile(expression);

  return (transaction) => {
    const verdict = evaluate(transaction);

    if (!verdict.holds) {
      throw new AssertionError({
        message: verdict.message,
        operator: verdict.operator,
        expected: verdict.expected,
        actual: verdict.actual,
      });
    }
  };
}

/** A single check's verdict: a failure quotes its description as the message. */
function check(
  holds: boolean,
  description: string,
  failure: { operator: string; expected: unknown; actual: unknown },
): Verdict {
  return holds
    ? { holds: true, description }
    : { holds: false, description, message: description, ...failure };
}

function strictEqual(
  actual: unknown,
  expected: unknown,
  description: string,
): Verdict {
  return check(actual === expected, description, {
    operator: 'strictEqual',
    expected,
    actual,
  });
}

/** Mirrors `assert.ok`: expected `true`, actual the value tested. */
function ok(holds: boolean, actual: unknown, description: string): Verdict {
  return check(holds, description, { operator: '==', expected: true, actual });
}

function failed(
  description: string,
  message = description,
  operator?: string,
): Verdict {
  return { holds: false, description, message, operator };
}

function compile(expression: HttpFilterExpression): Evaluate {
  if (expression.kind === 'request') {
    throw new Error(
      'Cannot used an request-based HTTP filter in a response-based context.',
    );
  }

  switch (expression.type) {
    case 'responseMediaType': {
      const description = `Response Content-Type should be "${expression.mediaType}"`;

      return (transaction) => {
        const contentType = transaction.response?.headers['content-type'];
        const holds =
          typeof contentType === 'string' &&
          contentType.includes(expression.mediaType ?? '');

        // Labelled strictEqual, as the report has always shown it.
        return check(holds, description, {
          operator: 'strictEqual',
          expected: expression.mediaType,
          actual: contentType,
        });
      };
    }
    case 'responseTrailer': {
      const { trailer, value } = expression;

      if (typeof trailer === 'undefined') {
        return () => ({
          holds: true,
          description: 'Response may carry any trailer',
        });
      }

      if (typeof value === 'undefined') {
        const description = `Response should include trailer "${trailer}"`;
        return (transaction) => {
          const actual = getHeader(transaction.response?.trailers, trailer);
          return ok(actual !== undefined, actual, description);
        };
      }

      const description = `Response trailer "${trailer}" should be "${value}"`;
      return (transaction) =>
        strictEqual(
          getHeader(transaction.response?.trailers, trailer),
          value,
          description,
        );
    }
    case 'constant': {
      const description = `Response should satisfy constant(${String(expression.value)})`;

      return () =>
        expression.value ? { holds: true, description } : failed(description);
    }
    case 'explicitlyDocumented':
      // A live response really carries its status (ADR-0032).
      return () => ({
        holds: true,
        description: 'Response status should be explicitly documented',
      });
    case 'statusCode': {
      const description = `Response status code should be ${expression.code}`;

      return (transaction) =>
        strictEqual(
          transaction.response?.statusCode,
          expression.code,
          description,
        );
    }
    case 'hasResponseBody': {
      const wanted = expression.hasBody ?? true;
      const description = wanted
        ? 'Response should have a body'
        : 'Response should not have a body';

      return (transaction) => {
        const body = transaction.response?.body;
        const hasBody = body !== undefined && body !== null;

        return wanted
          ? ok(hasBody, body, description)
          : strictEqual(hasBody, false, description);
      };
    }
    case 'responseHeader': {
      const { header, value } = expression;

      if (typeof header === 'undefined') {
        return () => ({
          holds: true,
          description: 'Response may carry any header',
        });
      }

      if (typeof value === 'undefined') {
        const description = `Response should include header "${header}"`;
        return (transaction) => {
          const present =
            getHeader(transaction.response?.headers, header) !== undefined;
          return ok(present, present, description);
        };
      }

      const description = `Response header "${header}" should be "${value}"`;
      return (transaction) =>
        strictEqual(
          getHeader(transaction.response?.headers, header),
          value,
          description,
        );
    }
    case 'statusCodeRange': {
      const description = `Response status code should be between ${expression.start} and ${expression.end}`;

      return (transaction) => {
        const code = transaction.response?.statusCode;
        const holds =
          typeof code === 'number' &&
          Number.isInteger(code) &&
          code >= expression.start &&
          code <= expression.end;

        // Like the chained `assert.ok` calls before: a missing code is
        // reported as itself, a present one as the failed comparison.
        return ok(holds, typeof code === 'number' ? false : code, description);
      };
    }
    case 'and': {
      const branches = expression.filters.map(compile);

      return (transaction) => {
        const verdicts: Verdict[] = [];

        for (const branch of branches) {
          const verdict = branch(transaction);
          if (!verdict.holds) {
            return verdict;
          }
          verdicts.push(verdict);
        }

        return {
          holds: true,
          description: `Response should satisfy all of: ${joinDescriptions(verdicts)}`,
        };
      };
    }
    case 'or': {
      const branches = expression.filters.map(compile);

      return (transaction) => {
        const verdicts = branches.map((branch) => branch(transaction));
        const description = `Response should satisfy at least one of: ${joinDescriptions(verdicts)}`;

        if (verdicts.some((verdict) => verdict.holds)) {
          return { holds: true, description };
        }

        const reasons = verdicts
          .map((verdict) => (verdict.holds ? '' : `\n  - ${verdict.message}`))
          .join('');

        return failed(description, `${description}${reasons}`, 'or');
      };
    }
    case 'xor': {
      const branches = expression.filters.map(compile);

      return (transaction) => {
        const verdicts = branches.map((branch) => branch(transaction));
        const description = `Response should satisfy exactly one of: ${joinDescriptions(verdicts)}`;
        const held = verdicts.filter((verdict) => verdict.holds).length;

        if (held === 1) {
          return { holds: true, description };
        }

        return failed(
          description,
          `${description} — ${held === 0 ? 'neither' : 'both'} held`,
          'xor',
        );
      };
    }
    case 'not': {
      const inner = compile(expression.filter);

      return (transaction) => {
        const verdict = inner(transaction);
        const description = `Response should not: ${verdict.description}`;

        return verdict.holds
          ? failed(description, description, 'not')
          : { holds: true, description };
      };
    }
  }
}

function joinDescriptions(verdicts: Verdict[]): string {
  return verdicts.map((verdict) => verdict.description).join('; ');
}
