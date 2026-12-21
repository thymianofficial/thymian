import { mergeMap, type Observable, of, type OperatorFunction } from 'rxjs';

import {
  type HttpTransaction,
  ThymianFormat,
  type ThymianHttpRequest,
  type ThymianHttpResponse,
} from '../../index.js';
import { ThymianBaseError } from '../../thymian.error.js';
import {
  errorTestCase,
  type HttpTestCase,
  type HttpTestCaseStep,
  isFailedTestCase,
  isSkippedTestCase,
  type PipelineItem,
  type SingleHttpTestCaseStep,
} from '../http-test/index.js';

export function singleStepForTransaction<
  Steps extends HttpTestCaseStep[],
  CurrentStep extends HttpTestCaseStep,
>(
  findTransaction: (previous: CurrentStep, format: ThymianFormat) => string,
  fn: (
    step: Observable<
      PipelineItem<
        HttpTestCase<[...Steps, CurrentStep, SingleHttpTestCaseStep]>
      >
    >,
  ) => Observable<
    PipelineItem<HttpTestCase<[...Steps, CurrentStep, SingleHttpTestCaseStep]>>
  >,
): OperatorFunction<
  PipelineItem<HttpTestCase<[...Steps, CurrentStep]>>,
  PipelineItem<HttpTestCase<[...Steps, CurrentStep, SingleHttpTestCaseStep]>>
> {
  return mergeMap(({ ctx, current }) => {
    if (isSkippedTestCase(current) || isFailedTestCase(current)) {
      return of({
        current: current as unknown as HttpTestCase<
          [...Steps, CurrentStep, SingleHttpTestCaseStep]
        >,
        ctx,
      });
    }

    type Next = PipelineItem<
      HttpTestCase<[...Steps, CurrentStep, SingleHttpTestCaseStep]>
    >;

    // A step or transaction the rule names that cannot be resolved is a defect
    // in the rule: it ends this case as errored (ADR-0034).
    let source: SingleHttpTestCaseStep['source'];
    try {
      source = resolveTransaction(
        current.steps.at(-1) as CurrentStep | undefined,
        findTransaction,
        ctx.format,
      );
    } catch (e) {
      return of(errorTestCase(ctx, current, e) as unknown as Next);
    }

    const newStep: SingleHttpTestCaseStep = {
      type: 'single',
      source,
      transactions: [],
    };

    current.steps.push(newStep);

    return fn(
      of({
        ctx,
        current: current as unknown as HttpTestCase<
          [...Steps, CurrentStep, SingleHttpTestCaseStep]
        >,
      }),
    );
  });
}

function unresolvable(message: string): ThymianBaseError {
  return new ThymianBaseError(message, {
    name: 'UnresolvableTransactionError',
  });
}

function resolveTransaction<CurrentStep extends HttpTestCaseStep>(
  prevStep: CurrentStep | undefined,
  findTransaction: (previous: CurrentStep, format: ThymianFormat) => string,
  format: ThymianFormat,
): SingleHttpTestCaseStep['source'] {
  if (typeof prevStep === 'undefined') {
    throw unresolvable('Previous step must be defined.');
  }

  const transactionId = findTransaction(prevStep, format);

  if (!format.graph.hasEdge(transactionId)) {
    throw unresolvable(`Invalid HTTP transaction ID "${transactionId}".`);
  }

  const transaction = format.getEdge<HttpTransaction>(transactionId);
  const [thymianReqId, thymianResId] = format.graph.extremities(transactionId);
  const thymianReq = format.getNode<ThymianHttpRequest>(thymianReqId);
  const thymianRes = format.getNode<ThymianHttpResponse>(thymianResId);

  if (!thymianReq || !thymianRes || !transaction) {
    throw unresolvable(`Invalid HTTP transaction ID "${transactionId}".`);
  }

  return {
    thymianReq,
    thymianReqId,
    thymianRes,
    thymianResId,
    transactionId,
    transaction,
  };
}
