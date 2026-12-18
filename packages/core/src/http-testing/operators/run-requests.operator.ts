import { mergeMap, type MonoTypeOperatorFunction } from 'rxjs';

import { thymianHttpTransactionToString } from '../../index.js';
import {
  type HttpTestCase,
  type HttpTestCaseResult,
  type HttpTestCaseStep,
  type HttpTestCaseStepTransaction,
  type HttpTestContextLocals,
  type HttpTestHooks,
  isFailedTestCase,
  isSkippedTestCase,
  type PipelineItem,
} from '../http-test/index.js';
import { serializeRequest } from '../serialize-request.js';
import {
  validateBodyForResponse,
  validateHeaders,
  validateStatusCode,
} from '../validate/index.js';
import { skipUnbuildableRequest } from './skip-unbuildable-request.js';

export type RunRequestsOptions = {
  checkResponse: boolean;
  checkStatusCode: boolean;
  checkHeaders: boolean;
  checkBody: boolean;
  expectStatusCode?: number;
  authorize: boolean;
  /** Override the origin of all request templates. When set, every request is sent to this origin instead of the one defined in the specification. */
  origin?: string;
};

export function runRequests<
  Steps extends HttpTestCaseStep[],
  Locals extends HttpTestContextLocals,
>(
  opts: Partial<RunRequestsOptions> = {},
): MonoTypeOperatorFunction<PipelineItem<HttpTestCase<Steps>, Locals>> {
  return mergeMap(async ({ current, ctx }) => {
    if (isSkippedTestCase(current) || isFailedTestCase(current)) {
      return { current, ctx };
    }

    const options: RunRequestsOptions = {
      checkResponse: false,
      checkStatusCode: true,
      checkBody: false,
      checkHeaders: false,
      authorize: true,
      ...opts,
    };

    const stepIdx = current.steps.length - 1;
    const step = current.steps.at(stepIdx);

    if (step) {
      if (step.transactions.length === 0) {
        ctx.logger.warn(
          `Test case ${current.name} does not contain any transactions to run requests for.`,
        );
      }

      // A body Thymian cannot validate skips the case, but only once the whole
      // step has run: a later transaction may still fail it, and a failure
      // outranks a skip. The reason is the first skip's message.
      let skipReason: string | undefined;

      for (const [transactionIdx, transaction] of step.transactions.entries()) {
        if (options.origin) {
          transaction.requestTemplate = {
            ...transaction.requestTemplate,
            origin: options.origin,
          };
        }

        const transactionName = transaction.source
          ? thymianHttpTransactionToString(
              transaction.source.thymianReq,
              transaction.source.thymianRes,
            )
          : transaction.requestTemplate.method.toUpperCase() +
            ' ' +
            new URL(
              transaction.requestTemplate.path,
              transaction.requestTemplate.origin,
            ).toString();

        ctx.logger.debug(
          `Running "beforeRequest" hook for transaction ${transactionName} in test case ${current.name}.`,
        );

        // Any of the three hooks below (beforeRequest, authorize,
        // afterResponse) may send a Seed that cannot be built as described.
        // The sampler keeps the error's name when it attributes it to the
        // hook, so the Transaction whose hook sent it is skipped, as an
        // unserializable request is (ADR-0024). For afterResponse that is
        // after the Transaction's own request has already been sent.
        let beforeRequest: HttpTestHooks['beforeRequest']['return'];

        try {
          beforeRequest = await ctx.runHook('beforeRequest', {
            value: transaction.requestTemplate,
            ctx: transaction.source,
          });
        } catch (e) {
          return skipUnbuildableRequest(e, ctx, current, transaction.source);
        }

        current.results.push(...(beforeRequest.testResults ?? []));

        if (beforeRequest.skip) {
          ctx.logger.debug(
            `Skipping test case "${current.name}" after "beforeEach" hook.`,
          );

          return ctx.skip(current, beforeRequest.skip);
        }

        if (beforeRequest.fail) {
          ctx.logger.debug(
            `Test case ${current.name} failed after "beforeEach" hook.`,
          );

          current.results.push(
            hookFailure(
              beforeRequest.fail,
              transaction,
              stepIdx,
              transactionIdx,
            ),
          );

          return ctx.fail(current, beforeRequest.fail);
        }

        transaction.requestTemplate =
          beforeRequest.result ?? transaction.requestTemplate;

        if (options.authorize && transaction.requestTemplate.authorize) {
          ctx.logger.debug(
            `Running "authorize" hook for transaction ${transactionName} in test case ${current.name}.`,
          );

          let authorize: HttpTestHooks['authorize']['return'];

          try {
            authorize = await ctx.runHook('authorize', {
              value: transaction.requestTemplate,
              ctx: transaction.source,
            });
          } catch (e) {
            return skipUnbuildableRequest(e, ctx, current, transaction.source);
          }

          current.results.push(...(authorize.testResults ?? []));

          if (authorize.skip) {
            ctx.logger.debug(
              `Skipping test case "${current.name}" after "authorize" hook.`,
            );

            return ctx.skip(current, authorize.skip);
          }

          if (authorize.fail) {
            ctx.logger.debug(
              `Test case ${current.name} failed after "authorize" hook.`,
            );

            current.results.push(
              hookFailure(authorize.fail, transaction, stepIdx, transactionIdx),
            );

            return ctx.fail(current, authorize.fail);
          }

          transaction.requestTemplate =
            authorize.result ?? transaction.requestTemplate;
        }

        // A request that cannot be built from the description and the hooks is
        // a Transaction that cannot be executed *as described* — the pipeline's
        // own word for which is `skipped`. It used to reject the observable
        // instead, which aborted the whole run over one unresolvable path
        // parameter and threw away every result the case had already recorded,
        // attribution included.
        try {
          transaction.request = serializeRequest(transaction);
        } catch (e) {
          return skipUnbuildableRequest(e, ctx, current, transaction.source);
        }

        transaction.response = await ctx.runRequest(transaction.request);

        let afterResponse: HttpTestHooks['afterResponse']['return'];

        try {
          afterResponse = await ctx.runHook('afterResponse', {
            value: transaction.response,
            ctx: {
              request: transaction.request,
              requestTemplate: transaction.requestTemplate,
              thymianTransaction: transaction.source,
            },
          });
        } catch (e) {
          return skipUnbuildableRequest(e, ctx, current, transaction.source);
        }

        current.results.push(...(afterResponse.testResults ?? []));

        if (afterResponse.skip) {
          ctx.logger.debug(
            `Skipping test case "${current.name}" after "afterEach" hook.`,
          );

          return ctx.skip(current, afterResponse.skip);
        }

        if (afterResponse.fail) {
          ctx.logger.debug(
            `Test case ${current.name} failed after "afterEach" hook.`,
          );

          current.results.push(
            hookFailure(
              afterResponse.fail,
              transaction,
              stepIdx,
              transactionIdx,
            ),
          );

          return ctx.fail(current, afterResponse.fail);
        }

        transaction.response = afterResponse.result ?? transaction.response;

        if (typeof options.expectStatusCode !== 'undefined') {
          if (transaction.response.statusCode !== options.expectStatusCode) {
            const message = `Expected status code ${options.expectStatusCode}, but received ${transaction.response.statusCode}.`;

            current.results.push({
              type: 'invalid-transaction',
              message,
              transaction: transaction.source,
              timestamp: Date.now(),
              details:
                'In most cases, this is because the http-testing module has failed to generate syntactic and/or semantic correct test data. You can either specify samples directly in your API description or provide valid samples via hooks.',
            });

            return ctx.skip(current, message);
          }
        } else if (transaction.source) {
          const results: HttpTestCaseResult[] = [];

          if (options.checkStatusCode || options.checkResponse) {
            const result = validateStatusCode(
              transaction.source.thymianRes.statusCode,
              transaction.response.statusCode,
              ctx.format
                .getHttpResponsesOf(transaction.source.thymianReqId)
                .map(([, { statusCode }]) => statusCode),
            );

            if (result.type === 'assertion-failure') {
              current.results.push({
                type: 'invalid-transaction',
                message: result.message,
                transaction: transaction.source,
                timestamp: result.timestamp,
                details:
                  'In most cases, this is because the http-testing module has failed to generate syntactic and/or semantic correct test data. You can either specify samples directly in your API description or provide valid samples via hooks.',
              });

              return ctx.skip(current, result.message);
            }

            results.push(result);
          }

          if (
            options.checkBody ||
            (options.checkResponse &&
              typeof transaction.response.body !== 'undefined')
          ) {
            results.push(
              ...validateBodyForResponse(
                transaction.response.body,
                transaction.source.thymianRes,
              ),
            );
          }

          if (options.checkHeaders || options.checkResponse) {
            results.push(
              ...validateHeaders(
                transaction.response.headers,
                transaction.source.thymianRes,
              ),
            );
          }

          for (const r of results) {
            if (r.type === 'assertion-failure') {
              r.transaction = transaction.source;
            }

            if (r.type === 'assertion-failure' || r.type === 'skip') {
              // Tag the result with its position so the report can trace it
              // back to the exact step and HTTP transaction (mirrors
              // expectForTransactions). Without a location, buildTestStep
              // can't associate the detail with a step and drops it.
              r.location = { stepIdx, transactionIdx };
            }
          }

          const valid = !results.some((r) => r.type === 'assertion-failure');

          if (!valid) {
            current.results.push(...results);

            return ctx.fail(current);
          }

          const skips = results.filter((r) => r.type === 'skip');

          current.results.push(...skips);
          skipReason ??= skips[0]?.message;
        }
      }

      if (skipReason !== undefined) {
        return ctx.skip(current, skipReason);
      }
    } else {
      ctx.logger.warn(
        `Test case ${current.name} does not contain any steps to run requests for.`,
      );
    }

    return { current, ctx };
  });
}

/**
 * A hook's `fail` is a verdict on the transaction it ran for: the user declared
 * the request or the response wrong. Recording it as an assertion failure is
 * what makes the test case a violation rather than a case a defect ended,
 * since "failed iff an assertion failed" is the only rule the report applies
 * (ADR-0031).
 */
function hookFailure(
  message: string,
  transaction: HttpTestCaseStepTransaction,
  stepIdx: number,
  transactionIdx: number,
): HttpTestCaseResult {
  return {
    type: 'assertion-failure',
    message,
    transaction: transaction.source,
    timestamp: Date.now(),
    location: { stepIdx, transactionIdx },
  };
}
