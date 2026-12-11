import { mergeMap, type OperatorFunction } from 'rxjs';

import {
  type HttpRequestTemplate,
  type PartialExceptFor,
} from '../../index.js';
import {
  type GenerateRequestsOptions,
  type HttpTestCase,
  type HttpTestCaseStep,
  type HttpTestCaseStepTransaction,
  type HttpTestContextLocals,
  type PipelineItem,
  type SingleHttpTestCaseStep,
} from '../http-test/index.js';
import {
  isCustomHttpTestCaseStep,
  isFailedTestCase,
  isGroupedHttpTestCaseStep,
  isSingleHttpTestCaseStep,
  isSkippedTestCase,
} from '../http-test/index.js';
import { skipUnbuildableRequest } from './skip-unbuildable-request.js';

type InferStep<Step extends HttpTestCaseStep> =
  Step extends SingleHttpTestCaseStep<infer Transactions>
    ? SingleHttpTestCaseStep<
        [
          ...Transactions,
          PartialExceptFor<
            HttpTestCaseStepTransaction,
            'requestTemplate' | 'source'
          >,
        ]
      >
    : Step;

export function generateRequests<
  PreviousSteps extends HttpTestCaseStep[],
  CurrentStep extends HttpTestCaseStep,
  Locals extends HttpTestContextLocals,
>(
  options?: GenerateRequestsOptions,
): OperatorFunction<
  PipelineItem<HttpTestCase<[...PreviousSteps, CurrentStep]>, Locals>,
  PipelineItem<HttpTestCase<[...PreviousSteps, InferStep<CurrentStep>]>, Locals>
> {
  return mergeMap(async ({ current, ctx }) => {
    if (isSkippedTestCase(current) || isFailedTestCase(current)) {
      return {
        current: current as HttpTestCase<
          [...PreviousSteps, InferStep<CurrentStep>]
        >,
        ctx,
      };
    }

    const step = current.steps.at(-1);
    const result = {
      current: current as HttpTestCase<
        [...PreviousSteps, InferStep<CurrentStep>]
      >,
      ctx,
    };

    // A request the sampler cannot build as described — a body no strategy
    // can generate and no `defineSample` hook supplied — skips the case, the
    // same as an unserializable one in `runRequests` (ADR-0024).
    if (isSingleHttpTestCaseStep(step)) {
      let template: HttpRequestTemplate;

      try {
        template = await ctx.sampleRequest(step.source);
      } catch (e) {
        return skipUnbuildableRequest(e, ctx, result.current, step.source);
      }

      if (typeof template === 'undefined') {
        throw new Error(
          'Failed to generate request template for transactions: ' +
            JSON.stringify(step.source),
        );
      }

      step.transactions.push({
        requestTemplate: {
          ...template,
          authorize: options?.authenticate ?? template.authorize,
        },
        source: step.source,
      });
    } else if (isGroupedHttpTestCaseStep(step)) {
      for (const transaction of step.source.transactions) {
        let template: HttpRequestTemplate;

        try {
          template = await ctx.sampleRequest(transaction);
        } catch (e) {
          return skipUnbuildableRequest(e, ctx, result.current, transaction);
        }

        step.transactions.push({
          requestTemplate: template,
          source: transaction,
        } as HttpTestCaseStepTransaction);
      }
    } else if (isCustomHttpTestCaseStep(step)) {
      ctx.logger.warn(
        'generateRequests was called on custom http test step which is not supported.',
      );
    }

    return result;
  });
}
