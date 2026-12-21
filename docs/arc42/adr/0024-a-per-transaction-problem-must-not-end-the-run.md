# ADR-0024: A per-transaction problem must not end the run

| Status   | Date       | Supersedes | Superseded by |
| -------- | ---------- | ---------- | ------------- |
| Accepted | 2026-09-04 | —          | —             |

## Context

[ADR-0019](0019-virtual-samples-and-selector-anchored-hooks.md) recorded the
sampler v2 design and stated that it needs no `@thymian/core` change.
[ADR-0023](0023-selector-is-the-transaction-label.md) amended that for one pure
renderer. A manual-testing round on the implemented branch produced a third set
of findings, and honouring them needed two more changes in core — so the
containment property is worth restating rather than leaving a reader to infer it
from three separate records.

The findings were of two kinds.

**Types that made promises the server had not made.** `utils.request(selector)`
returned the response its Selector named. A hook that seeded
`POST /launches … -> 201` and was answered `500` read `body.id` off a value with
no `id`, and there was no branch it could have written instead: the status was a
literal, so `if (res.statusCode !== 201)` narrowed to `never`. The documented
seeding idiom was uncompilable against its own types.

**A run that ended early and reported the wrong thing.** `sampler check` ran
every Transaction, but the first hook defect or unserializable request rejected
the pipeline's observable, which reached `Thymian.run`'s error subscription,
which closed the run. One broken transaction hid every transaction after it, and
the command exited as a tool error. What did get printed read as a wall of red,
because a transaction whose _precondition_ never happened rendered identically to
one whose _response_ was wrong — with its reason printed twice, once as the test
case's reason and once as the result it was derived from.

Both kinds share a shape: the sampler knew what had happened to one Transaction,
and the surfaces above it could not express it.

## Decision

We will make a problem with one Transaction an outcome of that Transaction, and
never an outcome of the run.

- **`utils.request` answers a union.** The return type is a discriminated union
  of every response the operation declares. Each member carries the four fields
  a caller reads — status code, media type, headers and body — narrowed by the
  literal `statusCode` and, where one status declares several media types, by
  `mediaType`. A Selector says which Transaction
  to _initiate_; it cannot promise the outcome, so the type does not either.
  Generated as a `Responses` map keyed by the **request half of a Selector**,
  which is the [Operation](../../../GLOSSARY.md) — so the union references the
  response types already emitted rather than duplicating them, and the runtime
  checks membership by the same grouping.
- **An undeclared status throws.** `UndeclaredResponseError` carries
  `{ selector, statusCode, headers, body }`. Reacting is opt-in: catch it, or let
  it escape and have the transaction skipped with the Seed named. Its
  `instanceof` compares by **shape**, because the hooks runtime is loaded through
  jiti with `moduleCache: false` — identity would be false for the very error the
  runner threw, silently disabling the one documented way to react.
- **Every checked Transaction earns exactly one Outcome** — `passed`, `failed`,
  `skipped` or `errored`. The `skipped`/`failed` line is the load-bearing one: a
  transaction whose precondition never happened has told us nothing about the
  API, and calling that a failure is what produced the wall of red.
- **`sampler check` exits non-zero iff any Transaction is not `passed`**, set
  through `process.exitCode` rather than an early exit, so the run's teardown —
  and the user's `afterAll` cleanups — still happen. `--json` emits the whole
  result as one document and is the stable machine contract; the human rendering
  is not.
- **Two further core changes, and only these two.** Both exist to stop one
  Transaction ending the run:
  1. `serializeRequest` raises a typed `RequestSerializationError`, and
     `runRequests` turns it into a **skipped test case** instead of rejecting the
     observable. A request that cannot be built from the description is a
     Transaction that cannot be executed _as described_ — which is what the
     pipeline's `skipped` already means — and rejecting threw away every result
     the case had recorded, attribution included.
  2. A hook failure is reported at **`severity: 'warn'`**. This is not a
     judgement about how bad it is: `Thymian.run` closes the run on any
     `error`-severity event, so `warn` is the only way the action can still throw
     (telling the caller this Transaction failed) without ending the command.

