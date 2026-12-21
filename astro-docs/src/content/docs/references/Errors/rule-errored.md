---
title: 'A rule errored'
---

## The Cause

A rule broke while judging: it threw an error. That is a bug in the rule, or in
Thymian, and says nothing about your API, so it is never reported as a
violation. `thymian lint`, `thymian test` and `thymian analyze` report it as an
execution with the status `errored`, and go on:

- every other rule still runs and reports its results;
- where the rule broke while judging one transaction, it still judges its other
  transactions, and the errored execution names the transaction it broke on;
- where it broke outside any one transaction, the errored execution is located
  `outside any transaction`.

The execution shows the error's name and message:

```
GET /videos -> 206
  ⊗  errored: RangeError: bytes=0- is out of range
     › rfc9110/some-rule
```

The summary counts errored executions (`3 errored`), and a guidance line names
the rules that broke. The stack trace is not part of the report; run with
`--debug` to see it.

In `thymian test`, the test case a rule broke in is `errored`. This includes a
`.transactions()` callback or an `expectForTransactions` check that throws
something other than an assertion, and a step `singleStepForTransaction` cannot
resolve. A deliberate skip, a request that cannot be built
([RequestSerializationError](/references/errors/request-serialization-error/))
and a hook's fail verdict keep their statuses.

## Exit code

A run with an errored execution exits with code `2`, "Thymian could not finish
judging", even when it also found violations. Exit code `1` keeps meaning that
your API broke a rule you configured. The report is written and rendered before
the run exits.

Before, the first rule that threw ended the whole run with exit code `2` and no
report. In `thymian test`, a rule that broke inside a test case was reported
`skipped` instead, which never failed a run: **such a `thymian test` run used to
exit `0`, and now exits `2`.**

## The Solution

To run without the broken rule until it is fixed, turn it off in your
configuration:

```yaml
rules:
  rfc9110/some-rule: off
```

Then report the bug: run `thymian feedback`, which files the error of the first
rule that broke, with its stack trace, and with every value you passed as a flag
redacted.

If you are developing the rule, the `errored` execution tells you the
transaction to reproduce it with. `createRuleTester` in `@thymian/rules-testing`
does not report a broken rule `errored`: `runLint`, `runAnalyze` and `runTest`
reject with the error, so the rule's test fails.
