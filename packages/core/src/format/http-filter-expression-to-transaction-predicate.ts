import type { HttpFilterExpression } from '../http-filter.js';
import {
  createFilterVisitor,
  visitHttpFilter,
} from '../http-filter-visitor.js';
import { isStatusCodeInRange } from '../http-status-codes/http-status-code-ranges.js';
import {
  createRegExpFromOriginWildcard,
  equalsIgnoreCase,
  thymianRequestToOrigin,
} from '../utils.js';
import {
  isExplicitlyDocumented,
  type ThymianFormat,
  type ThymianHttpRequest,
  type ThymianHttpTransaction,
} from './index.js';

export type TransactionPredicate = (
  thymianTransaction: ThymianHttpTransaction,
  format: ThymianFormat,
) => boolean;

const visitor = createFilterVisitor<TransactionPredicate>({
  visitMethod({ method }) {
    if (typeof method === 'undefined') {
      return () => false;
    }
    return (transaction: ThymianHttpTransaction) =>
      transaction.thymianReq.method.toLowerCase() === method.toLowerCase();
  },
  visitRequestHeader({ header }) {
    if (typeof header === 'undefined') {
      return () => false;
    }
    return (transaction: ThymianHttpTransaction) => {
      return equalsIgnoreCase(
        header,
        ...Object.keys(transaction.thymianReq.headers),
      );
    };
  },
  visitQueryParam({ param }) {
    if (typeof param === 'undefined') {
      return () => false;
    }
    return (transaction: ThymianHttpTransaction) => {
      return equalsIgnoreCase(
        param,
        ...Object.keys(transaction.thymianReq.queryParameters),
      );
    };
  },
  visitPath({ path }) {
    if (typeof path === 'undefined') {
      return () => false;
    }
    return (transaction: ThymianHttpTransaction) =>
      transaction.thymianReq.path === path;
  },
  visitHasResponse({ filter }) {
    const nestedFilter = httpFilterExpressionToTransactionPredicate(filter);
    return (transaction: ThymianHttpTransaction, format: ThymianFormat) =>
      format
        .getHttpResponsesOf(transaction.thymianReqId)
        .some(([, , transactionId]) => {
          const responseTransaction =
            format.getThymianHttpTransactionById(transactionId);

          if (!responseTransaction) {
            throw new Error('Cannot find transaction.');
          }

          return nestedFilter(responseTransaction, format);
        });
  },
  visitIsAuthorized({ isAuthorized }) {
    return (transaction, format) =>
      format.requestIsSecured(transaction.thymianReqId) === isAuthorized;
  },
  visitOrigin({ origin }) {
    return (transaction: ThymianHttpTransaction) => {
      const req = transaction.thymianReq;
      return `${req.protocol}://${req.host}:${req.port}` === origin;
    };
  },
  visitHasBody({ hasBody = true }) {
    // Whether the operation declares a request body at all, required or
    // optional: the specification's answer to "does this request carry one".
    return (transaction: ThymianHttpTransaction) =>
      declaresRequestBody(transaction.thymianReq) === hasBody;
  },
  visitPort({ port }) {
    return (transaction: ThymianHttpTransaction) =>
      transaction.thymianReq.port === port;
  },
  visitRequestMediaType({ mediaType }) {
    return (transaction: ThymianHttpTransaction) =>
      transaction.thymianReq.mediaType === mediaType;
  },
  visitUrl({ url }) {
    return (transaction: ThymianHttpTransaction) => {
      const req = transaction.thymianReq;
      return (
        `${req.protocol}://${req.host}:${req.port}${
          req.path.startsWith('/') ? req.path : '/' + req.path
        }` === url
      );
    };
  },
  visitProtocol({ protocol }) {
    if (typeof protocol === 'undefined') {
      return () => false;
    }
    return (transaction: ThymianHttpTransaction) =>
      equalsIgnoreCase(transaction.thymianReq.protocol, protocol);
  },
  visitStatusCode({ code }) {
    return (transaction: ThymianHttpTransaction) =>
      transaction.thymianRes.statusCode === code;
  },
  visitHasResponseBody({ hasBody = true }) {
    return (transaction: ThymianHttpTransaction) =>
      !!transaction.thymianRes.schema === hasBody;
  },
  visitResponseHeader({ header }) {
    if (typeof header === 'undefined') {
      return () => false;
    }
    return (transaction: ThymianHttpTransaction) =>
      equalsIgnoreCase(header, ...Object.keys(transaction.thymianRes.headers));
  },
  visitStatusCodeRange({ start, end }) {
    return (transaction: ThymianHttpTransaction) => {
      const statusCode = transaction.thymianRes.statusCode;
      return isStatusCodeInRange(statusCode, start, end);
    };
  },
  visitResponseMediaType({ mediaType }) {
    return (transaction: ThymianHttpTransaction) =>
      transaction.thymianRes.mediaType === mediaType;
  },
  visitResponseTrailer() {
    throw new Error('Response trailers are not currently supported.');
  },
  visitExplicitlyDocumented() {
    return (transaction: ThymianHttpTransaction) =>
      isExplicitlyDocumented(transaction.thymianRes);
  },
  visitMatchesOrigin({ origin }) {
    if (typeof origin !== 'string') {
      return () => false;
    }

    const regExp = createRegExpFromOriginWildcard(origin);

    return (transaction) =>
      regExp.test(thymianRequestToOrigin(transaction.thymianReq));
  },
});

function declaresRequestBody(req: ThymianHttpRequest): boolean {
  // Only a declared request body sets `bodyRequired`; a body without a schema
  // leaves `body` unset, so both are asked.
  return req.bodyRequired !== undefined || req.body !== undefined;
}

/**
 * Compiles a filter expression into a predicate over a specification
 * transaction and the format it belongs to. It is the one answer core gives to
 * a filter expression: the linter, the tester's selection of what to send and
 * `ThymianFormat.filter` all ask it, so an expression means the same in each.
 */
export function httpFilterExpressionToTransactionPredicate(
  expression: HttpFilterExpression,
): TransactionPredicate {
  return visitHttpFilter(expression, visitor);
}
