import {
  and,
  constant,
  equalsIgnoreCase,
  httpRule,
  method,
  not,
  requestHeader,
  type RuleFnResult,
  singleTestCase,
  successfulStatusCode,
} from '@thymian/core';

// eslint-disable-next-line thymian-internal/require-rule-tags -- no concern-tag member fits this rule's topic
export default httpRule(
  'rfc9110/origin-server-should-send-400-for-unsupported-partial-put',
)
  .severity('warn')
  .type('static', 'test')
  .url('https://www.rfc-editor.org/rfc/rfc9110.html#name-partial-put')
  .description(
    'An origin server SHOULD respond with a 400 (Bad Request) status code if it receives Content-Range on a PUT for a target resource that does not support partial PUT requests.',
  )
  .summary(
    'Origin server should respond with 400 to a Content-Range PUT on a resource that does not support partial PUT.',
  )
  .explanation(
    'A Content-Range on a PUT asks the server to overwrite only part of the resource at a given offset. If this resource does not support that partial-PUT behavior, reject the request with 400 (Bad Request) rather than accepting it. Otherwise the server might treat the partial content as a full replacement and silently destroy the rest of the resource, so refusing up front protects the client from data loss it never intended. Thymian treats a PUT as supporting partial PUT only when its API description documents a Content-Range request header.',
  )
  .appliesTo('origin server')
  // Static: a PUT operation that documents no Content-Range request header
  // does not support partial PUT, so it SHOULD also declare a 400 for the
  // Content-Range-on-PUT case. Any 400 counts, one a 4XX range implies too.
  // Anchored on the operation's first declared response so it is flagged at
  // most once.
  .overrideStaticRule((ctx) =>
    ctx.validateHttpTransactions({
      appliesTo: (req, res, responses) =>
        req.method.toUpperCase() === 'PUT' &&
        responses.length > 0 &&
        res === responses[0] &&
        !equalsIgnoreCase('content-range', ...Object.keys(req.headers)) &&
        !responses.some((response) => response.statusCode === 400),
      violatedWhen: () => ({
        violation: {
          message:
            'This PUT operation documents no Content-Range request header (no partial-PUT support) and no 400 response. An origin server SHOULD answer a Content-Range PUT it does not support with 400 (Bad Request); declare that response, or document Content-Range if this operation supports partial PUT.',
        },
        findings: [],
      }),
    }),
  )
  // Test: probe only PUT transactions with a declared 2xx status on operations
  // that document no Content-Range request header — i.e. requests the server
  // would otherwise carry out, on resources that do not advertise partial-PUT
  // support — by replaying with an added Content-Range request header. Any
  // non-2xx declared status (e.g. a 401 or 403 refused before Content-Range
  // matters) is not probed. Such a resource SHOULD answer 400. A 2xx (206
  // included) means it accepted the request; any other status means it
  // refused with the wrong status. Both are violations.
  .overrideTest(async (ctx) => {
    const results: RuleFnResult[] = [];

    await ctx.httpTest(
      singleTestCase()
        .forTransactionsWith(
          and(
            method('PUT'),
            successfulStatusCode(),
            not(requestHeader('content-range')),
          ),
        )
        .run()
        .replayStep((step) =>
          step
            .set(requestHeader('content-range'), constant('bytes 0-0/*'))
            .run({ checkStatusCode: false })
            .done(),
        )
        .transactions(([, ranged]) => {
          const status = ranged.response.statusCode;

          if (status === 400) {
            return;
          }

          const outcome =
            status >= 200 && status < 300
              ? `was accepted with ${status}, risking data loss`
              : `was refused with ${status} instead of 400`;

          results.push({
            location: {
              elementType: 'edge',
              elementId: ranged.source.transactionId,
            },
            violation: {
              message: `A PUT carrying Content-Range ${outcome}. An origin server that does not support partial PUT SHOULD respond 400 (Bad Request).`,
            },
            findings: [],
          });
        })
        .done(),
    );

    return results;
  })
  .done();
