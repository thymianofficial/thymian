import {
  constant,
  type HttpRequest,
  type HttpResponse,
  httpRule,
  httpTestResultToRuleFindings,
  type RuleFnResult,
  type RuleViolationLocation,
  validateBodyForRequest,
} from '@thymian/core';

import {
  missingElementMessage,
  requestAt,
  undocumentedRequestMessage,
  unknownOperationSkip,
} from './graph-location.js';

const NAME = 'thymian/request-body-must-conform-to-schema';

// eslint-disable-next-line thymian-internal/require-rule-tags -- schema-conformance check against the API description, not a security or privacy concern
export default httpRule(NAME)
  .severity('error')
  .type('analytics')
  .description('Request body must conform to the API description schema.')
  .rule(async (ctx) => {
    return ctx.validateHttpTransactions({
      appliesTo: constant(true),
      violatedWhen: (
        request: HttpRequest,
        response: HttpResponse,
        location: RuleViolationLocation,
      ): RuleFnResult[] => {
        if (typeof location === 'string') {
          return unknownOperationSkip(location, NAME);
        }

        const thymianReq = requestAt(ctx.format, location);

        if (!thymianReq) {
          return [
            {
              location,
              findings: [
                {
                  title: NAME,
                  kind: 'rule-skip',
                  message: missingElementMessage(location),
                },
              ],
            },
          ];
        }

        // A body sent as a media type the description does not document never
        // claimed to follow the node's schema (an Undocumented Request).
        if (
          location.elementType === 'node' &&
          ctx.format.resolveTransaction(request, response).kind ===
            'undocumented-request'
        ) {
          return [
            {
              location,
              findings: [
                {
                  title: NAME,
                  kind: 'rule-skip',
                  message: undocumentedRequestMessage(request, thymianReq),
                },
              ],
            },
          ];
        }

        const results = validateBodyForRequest(request.body, thymianReq);
        const failures = results.filter((r) => r.type === 'assertion-failure');

        if (failures.length > 0) {
          // A schema-compilation failure is a defect of the API description
          // document, so it must not be blamed on the observed request body.
          const message = failures.some(
            (failure) =>
              failure.type === 'assertion-failure' &&
              failure.assertion === 'schema-compilation',
          )
            ? 'Request body could not be validated: the schema in the API description document failed to compile'
            : `Request body does not conform to the schema (${failures.length} issue${failures.length === 1 ? '' : 's'})`;

          return [
            {
              location,
              violation: { message },
              findings: httpTestResultToRuleFindings(results),
            },
          ];
        }

        return [{ location, findings: httpTestResultToRuleFindings(results) }];
      },
    });
  })
  .done();
