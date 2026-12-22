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

// A specification describes the values a header or query parameter may take,
// but holds no value to group by.
function refuseValueTheSpecificationOnlyDescribes(
  type: 'queryParam' | 'requestHeader' | 'responseHeader',
): never {
  throw new ThymianBaseError(
    `Unsupported group by expression "${type}" for grouping common HTTP transactions.`,
    {
      name: 'UnsupportedGroupByExpression',
      ref: 'https://thymian.dev/references/errors/unsupported-group-by-expression/',
      suggestions: [
        "A specification describes a header's or query parameter's allowed values, not a value to group by. Group by url(), method(), path() or statusCode() instead.",
      ],
    },
  );
}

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
    return refuseValueTheSpecificationOnlyDescribes('queryParam');
  },
  visitIsAuthorized() {
    return (transaction, format) =>
      String(format.requestIsSecured(transaction.thymianReqId));
  },
  visitMethod() {
    return (transaction) => transaction.thymianReq.method.toUpperCase();
  },
  visitRequestHeader() {
    return refuseValueTheSpecificationOnlyDescribes('requestHeader');
  },
  visitPath() {
    return (transaction) => transaction.thymianReq.path;
  },
  visitStatusCode() {
    return (transaction) => String(transaction.thymianRes.statusCode);
  },
  visitResponseHeader() {
    return refuseValueTheSpecificationOnlyDescribes('responseHeader');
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
    // Built once, here, so a refused child throws when the rule runs and not
    // only once a transaction is keyed.
    const children = expr.filters.map(httpFilterToGroupByFn);
    return (transaction, format) =>
      children.map((child) => child(transaction, format)).join(' ');
  },
};

export function httpFilterToGroupByFn(
  expression: HttpFilterExpression,
): GroupByFn {
  return visitHttpFilter(expression, visitor);
}
