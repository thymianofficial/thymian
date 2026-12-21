# ADR-0034: A rule that breaks is reported `errored`, and the run goes on

| Status   | Date       | Supersedes | Superseded by |
| -------- | ---------- | ---------- | ------------- |
| Accepted | 2026-12-21 | —          | —             |

## Context

`runRules` (`packages/core/src/rules/rule-runner.ts`) runs every rule of `Lint`, `Test` and
`Analyze`. It wrapped each rule call in `try/catch` and rethrew any error as a
`ThymianBaseError` named by the adapter (`StaticLinterError`, `TestLinterError`,
`AnalyzeLinterError`). The first rule that threw therefore ended the run:

- the results of every rule that had already run were discarded, and no later rule ran;
- the CLI exited `2` through the command's `catch()` and wrote no report;
- the error named the rule but not the `Transaction` it was judging.

In `Analyze` the trigger is recorded traffic, not configuration. One request with
`Range: bytes=0-` among 376 transactions (ticket #524) discarded the analysis of a whole HAR,
and the only way to get any result was to find the rule and set it to `off`.

The report model had no way to say "the rule broke". `Test` already contained some defects per
test case, reporting them `skipped` ([ADR-0031](0031-a-hook-fail-verdict-is-a-violation-in-test.md)),
which never fails a run. ADR-0031 considered a distinct `errored` status for exactly this and
deferred it, because it changes the Report Format and
[ADR-0015](0015-cli-exit-status-is-severity-independent.md)'s exit-code mapping.

[ADR-0024](0024-a-per-transaction-problem-must-not-end-the-run.md) already states the rule a
rule error falls under: anything scoped to one request is a per-transaction outcome; only
faults that precede the run are run-level.

## Decision

We will report a rule that breaks as an `Execution` with the new status `errored`, and keep the
run going. A run with an errored execution exits `2`.

- **A new `ExecutionStatus` kind, `errored`**, carrying the error's name and message. It is not
  `failed`, because that blames the API for a bug in the rule, and not `skipped`, because that
  never fails a run and reads like a deliberate skip.
- **Isolated per transaction where the context knows it, per rule otherwise.** The `validate*`
  loops of the `Lint` and `Analyze` contexts catch around the rule's `violatedWhen` and record
  an errored execution at that transaction's location; the rule goes on judging its other
  transactions. `runRules` catches whatever still escapes (a grouped callback, direct
  repository access, top-level rule code, a failing `createContext`) as one errored execution
  for the rule, at a fixed rule-level location.
- **`Test` defects move from `skipped` to `errored`**, each on its own test case: a
  non-assertion throw from `.transactions(fn)`, a non-assertion throw from
  `expectForTransaction` (which stops rethrowing, so it no longer ends the rule), and
  `singleStepForTransaction` failing to resolve a step or transaction. A deliberate skip, a
  request that cannot be serialized (ADR-0024) and a hook's fail verdict (ADR-0031) keep
  their statuses.
- **Only faults that precede the run stay run-level.** `DuplicateRuleNamesError` still ends the
  run. An invalid violation location — whether `runRules` finds it or `resolveViolationLocation`
  does while the report is built — is a defect of one rule and becomes an errored execution.
- **Exit code `2`, and it outranks findings.** `classifyReport`'s default `isToolError` becomes
  `execution.status.kind === 'errored'`. Exit `1` keeps meaning "your API broke a rule you
  configured"; `2` means "Thymian could not finish judging". The report is written and
  rendered before the command exits.
- **Isolation is the runner's default; failing fast is the caller's choice.** `rules-testing`
  makes that choice: `runLint`, `runAnalyze` and `runTest` still reject on a broken rule,
  because for a rule author it is a bug in the code under test.
- **An errored rule is not also not applicable.** A rule with a rule-level errored execution
  gets no `notApplicable` execution, and a transaction-level errored execution counts as the
  rule having applied. The `valid` flag of the linter and `lint-analytics` action replies is
  false when any execution errored.
- **The error still reaches `thymian feedback`.** When a run has errored executions, the
  command writes the first one's error to the error record, redacted as any other.

How an errored execution is rendered (its message at its location, an `errored` count in the
summary, a guidance line naming the broken rules, the stack trace only with `--debug`) is
presentation and not part of this decision.

### Considered Options

- **Keep failing fast.** Rejected: a rule error is scoped to one rule, and one broken rule
  should not cost the user every other rule's results.
- **`skipped` with the error as its reason.** No model change, but a broken rule would pass CI
  and read like a deliberate skip.
- **`failed`.** Rejected, as in ADR-0031: it blames the API.
- **Isolate per rule only.** Simpler, but it loses the transaction that triggered the error and
  every other transaction the broken rule would still have judged.
- **Exit `1` for an errored run.** Rejected: CI could not tell a defect in Thymian from a
  violation in the API.

## Consequences

**Positive:**

- A run always reports every rule that could run, and a broken rule names the transaction it
  broke on.
- ADR-0015's `tool-error` classification gets a real path, and exit `1` stays a statement
  about the API.
- A `Test` defect is no longer indistinguishable from a deliberate skip.

**Negative:**

- **Report Format change.** `ExecutionStatus` gains a kind; every consumer that switches over it
  exhaustively, and the report event schema, must learn it.
- **Exit-code change.** A `thymian test` run whose rule defects were `skipped` exited `0` and
  now exits `2`. A run that aborted with `2` still exits `2`, but now with a report. This must
  be in the release notes.
- The runner's contract now has two behaviours, and a caller that wants fail-fast has to ask
  for it.

**Neutral:**

- `DuplicateRuleNamesError` and configuration errors keep exiting `2` without a report.
- `sampler check` keeps its own `errored` Outcome; the two now mean the same thing at their
  own granularity.

## Related

- [ADR-0015](0015-cli-exit-status-is-severity-independent.md): the exit-code mapping; amended
  here for `tool-error`.
- [ADR-0024](0024-a-per-transaction-problem-must-not-end-the-run.md): the classification rule
  this follows.
- [ADR-0030](0030-a-rule-that-applies-to-nothing-is-reported-not-applicable.md): the previous
  `ExecutionStatus` kind, and the not-applicable rule this one interacts with.
- [ADR-0031](0031-a-hook-fail-verdict-is-a-violation-in-test.md): the deferred option this
  takes up; amended here for defects.
- `packages/core/src/rules/rule-runner.ts` (`runRules`),
  `packages/common-cli/src/workflow-outcome.ts` (`classifyReport`).
- Tickets thymianofficial/thymian-workspace#525 and #524.

---

## Status History

| Date       | Status   | Notes                       |
| ---------- | -------- | --------------------------- |
| 2026-12-21 | Accepted | Initial draft (ticket #525) |
