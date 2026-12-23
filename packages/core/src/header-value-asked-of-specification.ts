import type {
  RequestFilterExpression,
  ResponseFilterExpression,
} from './http-filter.js';
import { ThymianBaseError } from './thymian.error.js';

type HeaderFilterExpression =
  | Extract<RequestFilterExpression, { type: 'requestHeader' }>
  | Extract<ResponseFilterExpression, { type: 'responseHeader' }>;

/**
 * Throws when a header filter that compares a value is asked of an API
 * specification. A specification declares a header, but which value it
 * carries is a fact only live traffic has. Matching on the name alone, as
 * these filters once did, would select every transaction that declares the
 * header, and under `not(...)` none of them, without any error. A header
 * filter without a value passes through untouched.
 *
 * The rule and the validation context are named by the rule runner, which
 * wraps this error when it ends the run.
 */
export function assertNoHeaderValueAskedOfSpecification(
  expression: HeaderFilterExpression,
): void {
  if (typeof expression.value === 'undefined') {
    return;
  }

  const rendered = `${expression.type}(${JSON.stringify(
    expression.header,
  )}, ${JSON.stringify(expression.value)})`;

  throw new ThymianBaseError(
    `${rendered} compares a header value, which only live traffic carries: an API specification declares a header but cannot say which value it has. Match on the header name alone, or compare the value in violatedWhen of a rule for analyze or test, where it is judged against traffic.`,
    { name: 'HeaderValueAskedOfSpecificationError' },
  );
}
