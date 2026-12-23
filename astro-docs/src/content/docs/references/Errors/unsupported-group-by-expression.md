---
title: 'UnsupportedGroupByExpression'
---

## The Cause

The group by expression you're using is not supported for grouping common HTTP transactions. Transactions are grouped by what the specification declares, so an expression that depends on a value only live traffic carries, such as a header's value, or on dynamic runtime behavior cannot be used for grouping transactions.

Unsupported expressions include:

- `hasResponse` - Whether a request has a response
- `hasBody` - Whether a request/response has a body
- `hasResponseBody` - Whether a response has a body
- `statusCodeRange` - Status code ranges
- `responseTrailer` - Response trailer headers
- `explicitlyDocumented` - Whether the specification documents a response under its own status code
- `requestHeader` - Request header values
- `responseHeader` - Response header values
- `queryParam` - Query parameter values

## The Solution

Use only supported grouping expressions that don't depend on live values or runtime behavior, such as `url`, `origin`, `method`, `path` or `statusCode`. To select transactions that declare a header, use it in `appliesTo` instead.
