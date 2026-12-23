# ADR-0039: A filter expression means the same in every validation context

| Status   | Date       | Supersedes | Superseded by |
| -------- | ---------- | ---------- | ------------- |
| Accepted | 2026-12-23 | —          | —             |

## Context

A rule is written once and runs in every `Validation Context` it declares. The
`Applicability` it names is a `Filter Expression`, and that expression was compiled by
whichever code happened to evaluate it. Core held three compilers for one input: a
specification transaction and the format it belongs to. The linter used one,
`forTransactionsWith` used another, and `ThymianFormat.filter` used a third. They had drifted
apart:

| Expression               | linter                | `forTransactionsWith` | `ThymianFormat.filter` |
| ------------------------ | --------------------- | --------------------- | ---------------------- |
| `path('/users')`         | the template, exactly | the template, exactly | any path ending in it  |
| `responseWith(f)`        | a declared response   | a declared response   | the same transaction   |
| `hasRequestBody(false)`  | an optional body only | a required body       | an optional body only  |
| `hasResponseBody(false)` | no body               | a body                | no body                |
| `protocol('HTTPS')`      | never                 | `https`               | never                  |

The tester asks a rule's `appliesTo` twice ([ADR-0025](0025-applicability-and-violation-condition.md)),
and in its single-transaction calls the first ask went through `forTransactionsWith`. A rule
with `appliesTo: hasRequestBody(false)` therefore applied to bodiless requests in `lint` and
to required bodies in `test`. Nothing failed: each context answered confidently, and no
shared scenario asked about request bodies.

Different contexts do differ in what they _can_ answer. The analyzer's SQL cannot ask a
recorded pair for its declared responses, and a live pair carries a concrete path rather
than a template. One alternative was to make such differences part of the semantics: let
each context answer a filter expression in its own terms. That makes what a rule means
depend on where it runs, which its author cannot see in the rule.

## Decision

We will give every filter expression **one meaning, the same in every validation context**.

- **The shared scenarios are the measure.** `describeRuleContextScenarios` in
  `@thymian/core-testing` states what each expression means, and every context runs it
  through its real engine ([ADR-0026](0026-rules-are-tested-through-each-contexts-real-engine.md)).
  The scenarios define the meaning, not any one compiler.
- **A context that cannot answer an expression rejects it.** It says so in its scenario
  driver's `notApplicable`, or throws when the rule runs. It does not answer something
  close to it.
- **A different meaning gets a different expression.** A rule that wants to match a path
  suffix needs an expression of its own, not a context that reads `path()` that way.
- **One compiler per kind of input.** Core compiles a filter expression against a
  specification transaction in exactly one place,
  `httpFilterExpressionToTransactionPredicate`. The linter, `forTransactionsWith` and
  `ThymianFormat.filter` all ask it. Evaluators that see different input keep their own
  code, but answer with the same meaning: the tester's live-pair evaluator, the analyzer's
  SQL and `plugin-openapi`'s operation filter.

Settling the meaning fixed these, in favour of what the live evaluator and the analyzer
already answered:

- `hasRequestBody(x)` asks whether the operation **declares** a request body, required or
  optional.
- `protocol(x)` ignores the casing of the scheme, as URI schemes do (RFC 3986).

## Consequences

**Positive:**

- A rule's applicability reads the same wherever it runs, and a drift between contexts
  fails a shared scenario instead of shipping silently.
- A new filter expression type is implemented once for every specification-side context.

**Negative:**

- Settling `hasRequestBody` changed lint results in `@thymian/rules-rfc-9110`. A request
  with an optional body now counts as carrying content, so the GET, HEAD, DELETE and TRACE
  rules flag it, and the `Expect: 100-continue` rule no longer treats it as content-less.
- The analyzer still answers `path()` and `origin()` differently and lists them as
  `notApplicable`. Under this decision those are open gaps, not accepted differences.
