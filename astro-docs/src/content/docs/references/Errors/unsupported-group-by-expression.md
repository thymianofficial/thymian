---
title: 'UnsupportedGroupByExpression'
---

## The Cause

The group by expression you're using is not supported for grouping common HTTP transactions. Most refused expressions fall under one of two reasons.

It asks for a fact that only a live response has, which a specification cannot answer:

- `hasResponse` - Whether a request has a response
- `hasBody` - Whether a request/response has a body
- `hasResponseBody` - Whether a response has a body
- `statusCodeRange` - Status code ranges
- `responseTrailer` - Response trailer headers

It asks for a value that a specification only describes. A specification states which values a header or query parameter may take, but holds no value to group by:

- `requestHeader` - A request header's value
- `responseHeader` - A response header's value
- `queryParam` - A query parameter's value

Also unsupported:

- `explicitlyDocumented` - Whether the specification documents a response under its own status code

## The Solution

Group by an expression the specification answers, such as `url()`, `origin()`, `method()`, `path()` or `statusCode()`, or an `and(...)` of these.
