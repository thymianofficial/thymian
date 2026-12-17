import {
  encodeMediaType,
  formatRequestSelector,
  getContentType,
  type HttpRequest,
  type HttpResponse,
  isNodeType,
  normalizeMediaType,
  type RuleFnResult,
  type RuleViolationLocation,
  type ThymianFormat,
  type ThymianHttpRequest,
} from '@thymian/core';

/** A location inside the format, as opposed to a recorded pair's label. */
export type GraphLocation = Exclude<RuleViolationLocation, string>;

/**
 * The request node a location names. An edge is a matched Transaction, so its
 * request; a node is the matched operation of an **Undocumented Response**, or
 * the first request node of an **Undocumented Request**'s method and path
 * (ADR-0027), so the request node itself.
 */
export function requestAt(
  format: ThymianFormat,
  location: GraphLocation,
): ThymianHttpRequest | undefined {
  if (location.elementType === 'edge') {
    return format.getThymianHttpTransactionById(location.elementId)?.thymianReq;
  }

  const node = format.graph.hasNode(location.elementId)
    ? format.getNode(location.elementId)
    : undefined;

  return node && isNodeType(node, 'http-request') ? node : undefined;
}

export function missingElementMessage(location: GraphLocation): string {
  const element = location.elementType === 'edge' ? 'transaction' : 'request';

  return `Can't find ${element} with given ID ${location.elementId} in Thymian format.`;
}

/** A rule's result that skips the recorded pair at `location`. */
export function ruleSkip(
  location: RuleViolationLocation,
  title: string,
  message: string,
): RuleFnResult[] {
  return [{ location, findings: [{ title, kind: 'rule-skip', message }] }];
}

/**
 * A rule's result on a recorded pair whose operation the API description does
 * not know: a skip at the pair's label.
 */
export function unknownOperationSkip(
  location: string,
  title: string,
): RuleFnResult[] {
  return ruleSkip(
    location,
    title,
    'No matching endpoint found in corresponding API description document.',
  );
}

/** What a specification documents, listed, or `none`. */
export function documentedOrNone(values: (string | number)[]): string {
  return values.length > 0 ? values.join(', ') : 'none';
}

/** A request node's method and path, without its media type: `POST /v2/clock`. */
export function methodAndPath(operation: ThymianHttpRequest): string {
  return formatRequestSelector({ ...operation, mediaType: '' });
}

/**
 * How a recorded request's `Content-Type` is shown: its Media Type, or the
 * trimmed value as sent when that is no `type/subtype`; `(none)` without one.
 * The analyzer's Undocumented Request label shows it the same way.
 */
export function requestMediaType(request: HttpRequest): string {
  const contentType = getContentType(request.headers);

  return normalizeMediaType(contentType) || contentType.trim() || '(none)';
}

/** The skip message of a body or response rule on an Undocumented Request. */
export function undocumentedRequestMessage(
  request: HttpRequest,
  operation: ThymianHttpRequest,
): string {
  return `Skipped: the request media type ${requestMediaType(request)} is not documented for ${methodAndPath(operation)}.`;
}

/** The skip message of a response-scoped rule on an Undocumented Response. */
export function undocumentedResponseMessage(response: HttpResponse): string {
  const mediaType = getContentType(response.headers);
  const media = mediaType ? `(${encodeMediaType(mediaType)})` : '(none)';

  return `Skipped: the response ${response.statusCode} ${media} is not documented in the API specification.`;
}

/**
 * A response-scoped rule's result on a node location: a skip naming the
 * Undocumented Request or the Undocumented Response it is. The response of an
 * Undocumented Request is never resolved. The report already groups it under
 * its operation.
 */
export function undocumentedNodeSkip(
  format: ThymianFormat,
  location: GraphLocation,
  request: HttpRequest,
  response: HttpResponse,
  title: string,
): RuleFnResult[] {
  const operation = requestAt(format, location);
  let message: string;

  if (!operation) {
    message = missingElementMessage(location);
  } else if (
    format.resolveTransaction(request, response).kind === 'undocumented-request'
  ) {
    message = undocumentedRequestMessage(request, operation);
  } else {
    message = undocumentedResponseMessage(response);
  }

  return ruleSkip(location, title, message);
}