So the containment property of ADR-0019 now has **three** exceptions in core, all
of them in this feature's story: the selector renderer (ADR-0023), and the two
above. `@thymian/plugin-openapi` remains untouched, and no event, action or rule
contract changes.

## Consequences

**Positive:**

- The compiler stops lying about seeding, and the documented idiom compiles.
- A `sampler check` run always reports every Transaction, so a report is a
  picture of the API rather than a picture of the first thing that broke.
- Cause attribution is structural: a Seed answered off-selector is recorded on
  the calling hook's results, which is how `--json`'s `causedBy` can name it.
- `thymian test` also stops aborting a rule's `httpTest` over one unresolvable
  path parameter — the case is skipped and the rest of the rule runs.

**Negative:**

- **This changes `thymian test`, not only the sampler.** A rule that previously
  failed loudly on an unserializable request now sees a skipped case. That is
  the better default, but it is a behaviour change outside the feature that
  motivated it.
- `severity: 'warn'` on a hook defect makes the severity field carry two jobs:
  how bad the diagnostic is, and whether it may end the run. A reader of
  `Thymian.run` will not guess that from the name. If the second job needs to
  outlive this decision, it deserves its own flag rather than a borrowed one.
- `utils.request`'s return type is a breaking change for every existing hook
  that reads a body field without narrowing first.
- The `--json` schema is now a contract, so its fields can be added to but not
  moved.

**Neutral:**

- Only an undeclared **status** throws. The media type is reported as observed,
  so a body arriving as something the description did not promise is visible
  rather than relabelled.
- `--json` deliberately omits the remediation prose the human output prints under
  a failure; `reason` carries what a consumer has to act on.
- `sampler check` has no dependency graph and no scheduler: attribution comes
  from a Transaction's own hook pipeline, never from ordering between
  Transactions.

## Amendment (2026-09-16): the classification rule, and its third instance

A review of PR thymian#416 (issue #128) found two more paths that broke the
containment property this ADR states, both of them the same shape as the two
core changes above:

- **A refused connection or a dispatch failure closed the run.**
  `@thymian/plugin-request-dispatcher`'s `core.request.dispatch` handler
  raised `ServerUnavailableError` and `RequestDispatchError` at the default
  `severity: 'error'`. Both are scoped to the one request that made them —
  exactly what the hook-failure change above already established a pattern
  for — but carrying the default severity meant `Thymian.run`'s error
  subscription still closed the whole run on the first unreachable server, and
  `sampler check` lost every Transaction to it instead of reporting each one
  `errored`.
- **Declared 3xx/5xx Transactions were invisible.** `sampler check` silently
  excluded them from its loop entirely — not attempted, and not reported —
  so the totals undercounted what the API description declared.

The general rule the four instances (two here, two more now) all follow,
worth stating once rather than rediscovering at the next seam:

> Anything scoped to one request is a per-transaction Outcome; only faults
> that precede the run are run-level.

**The fix, both times, is the same move as this ADR's original two:**

- The dispatcher now raises both errors at `severity: 'warn'`, exactly
  mirroring the hook-failure reasoning above — the action still throws (the
  caller still learns this Transaction failed), but the run no longer closes
  on it. This is the pattern's **third** instance outside `@thymian/core`
  proper (`@thymian/plugin-request-dispatcher`, not a core change), alongside
  the two `@thymian/core` changes this ADR already counted — the "only these
  two" statement above was scoped to `@thymian/core` itself and stands
  unchanged; this is a different plugin reaching the same conclusion.
- `sampler check` gives a declared 3xx/5xx Transaction its own Outcome —
  `skipped`, with reason `"3xx/5xx responses are not checkable"` — in the
  human list, the `--json` document and the totals, instead of dropping it
  from the loop. There is nothing to assert against a redirect target the
  description does not name, and a 5xx is the server's own failure mode, not
  a claim about the API — but a declared Transaction is still declared, and
  the check-outcomes contract promises every one of them is accounted for.

