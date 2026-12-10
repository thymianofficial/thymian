import { mergeMap, type OperatorFunction } from 'rxjs';

import {
  errorSuggestions,
  type HttpRequestTemplate,
  isUnbuildableRequestError,
  type PartialExceptFor,
  type ThymianHttpTransaction,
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
    // can generate and no `defineSample` hook supplied — is a Transaction that
    // cannot be executed as described: a skipped case, the same as an
    // unserializable one in `runRequests`, and never the end of the run
    // (ADR-0024). Anything else still rejects.
    const sample = async (
      transaction: ThymianHttpTransaction,
    ): Promise<HttpRequestTemplate | string> => {
      try {
        return await ctx.sampleRequest(transaction);
      } catch (e) {
        if (!isUnbuildableRequestError(e)) {
          throw e;
        }

        const message = e instanceof Error ? e.message : String(e);
        const details = errorSuggestions(e);

        current.results.push({
          type: 'invalid-transaction',
          message,
          transaction,
          timestamp: Date.now(),
          ...(details.length > 0 ? { details: details.join(' ') } : {}),
        });

        return message;
      }
    };

    if (isSingleHttpTestCaseStep(step)) {
      const template = await sample(step.source);

      if (typeof template === 'string') {
        return ctx.skip(result.current, template);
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
        const template = await sample(transaction);

        if (typeof template === 'string') {
          return ctx.skip(result.current, template);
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
