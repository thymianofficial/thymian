import { ThymianBaseError, type ThymianPlugin } from '@thymian/core';
import PQueue from 'p-queue';

import {
  dispatchHttpRequest,
  isRequestOriginMismatchError,
} from './dispatch.js';

export interface HttpRequestError extends Error {
  code: string;
}

export function isHttpRequestError(err: unknown): err is HttpRequestError {
  return err instanceof Error && 'code' in err;
}

export type SamplerPluginOptions = {
  concurrency?: number;
};

export const dispatcherPlugin: ThymianPlugin<SamplerPluginOptions> = {
  name: '@thymian/plugin-request-dispatcher',
  version: '0.x',
  options: {
    type: 'object',
    properties: {
      concurrency: { type: 'integer', nullable: true },
    },
  },
  actions: {
    listensOn: ['core.request.dispatch'],
  },
  events: {},
  plugin: async (emitter, logger, opts) => {
    const queue = new PQueue({ concurrency: opts?.concurrency ?? 10 });

    emitter.onAction('core.close', async (_, ctx) => {
      await queue.onIdle();

      ctx.reply();
    });

    emitter.onAction(
      'core.request.dispatch',
      async ({ request, options }, ctx) => {
        try {
          const result = await queue.add(() =>
            dispatchHttpRequest(request, options),
          );

          ctx.reply(result);
        } catch (e: unknown) {
          // `severity: 'warn'` is load-bearing, not a judgement about how bad
          // this is (ADR-0024). `Thymian.run` closes the whole run on any
          // `error`-severity event, which is exactly what the Outcome model
          // exists to prevent: a refused connection or a dispatch failure is
          // scoped to the one request that made it, so `warn` is what lets
          // this action still throw — telling the caller this Transaction
          // failed — without ending the command for every Transaction after
          // it.

          // Passed on as it is, already at `warn`: wrapped in
          // RequestDispatchError below, the caller would be shown that error's
          // message, which names neither the path nor the origin it resolved
          // to.
          if (isRequestOriginMismatchError(e)) {
            return ctx.error(e);
          }

          if (isHttpRequestError(e) && e.code === 'ECONNREFUSED') {
            return ctx.error(
              new ThymianBaseError(`Server ${request.origin} is unavailable.`, {
                name: 'ServerUnavailableError',
                ref: 'https://thymian.dev/references/errors/server-unavailable-error/',
                severity: 'warn',
              }),
            );
          }
          ctx.error(
            new ThymianBaseError(
              `Error while dispatching request: ${request.method.toUpperCase()} ${
                request.origin
              }.`,
              {
                name: 'RequestDispatchError',
                ref: 'https://thymian.dev/references/errors/request-dispatch-error/',
                cause: e,
                severity: 'warn',
              },
            ),
          );
        }
      },
    );
  },
};

export * from './types.js';
export default dispatcherPlugin;
