# ADR-0038: A header value is never asked of the specification

| Status   | Date       | Supersedes | Superseded by |
| -------- | ---------- | ---------- | ------------- |
| Accepted | 2026-12-23 | —          | —             |

## Context

`requestHeader(name, value)` and `responseHeader(name, value)` take an optional value. Against
traffic, the live pair in `Test` and the recorded pair in `Analyze`, the value is compared.
Against the specification, every compiler matched on the name alone and dropped the value
without a word:

- `plugin-http-linter`: `Lint`'s `appliesTo` and `violatedWhen`
- `core`: `ThymianFormat.filter`, and `forTransactionsWith`, which picks what `Test` sends
- `plugin-http-tester`: the specification side of a grouped `Test` call
- `plugin-openapi`: the operation filter

So one expression meant "the header is present with this value" against traffic and "the
header is declared" against a specification. In `Lint` that matches too much. Under `not(...)`
it matches too little. Take the applicability
`and(requestHeader('expect'), not(requestHeader('expect', '100-continue')))`. Read by name
alone, `Test` would drop every transaction that declares `Expect` before sending anything, and
report the rule `Not Applicable` without an error. Both rules that pass a value today are
`Analyze`-only, so the defect was dormant.

A specification can sometimes say something about a value. A `const` fixes it, an `enum`
bounds it, an `examples` entry illustrates it. Honouring that would turn a value filter into a
three-valued question (the value is always carried, may be carried, or cannot be) at every
place a filter meets a specification. A name-only filter, by contrast, already has one settled
meaning there: the header is declared, whether `required` or not.

## Decision

We will treat a header's value as a fact only traffic carries. A header filter with a defined
value is never asked of an API specification. Every compiler that evaluates a filter against a
specification throws `HeaderValueAskedOfSpecificationError` when it meets one, through the one
helper `assertNoHeaderValueAskedOfSpecification` in `core`. The message names the expression
and the fix: match on the name alone, or compare the value in `violatedWhen` of a rule for
`Analyze` or `Test`.

- **Compile time, not evaluation time.** Both filter compilers built on `createFilterVisitor`,
  and the `http-testing` compiler, now compile the operands of `and`, `or`, `xor` and `not`
  once, when the expression is compiled. A rejected operand therefore fails whatever the data,
  not only when evaluation happens to reach it.
- **Where it may stand follows from [ADR-0025](0025-applicability-and-violation-condition.md).**
  `Test` asks `appliesTo` of the specification to choose what to send, so a value there throws.
  `violatedWhen` is judged against the live pair and honours the value. `Lint` asks both of
  the specification, so a value throws in either.
- **It fails as a broken rule.** The error escapes the rule like any other bug in a rule: the
  rule runner names the rule and the context. It is not a `skipped` execution, because nothing
  about the input stopped the rule from judging; the rule was written wrong.
- **Only the filter vocabulary.** A hand-written `Lint` rule function may still read `const`
  or `enum` from a schema itself, where it says what it means.

## Consequences

**Positive:**

- One expression means the same thing in every context that can answer it, and fails loudly
  in a context that cannot.
- The `not(...)` case can no longer turn a rule silently `Not Applicable` in `Test`.
- Combinators compile once instead of once per evaluation.

**Negative:**

- A custom rule that passed a value to a header filter in `Lint`, or in `Test`'s `appliesTo`,
  used to run, matching by name. It now breaks. This is a behaviour change for rule authors.
- A rule cannot use a pinned `const` through the filter vocabulary. It needs a hand-written
  function.
- `Test`'s `forTransactionsWith` compiles on its first transaction. A format without a single
  testable transaction does not reach the check.

**Neutral:**

- A combinator whose operand compiler throws, such as `responseTrailer` in `Lint`, now throws
  on every evaluation path, where it used to throw only when reached.
- Query-parameter values (`queryParameter(name, value)`) have the same shape and are not
  covered by this decision.

## Related

- [ADR-0025](0025-applicability-and-violation-condition.md): what `appliesTo` and
  `violatedWhen` are asked of, per context.
- [ADR-0028](0028-rule-context-calls-judge-the-live-status.md): the named form's live re-check
  of `appliesTo` in `Test`.

---

## Status History

| Date       | Status   | Notes            |
| ---------- | -------- | ---------------- |
| 2026-12-23 | Accepted | Initial decision |
