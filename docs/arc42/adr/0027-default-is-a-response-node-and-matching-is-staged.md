# ADR-0027: `default` is a response node, and matching resolves the operation before the response

| Status   | Date       | Supersedes | Superseded by |
| -------- | ---------- | ---------- | ------------- |
| Accepted | 2026-11-16 | —          | —             |

## Context

`thymian analyze` matches each recorded request/response pair to a Transaction
of the Thymian Format with `ThymianFormat.matchTransaction`. Until now that
match was one conjunction — method, path, origin, response status and both
media types — tried at three tiers (exact path, strict template, relaxed
origin). A recorded response whose status the API specification does not list
therefore failed the _whole_ match, and every rule reported it as "No matching
endpoint found", although the operation was documented. Request-scoped rules
were skipped although they could run, and the undocumented response itself went
unreported ([#465](https://github.com/thymianofficial/thymian-workspace/issues/465),
private repository).

Fixing that means telling an **Undocumented Response** apart from an unknown
operation. That distinction is only honest if Thymian knows every response the
specification documents — and it did not: the OpenAPI plugin dropped
`responses.default` outright. On the many specifications that document their
errors through `default`, every error status would have been reported as
undocumented. Modelling `default` was therefore a precondition, not an
extension.

`ThymianHttpResponse.statusCode` was typed `number`, read by roughly forty
source files across core, the sampler, the http-testing pipeline, the filter
compilers and the RFC rule sets.

## Decision

### `default` is a response node with status `'default'`

We will model an OpenAPI `default` response as ordinary `http-response` nodes,
one per declared media type (one node with media type `''` when it declares no
content), joined to the request node by ordinary `http-transaction` edges.
`ThymianHttpResponse.statusCode` becomes `number | 'default'`.

- **Selector.** The status part renders and parses as the literal `default`:
  `POST /v2/clock (application/json) -> default (application/json)`. Only the
  lowercase spelling is a selector; other casings are near-misses that get a
  "Did you mean".
- **Status filters.** `statusCode(n)`, `statusCodeRange(…)`,
  `successfulStatusCode()` and their siblings never match a `default` node, in
  every filter compiler; their negations do. A `default` response has no status,
  which is how the OpenAPI load-time filter already treated it. There is no
  "is default" filter.
- **Not a test target.** A `default` Transaction names no status a request could
  be aimed at. It is left out of `test` case generation and of sampling, is
  refused as a hook or seed target with a message that says so, and is absent
  from the generated type surface. It stays visible to `lint` and `analyze`, and
  `sampler show` may resolve it. The http-testing status check and the seed
  check are deliberately _not_ taught an "any undeclared status" rule.
- **Validation.** `response-body` and `response-headers` validate a response
  that only `default` covers against the `default` node, like any other.

### Matching resolves the operation first, then the response within it

We will make matching staged in a new `ThymianFormat.resolveTransaction`,
which returns one of the outcomes below. `matchTransaction` keeps its
signature and becomes the wrapper that returns only a full match _(Amended
2026-11-20; see Status History.)_:

1. **Method and path.** Method, path and origin, with the same three tiers as
   before (exact path → strict template → relaxed origin). Nothing found → the
   unknown-endpoint outcome, unchanged. More than one method and path at a tier
   is ambiguous, and an ambiguous match is still no match. _(Amended
   2026-11-30; see Status History.)_
2. **Operation, within that method and path only**, by request media type. A
   media-type miss here stops: it does **not** fall through to a later tier
   whose path happens to document the media type, for the same reason a
   response does not — a concrete path wins over a template. The request is
   then an **Undocumented Request**: `resolveTransaction` returns a fourth
   outcome, `undocumented-request`, carrying the request nodes of the method and
   path it found and their documented request media types.
   - **Most specific wins.** When the media type matches several declarations,
     the most specific one applies — an exact `type/subtype` over
     `type/*` over `*/*` — as OpenAPI's own precedence for media-type ranges
     says. Media types are compared by **Media Type**: the lowercased
     `type/subtype`, parameters ignored, on the request and the response stage
     alike. Only a tie between equally specific declarations is ambiguous, and
     stays no match; declarations that differ only in parameters tie.
   - **No body.** A request has a body when its body is a non-empty string;
     a missing body and `""` are both no body, and `Content-Length` is not
     consulted. A request with no body, where the request body is optional,
     is documented: it matches the first declared request node whose body is
     optional. A request with no body and no `Content-Type`, where the
     request body is required, matches the first declared request node: a
     missing body is a body problem, reported by the request-body rule, not a
     media-type problem. A request with a body but no `Content-Type` is
     undocumented, spelled `(none)`. A request with a body, where the method
     and path declare no request body, is undocumented too: its documented
     media types are none.

   _(Amended 2026-11-30; see Status History.)_

3. **Response, within that operation only**, in this order:
   1. A concrete status equal to the observed one (status-range declarations
      are already expanded to concrete codes). If that status exists but none
      of its media types matches, the response is undocumented by media type —
      it does **not** fall back to `default`, because OpenAPI selects the
      Response Object by status and the media type within it.
   2. Otherwise `default`, matched by media type. A media-type miss there is
      also undocumented by media type.
   3. Otherwise the response is undocumented by status.

A partial match — operation found, response undocumented — reaches rules as the
existing node form of `RuleViolationLocation`, pointing at the matched request
node. No type changes.

An Undocumented Request reaches rules as the same node form, pointing at the
first request node its method and path declare, with a label that spells the
request half of a selector from that node's method and path and the observed
Media Type (`POST /users/{id} (text/plain)`, or `POST /users/{id} (none)`
without a `Content-Type`), not that node's selector. The report keeps this
label on the node location and renders it in place of the node. A
node location is therefore no longer always an Undocumented Response: a rule
asks `resolveTransaction` which case it has. It is reported by its own rule,
`thymian/request-must-be-documented`. The header, path-parameter and
query-parameter rules validate against the chosen node, which relies on the
request nodes of one method and path sharing their parameters; the request-body
rule and the response-scoped rules skip, naming the Undocumented Request. Its
response is not resolved: an Undocumented Request has no operation, so it has no
responses to resolve against. _(Amended 2026-11-30; see Status History.)_

### Rejected alternatives

- **A sentinel status (`0`) plus an `isDefault` flag.** No type break, but every
  numeric comparison over the format would silently do the wrong thing. The
  union makes the compiler find each place that assumed a number, which is the
  review this change needs.
- **A separate `http-default-response` node type.** Every consumer of
  `http-response` — matching, lint rules, sampling — would ignore it silently.
- **A flag on the request node saying "this operation declares `default`".**
  Cheaper, but it leaves `default` responses unvalidated and pushes an
  OpenAPI-specific fact into a protocol-agnostic node.
- **Teaching `test` that a `default` Transaction expects "any undeclared
  status".** It would make `default` selectors hook targets, but a generated
  request almost never provokes such a status, and the expectation is too weak
  to say much when it does.
- **Keeping the single-conjunction match.** Besides conflating the two failure
  modes, it let a response missing on a concrete path fall through to a
  templated path that happened to document it, which contradicts OpenAPI's
  rule that a concrete path wins over a template.

## Consequences

**Positive:**

- `analyze` tells an unknown operation from an Undocumented Response, so
  request-scoped rules run on documented operations and the undocumented
  response can be reported by its own rule.
- Specifications that document errors through `default` are validated against
  it instead of being treated as silent on those statuses.
- The compiler enumerates every reader of a format status, so no consumer
  silently mishandles `default`.

**Negative:**

- **Breaking change to a public type.** `ThymianHttpResponse.statusCode` is
  read by third-party lint rules; numeric comparisons on it no longer compile
  until they handle `'default'`.
- **The format hash changes** for every specification that declares `default`,
  so its format version changes. `report merge` does not key on it, so the
  effect is cosmetic across reports from before and after.
- **Changed matches.** A recorded pair that used to match a templated path,
  while a concrete path for the same request exists, now resolves to the
  concrete path's operation — and may become an Undocumented Response there.
- A `default` selector resolves in `sampler show` but cannot be targeted, which
  is one more rule for a hook author to learn; the refusal message carries it.
  The `sampler.show` action response gains a `{ selector, notTested }` variant
  for it, a second public break.

**Neutral:**

- A recorded response that only `default` covers is documented, so it is not an
  Undocumented Response.
- A known method and path with an undocumented _request_ media type is an
  Undocumented Request, no longer an unknown endpoint
  ([#739](https://github.com/thymianofficial/thymian-workspace/issues/739),
  private repository). _(Amended 2026-11-30; see Status History.)_

**Negative (amendment 2026-11-30):**

- **Public API change.** `TransactionResolution` gains the
  `undocumented-request` variant; an exhaustive `switch` over
  `resolveTransaction` in third-party code no longer compiles until it handles
  it.
- **Changed matches.** A request whose media type is documented only on a
  templated path, while a concrete path for the same method exists, no longer
  falls through to the template; it becomes an Undocumented Request at the
  concrete path.
- **Overlapping templates no longer resolve by media type.** When two
  templated paths match a request at the same tier (`/a/{id}` and `/{x}/b` for
  `/a/b`), the request is an unknown operation, "No matching endpoint found",
  even when only one of them documents its media type. Before, the media type
  picked that one.
- **A body where no request body is declared is an Undocumented Request**, an
  error-severity violation where it used to match and pass with an info that
  a non-JSON body cannot be validated.
- **Declarations that differ only in parameters tie.** `application/json`
  next to `application/json; charset=utf-8` is no match, on requests and
  responses alike, where the bare declaration used to win.
- **Depends on the format knowing every request media type.** The OpenAPI
  plugin must keep request nodes for the `multipart/*` and
  `application/x-www-form-urlencoded` media types it used to drop
  ([#826](https://github.com/thymianofficial/thymian-workspace/issues/826),
  private repository, which blocks #739); otherwise a documented form request
  would be reported as undocumented.

## Related

- [ADR-0019](0019-virtual-samples-and-selector-anchored-hooks.md): the virtual
  samples, the committed type surface and the selector-anchored hooks that a
  `default` Transaction is excluded from.
- [ADR-0023](0023-selector-is-the-transaction-label.md): the Selector grammar,
  whose status part gains the literal `default`.
- [ADR-0013](0013-thymian-format-must-not-contain-circular-references.md): the
  format's structural constraints, which `default` nodes satisfy like any
  response node.
- [#465](https://github.com/thymianofficial/thymian-workspace/issues/465)
  (private repository): the analyze defect this decision resolves.

---

## Status History

| Date       | Status   | Notes                                                                                               |
| ---------- | -------- | --------------------------------------------------------------------------------------------------- |
| 2026-11-16 | Accepted | `default` modelled as response nodes, not a test target; `matchTransaction` staged operation-first. |
| 2026-11-20 | Amended  | `resolveTransaction` is the staged entry point; `matchTransaction` is its full-match wrapper.       |
| 2026-11-30 | Amended  | Method and path resolve before the request media type; `undocumented-request` outcome (#739).       |