Neither changes the four-Outcome model or the `--json` schema; both are the
existing `errored`/`skipped` Outcomes reaching two paths that previously
bypassed them.

## Amendment (2026-11-30): a body the sampler cannot generate

Issue #826 gives every request media type an `API Specification` declares a
request node, `multipart/*` and `application/x-www-form-urlencoded` included.
The sampler has no strategy for either, and it projected every Sample eagerly
when the format arrived: the first unsamplable body raised
`UnsupportedContentTypeError` out of the `core.format` handler and ended
`thymian test` and every `sampler` command before a single request was sent. A
request body declared as `application/octet-stream` already did the same. In
`test`, a sampling failure would have ended the run even if the projection had
been lazy, because `generateRequests` called the sampler without handling one.

That is one request's problem ending the run — the classification rule above,
broken a fifth time. The fix is the same move:

- **The base Sample is built without the body, and remembers why.** The
  `defineSample` hook then runs as before. If it supplies a body, the request
  goes out unchanged; otherwise the sampler raises `UnsupportedContentTypeError`
  naming the media type and the hook that would lift the limit. An optional
  body is treated the same way: sent without its body, the request would no
  longer be the Operation its `Selector` names.
- **A declared body without a schema is the same case.** Thymian has nothing to
  sample it from, whatever its media type, `application/json` included. The
  reason says the body declares no schema rather than that its media type is
  unsupported, and the error keeps its name, so core needs no second one. This
  knowingly moves schemaless JSON bodies from sent empty, where they could pass,
  to skipped. It also covers an OAS 3.0 `application/octet-stream` body
  described as `{type: string, format: binary}`, whose schema the upgrade to 3.1
  removes. A media-type `example` given without a schema is not sampled from
  either.
- **The error is a skip, never the end of the run.** `thymian test` records the
  case as skipped with an `invalid-transaction` result, `sampler check` gives the
  Transaction the `skipped` Outcome, and a Seed aimed at such a Transaction skips
  the calling one with the Seed named. `sampler show` prints the draft without a
  body and the reason, and its `--json` document gains `unsampledBody`.

**Three core changes now, not two.** The statement that core needed "only these
two" changes is superseded. The third: `generateRequests` and `runRequests` turn
a request that cannot be built as described into a skipped case with an
`invalid-transaction` result. That covers the Transaction's own request and a
Seed's request sent from its `beforeEach`, `authorize` or `afterEach` hook. Both
operators do it through one shared helper, which asks one predicate core owns,
`isUnbuildableRequestError`. `sampler check` asks the same predicate. That
predicate accepts `RequestSerializationError` and
`UnsupportedContentTypeError`.

Guarding the hook calls in `runRequests` also catches a Seed whose own request
cannot be serialized, such as one with a missing path parameter, because the
sampler keeps the error's name when it attributes it to the hook, and the reason
names the Seed. In `thymian test` such a Seed used to end the rule's run as a
`TestLinterError`. It now skips the calling case, as `sampler check` already
did.

`beforeAll` is the exception. Its hooks run once, before the first request, and
have no Transaction to skip. A request one of them sends that cannot be built as
described is renamed `BeforeAllHookError` when the sampler attributes it to the
hook. The predicate then no longer matches, and the run is aborted, as for any
other `beforeAll` throw. Otherwise a broken setup would skip every Transaction
and report a green run.

The cost: core now knows the name of one error the sampler raises. The
alternative — the sampler raising core's `RequestSerializationError` — kept core
ignorant, but lost the specific name and the reference page users are pointed
to. A further sampler error that also means "cannot be built as described" has
to be added to that predicate, or it will end the run again.

## Amendment (2026-12-21): a media-type example stands in for a missing schema

Issue #897. The 2026-11-30 amendment left a request body declared without a
schema unsampled even when the description gives an `example` for it, so the
Transaction was skipped although the description says what could be sent. The
last sentence of its "declared body without a schema" bullet — that such an
example is not sampled from either — is superseded:

