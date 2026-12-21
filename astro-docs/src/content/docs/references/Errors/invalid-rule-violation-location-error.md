---
title: 'InvalidRuleViolationLocationError'
---

## The Cause

A rule reported a violation with a location that references a non-existent element in the Thymian format. This typically indicates a bug in the rule implementation.

The location can reference either:

- A node (HTTP request or response) via its ID
- An edge (HTTP transaction) via its ID

This is usually caused by:

- The rule using an incorrect element ID
- The format being modified after the rule collected the element ID
- A bug in the rule implementation

It is also raised when a rule returns a group location (`elementType: 'group'`) itself, or a copy of one. Only a validation context makes a group location: a grouped rule that finds the whole group at fault returns the group key as its location.

It does not end the run: the rule's result is reported as an `errored` execution of that rule,
located `outside any transaction`, and every other rule still runs. See
[A rule errored](/references/errors/rule-errored/).

## The Solution

If you're developing a rule, ensure you're using valid element IDs from the current format state, and return the group key rather than a group location. If you're a user encountering this error, turn the rule off under `rules:` and report it as a bug with `thymian feedback`.
