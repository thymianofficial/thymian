import { getHeader, httpRule, isHeaderCaptured } from '@thymian/core';

export const proxiesForwardRequestId = httpRule(
  'demo/proxies-forward-request-id',
)
  .severity('error')
  .type('analytics')
  .appliesTo('proxy')
  .summary('A proxy must forward the X-Request-Id it received')
  .rule((ctx) =>
    ctx.validateCapturedHttpTraces((trace, location) =>
      trace.flatMap((received, index) => {
        const forwarded = trace[index + 1];
        // The proxy answered `received` and sent `forwarded` on. A forwarded
        // request whose headers were not captured cannot be judged.
        if (
          forwarded === undefined ||
          received.response.meta.role !== 'proxy' ||
          !isHeaderCaptured(forwarded.request, 'x-request-id')
        ) {
          return [];
        }

        const dropped =
          getHeader(received.request.data.headers, 'x-request-id') !==
            undefined &&
          getHeader(forwarded.request.data.headers, 'x-request-id') ===
            undefined;

        return dropped ? [{ location, violation: {}, findings: [] }] : [];
      }),
    ),
  )
  .done();
