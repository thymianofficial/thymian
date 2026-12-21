import { toError } from '../../rules/rule-violation.js';
import type {
  CustomHttpTestCaseStep,
  GroupedHttpTestCaseStep,
  HttpTestCase,
  HttpTestCaseStep,
  SingleHttpTestCaseStep,
} from './http-test-case.js';
import type { HttpTestContext } from './http-test-context.js';
import type { PipelineItem } from './http-test-pipeline.js';

export function isSingleHttpTestCaseStep(
  step?: HttpTestCaseStep,
): step is SingleHttpTestCaseStep {
  return step?.type === 'single';
}

export function isGroupedHttpTestCaseStep(
  step?: HttpTestCaseStep,
): step is GroupedHttpTestCaseStep {
  return step?.type === 'grouped';
}

export function isCustomHttpTestCaseStep(
  step?: HttpTestCaseStep,
): step is CustomHttpTestCaseStep {
  return step?.type === 'custom';
}

export function isSkippedTestCase<Steps extends HttpTestCaseStep[]>(
  testCase: HttpTestCase<Steps>,
): testCase is HttpTestCase<Steps> & { status: 'skipped' } {
  return testCase.status === 'skipped';
}

export function isFailedTestCase<Steps extends HttpTestCaseStep[]>(
  testCase: HttpTestCase<Steps>,
): testCase is HttpTestCase<Steps> & { status: 'failed' } {
  return testCase.status === 'failed';
}

/**
 * Ends a test case because the rule or the framework broke while running it,
 * not because the API under test did anything wrong: the case records an
 * `execution-error` and is reported `errored` (ADR-0034). The rule's other
 * cases still run.
 */
export function errorTestCase<Steps extends HttpTestCaseStep[]>(
  ctx: HttpTestContext,
  testCase: HttpTestCase<Steps>,
  thrown: unknown,
): PipelineItem<HttpTestCase<Steps>> {
  const error = toError(thrown);

  testCase.results.push({
    type: 'execution-error',
    error: error.name,
    message: error.message,
    cause: error,
    timestamp: Date.now(),
  });

  return ctx.fail(testCase, error.message);
}

/** Whether the rule or the framework broke while running a test case. */
export function isErroredTestCase(testCase: HttpTestCase): boolean {
  return (
    testCase.status === 'failed' &&
    testCase.results.some((result) => result.type === 'execution-error')
  );
}
