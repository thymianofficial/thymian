# ADR-0033: The CLI does not list `notApplicable` executions

| Status   | Date       | Supersedes | Superseded by |
| -------- | ---------- | ---------- | ------------- |
| Accepted | 2026-11-30 | —          | —             |

## Context

[ADR-0030](0030-a-rule-that-applies-to-nothing-is-reported-not-applicable.md) made a rule that
applies to nothing visible: it gets a `notApplicable` execution, and every renderer lists it
with its reason. The CLI renders one row per such execution, under a "no applicable
transaction" heading:

```
  no applicable transaction

    ∅  not applicable: The input has no transaction this rule applies to.
              › rfc9110/server-must-ignore-preconditions-for-non-2xx-412-responses
```

With a realistic rule set, and a specification that covers only part of an API, most rules
apply to nothing. These rows then make up most of the terminal output. They look like
findings, and they bury the failures, warnings and skips a user has to act on. In the
terminal, the information ADR-0030 surfaced costs more than it gives.

The status itself is right. The stored report, the markdown and the CSV are where a user
looks up which rules judged nothing, and they keep it.

Alternatives considered:

- **A count on the `Summary:` line** ("…, 12 not applicable"). It keeps the noise down to one
  token, but it changes a line that scripts and habits read, and it still says nothing a user
  can act on.
- **Rows behind `--verbose`.** `--verbose` already means verbose logging; giving it a second
  meaning for one status makes a known flag ambiguous.
- **Changing `isListedExecution` in core.** The markdown formatter uses the same predicate and
  keeps listing `notApplicable` as ADR-0030 says; changing it would hide the rows there too.

## Decision

We will not list `notApplicable` executions in the CLI. This amends the _Rendering_ bullet of
ADR-0030 for the CLI only.

- **Both kinds.** The rule-level one ("no applicable transaction") and the case-level one (a
  test case the live re-check rejected), with or without a reason.
- **Every command and every grouping.** `common-cli` lists an execution when core's
  `isListedExecution` lists it and its status is not `notApplicable`. The execution renderer
  that `lint`, `analyze` and `test` share uses this predicate both for the rows and for
  whether a group is rendered at all, so a group of only `notApplicable` executions gets no
  heading under `endpoint`, `rule` or `severity`, and `severity` has no "not applicable"
  bucket.
- **Nothing replaces them.** No count, no flag, no change to the `Summary:` line, which counts
  severities only.
- **Nothing else changes.** Core, the plugins, the report model, the report schema, the stored
  report, the markdown and the CSV keep `notApplicable` as ADR-0030 defines it, and the exit
  status is unaffected ([ADR-0015](0015-cli-exit-status-is-severity-independent.md)).

## Consequences

**Positive:**

- The terminal shows only executions a user can act on: failures, warnings, hints, infos and
  skips.
- A narrow specification no longer floods the output.

**Negative:**

- In the terminal, "this rule applied to nothing" can no longer be told apart from "this rule
  never ran". Only the stored report and the markdown keep the difference.
- The CLI and the markdown disagree on what a report lists.

**Neutral:**

- Core's `notApplicable` symbol stays; the markdown formatter uses it. The CLI's own
  `notApplicable` branches (in its status renderer and its `severity` heading) stay too, for
  an exhaustive switch over `ExecutionStatus`, but are no longer reached.

## Related

- [ADR-0015](0015-cli-exit-status-is-severity-independent.md): only `failed` fails a run.
- [ADR-0030](0030-a-rule-that-applies-to-nothing-is-reported-not-applicable.md): amended here;
  the CLI no longer renders the rows its _Rendering_ bullet describes.

---

## Status History

| Date       | Status   | Notes                       |
| ---------- | -------- | --------------------------- |
| 2026-11-30 | Accepted | Initial draft (ticket #835) |
