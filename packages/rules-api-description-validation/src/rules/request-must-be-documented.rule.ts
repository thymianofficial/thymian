import {
  constant,
  type HttpRequest,
  type HttpResponse,
  httpRule,
  type RuleFnResult,
  type RuleViolationLocation,
} from '@thymian/core';

import {
  methodAndPath,
  requestAt,
  requestMediaType,
  unknownOperationSkip,
} from './graph-location.js';

const NAME = 'thymian/request-must-be-documented';

// eslint-disable-next-line thymian-internal/require-rule-tags -- conformance check against the API description, not a security or privacy concern
export default httpRule(NAME)
  .severity('error')
  .type('analytics')
  .description(
    'Every recorded request must be documented in the API description: its method and path must declare an operation for the request media type it was sent with.',
  )
  .summary('Request must be documented in the API description.')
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

        if (location.elementType === 'edge') {
          return [{ location, findings: [] }];
        }

        // A node location is an Undocumented Response or an Undocumented
        // Request (ADR-0027); only the latter is this rule's concern.
        const resolution = ctx.format.resolveTransaction(request, response);

        if (resolution.kind !== 'undocumented-request') {
          return [{ location, findings: [] }];
        }

        const operation = requestAt(ctx.format, location);

        if (!operation) {
          throw new Error(
            `${NAME}: expected an Undocumented Request at an existing request ${location.elementId}.`,
          );
        }

        // Never empty: a request node without a media type matches any request.
        const message = `Request media type ${requestMediaType(request)} is not documented for ${methodAndPath(operation)}. Documented: ${resolution.documentedMediaTypes.join(', ')}.`;

        return [{ location, violation: { message }, findings: [] }];
      },
    });
  })
  .done();
