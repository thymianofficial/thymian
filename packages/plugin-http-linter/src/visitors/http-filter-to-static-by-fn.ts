import {
  type HttpFilterExpression,
  type HttpFilterVisitor,
  type LogicalExpression,
  ThymianBaseError,
  ThymianFormat,
  type ThymianHttpTransaction,
  visitHttpFilter,
} from '@thymian/core';

export type GroupByFn = (
  transaction: ThymianHttpTransaction,
  format: ThymianFormat,
) => string;

const visitor: HttpFilterVisitor<GroupByFn> = {
  visitOrigin() {
    return (transaction) => {
      const req = transaction.thymianReq;
      return `${req.protocol}://${req.host}:${req.port}`;
    };
  },
  visitUrl() {
    return (transaction) => {
      const req = transaction.thymianReq;
      return `${req.protocol}://${req.host}:${req.port}${
        req.path.startsWith('/') ? req.path : '/' + req.path
      }`;
    };
  },
  visitPort() {
    return (transaction) => String(transaction.thymianReq.port);
  },
  visitRequestMediaType() {
    return (transaction) => transaction.thymianReq.mediaType;
  },
  visitResponseMediaType() {
    return (transaction) => transaction.thymianRes.mediaType;
  },
  visitQueryParam() {
    throw new ThymianBaseError(
      `Unsupported group by expression "queryParam" for grouping common HTTP transactions.`,
      {
        name: 'UnsupportedGroupByExpression',
        ref: 'https://thymian.dev/references/errors/unsupported-group-by-expression/',
        suggestions: ['Use another expression type.'],
      },
    );
  },
  visitIsAuthorized() {
    return (transaction, format) =>
      String(format.requestIsSecured(transaction.thymianReqId));
  },
  visitMethod() {
    return (transaction) => transaction.thymianReq.method.toUpperCase();
  },
  visitRequestHeader() {
    throw new ThymianBaseError(
      `Unsupported group by expression "requestHeader" for grouping common HTTP transactions.`,
      {
        name: 'UnsupportedGroupByExpression',
        ref: 'https://thymian.dev/references/errors/unsupported-group-by-expression/',
        suggestions: ['Use another expression type.'],
      },
    );
  },
  visitPath() {
    return (transaction) => transaction.thymianReq.path;
  },
  visitStatusCode() {
    return (transaction) => String(transaction.thymianRes.statusCode);
  },
  visitResponseHeader() {
    throw new ThymianBaseError(
      `Unsupported group by expression "responseHeader" for grouping common HTTP transactions.`,
      {
        name: 'UnsupportedGroupByExpression',
        ref: 'https://thymian.dev/references/errors/unsupported-group-by-expression/',
        suggestions: ['Use another expression type.'],
      },
    );
  },
  visitHasResponse() {
    throw new ThymianBaseError(
      `Unsupported group by expression "hasResponse" for grouping common HTTP transactions.`,
      {
        name: 'UnsupportedGroupByExpression',
        ref: 'https://thymian.dev/references/errors/unsupported-group-by-expression/',
        suggestions: ['Use another expression type.'],
      },
    );
  },
  visitHasBody() {
    throw new ThymianBaseError(
      `Unsupported group by expression "hasBody" for grouping common HTTP transactions.`,
      {
        name: 'UnsupportedGroupByExpression',
        ref: 'https://thymian.dev/references/errors/unsupported-group-by-expression/',
        suggestions: ['Use another expression type.'],
      },
    );
  },
  visitHasResponseBody() {
    throw new ThymianBaseError(
      `Unsupported group by expression "hasResponseBody" for grouping common HTTP transactions.`,
      {
        name: 'UnsupportedGroupByExpression',
        ref: 'https://thymian.dev/references/errors/unsupported-group-by-expression/',
        suggestions: ['Use another expression type.'],
      },
    );
  },
  visitStatusCodeRange() {
    throw new ThymianBaseError(
      `Unsupported group by expression "statusCodeRange" for grouping common HTTP transactions.`,
      {
        name: 'UnsupportedGroupByExpression',
        ref: 'https://thymian.dev/references/errors/unsupported-group-by-expression/',
        suggestions: ['Use another expression type.'],
      },
    );
  },
  visitProtocol() {
    return (transaction) => transaction.thymianReq.protocol;
  },
  visitResponseTrailer() {
    throw new ThymianBaseError(
      `Unsupported group by expression "responseTrailer" for grouping common HTTP transactions.`,
      {
        name: 'UnsupportedGroupByExpression',
        ref: 'https://thymian.dev/references/errors/unsupported-group-by-expression/',
        suggestions: ['Use another expression type.'],
      },
    );
  },
  visitExplicitlyDocumented() {
    throw new ThymianBaseError(
      `Unsupported group by expression "explicitlyDocumented" for grouping common HTTP transactions.`,
      {
        name: 'UnsupportedGroupByExpression',
        ref: 'https://thymian.dev/references/errors/unsupported-group-by-expression/',
        suggestions: ['Use another expression type.'],
      },
    );
  },
  visitAnd(expr: Extract<LogicalExpression, { type: 'and' }>): GroupByFn {
    // Compiled here, not per transaction, so an unsupported nested expression
    // throws even when no transaction is applicable.
    const fns = expr.filters.map(httpFilterToGroupByFn);
    return (transaction, format) =>
      fns.map((fn) => fn(transaction, format)).join(' ');
  },
};

export function httpFilterToGroupByFn(
  expression: HttpFilterExpression,
): GroupByFn {
  return visitHttpFilter(expression, visitor);
}
