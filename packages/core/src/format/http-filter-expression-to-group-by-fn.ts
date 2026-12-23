import type {
  HttpFilterExpression,
  LogicalExpression,
} from '../http-filter.js';
import {
  type HttpFilterVisitor,
  visitHttpFilter,
} from '../http-filter-visitor.js';
import { ThymianBaseError } from '../thymian.error.js';
import type { ThymianFormat, ThymianHttpTransaction } from './index.js';

export type GroupByFn = (
  transaction: ThymianHttpTransaction,
  format: ThymianFormat,
) => string;

function unsupported(type: string): never {
  throw new ThymianBaseError(
    `Unsupported group by expression "${type}" for grouping common HTTP transactions.`,
    {
      name: 'UnsupportedGroupByExpression',
      ref: 'https://thymian.dev/references/errors/unsupported-group-by-expression/',
      suggestions: ['Use another expression type.'],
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
  visitQueryParam: () => unsupported('queryParam'),
  visitIsAuthorized() {
    return (transaction, format) =>
      String(format.requestIsSecured(transaction.thymianReqId));
  },
  visitMethod() {
    return (transaction) => transaction.thymianReq.method.toUpperCase();
  },
  visitRequestHeader: () => unsupported('requestHeader'),
  visitPath() {
    return (transaction) => transaction.thymianReq.path;
  },
  visitStatusCode() {
    return (transaction) => String(transaction.thymianRes.statusCode);
  },
  visitResponseHeader: () => unsupported('responseHeader'),
  visitHasResponse: () => unsupported('hasResponse'),
  visitHasBody: () => unsupported('hasBody'),
  visitHasResponseBody: () => unsupported('hasResponseBody'),
  visitStatusCodeRange: () => unsupported('statusCodeRange'),
  visitProtocol() {
    return (transaction) => transaction.thymianReq.protocol;
  },
  visitResponseTrailer: () => unsupported('responseTrailer'),
  visitExplicitlyDocumented: () => unsupported('explicitlyDocumented'),
  visitAnd(expr: Extract<LogicalExpression, { type: 'and' }>): GroupByFn {
    // Compiled here, not per transaction, so an unsupported nested expression
    // throws even when no transaction is applicable.
    const fns = expr.filters.map(httpFilterExpressionToGroupByFn);
    return (transaction, format) =>
      fns.map((fn) => fn(transaction, format)).join(' ');
  },
};

export function httpFilterExpressionToGroupByFn(
  expression: HttpFilterExpression,
): GroupByFn {
  return visitHttpFilter(expression, visitor);
}