- **The example is the body, as written.** When the request node has no schema
  but carries an example, the sampler sends the first one. For a JSON media type
  (the one the JSON strategy matches) any value is sent as JSON; for any other
  media type a string is sent unchanged. No content-type strategy and no
  `sampler.unknown-type` action is involved: the strategies generate from a
  schema, and there is none. An example that cannot be sent as written — a value
  other than a string for a media type that is not JSON — leaves the body
  unsampled, with a reason that says so, and the Transaction is skipped as
  before. A body without a schema and without a usable example keeps the
  schemaless reason. A body with a schema samples exactly as it did.
- **The example travels in the Thymian Format, not in a synthesized schema.**
  `ThymianHttpRequest` gains an optional `bodyExamples`: the examples the
  description gives for that media type, resolved, in order (`examples` entries,
  then `example`), whether or not a schema exists, and left out when there are
  none. Externally referenced values are not fetched. The alternative — the
  OpenAPI plugin giving a schemaless body an `{ examples: [...] }` schema — needed
  no core change, but every reader of `body` would see a schema the description
  never declared. Request-body validation would pass any recorded body against
  it instead of reporting that no schema is provided, the generated hook types
  would change, and the sampler could no longer tell a missing schema from a
  present one, which the skip above depends on. Carrying the example in the
  Format also keeps a Sample a projection of the Format alone.

This is a format addition, not a fourth containment change: the count of core
changes above is about stopping one Transaction from ending the run, and the
field changes no pipeline semantics. The cost is a field on a core node type that
one plugin fills and one plugin reads; a later source of request nodes has to
fill it too, or its schemaless bodies with examples stay unsampled.

## Related

- [ADR-0019](0019-virtual-samples-and-selector-anchored-hooks.md): the design
  this amends, and the source of the containment property.
- [ADR-0023](0023-selector-is-the-transaction-label.md): the first amendment to
  that property. Its round-trip requirement is what lets `--json`'s `selector`
  and `causedBy` be pasted back as hook targets.
- [ADR-0015](0015-cli-exit-status-is-severity-independent.md): exit status from
  execution status rather than severity. `sampler check` follows the same rule
  with its own four states.
- [ADR-0007](0007-core-owns-validation-entrypoints-plugins-own-execution.md): the
  core/plugin boundary. The two core changes here are pipeline semantics, not
  execution moving out of a plugin.
- [Chapter 8](../08-crosscutting-concepts.md): the http-testing pipeline the
  outcome model reads its verdicts from.
- [Quality Requirement 10.2.1](../10-quality-requirements.md#102-quality-scenarios):
  Learnability — a failure that names its cause, and a type that cannot promise
  what the server has not.
- [thymianofficial/thymian-internal#466](https://github.com/thymianofficial/thymian-internal/issues/466)
  (private repository): the amended v2 specification, §7 and §11, and the
  manual-testing round these decisions come from.

---

## Status History

| Date       | Status   | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-09-04 | Accepted | The honest response union and the four-outcome check model; two further core changes, both to stop a run ending early                                                                                                                                                                                                                                                                                                                                                                         |
| 2026-09-16 | Accepted | Recorded the classification rule the four instances share; the request dispatcher's transport errors now raise at `severity: 'warn'` (a third instance of the pattern, in `@thymian/plugin-request-dispatcher`); declared 3xx/5xx Transactions surface as `skipped` instead of being dropped from `sampler check`'s totals.                                                                                                                                                                   |
| 2026-11-30 | Accepted | A request body the sampler cannot generate skips its Transaction instead of ending the run (#826); a third core change: `generateRequests` and `runRequests` skip a request that cannot be built as described, a Seed's from a hook included, through one helper over a predicate that knows the sampler's `UnsupportedContentTypeError`. A declared body without a schema is unsampled too, JSON included; a request a `beforeAll` hook cannot build aborts the run as `BeforeAllHookError`. |
| 2026-12-21 | Accepted | A media-type `example` given without a schema is sampled from, sent as written (#897); it travels in the Thymian Format as `bodyExamples` on the request node rather than as a synthesized schema, a format addition and not a fourth containment change.                                                                                                                                                                                                                                     |
