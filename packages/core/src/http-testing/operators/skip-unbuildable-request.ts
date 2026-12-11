import {
  errorSuggestions,
  isUnbuildableRequestError,
  type ThymianHttpTransaction,
} from '../../index.js';
import type {
  HttpTestCase,
  HttpTestCaseStep,
  HttpTestContext,
  HttpTestContextLocals,
  PipelineItem,
} from '../http-test/index.js';

/**
 * A request that cannot be built as described — a body the sampler cannot
 * generate, a path parameter nothing resolves — is a Transaction that cannot
 * be executed *as described*: a skipped case with an `invalid-transaction`
 * result, never the end of the run (ADR-0024). Any other error is rethrown, so
 * a genuine defect still rejects the pipeline.
 */
export function skipUnbuildableRequest<
  Steps extends HttpTestCaseStep[],
  Locals extends HttpTestContextLocals,
>(
  error: unknown,
  ctx: HttpTestContext<Locals>,
  testCase: HttpTestCase<Steps>,
  transaction?: ThymianHttpTransaction,
): PipelineItem<HttpTestCase<Steps>, Locals> {
  if (!isUnbuildableRequestError(error)) {
    throw error;
  }

  const message = error instanceof Error ? error.message : String(error);
  const details = errorSuggestions(error);

  testCase.results.push({
    type: 'invalid-transaction',
    message,
    transaction,
    timestamp: Date.now(),
    ...(details.length > 0 ? { details: details.join(' ') } : {}),
  });

  return ctx.skip(testCase, message);
}
