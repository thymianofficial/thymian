# 9. Architectural Decisions

This chapter documents the significant architectural decisions made for Thymian. Each decision is recorded as an Architecture Decision Record (ADR) following the [Michael Nygard template](https://github.com/joelparkerhenderson/architecture-decision-record/tree/main/locales/en/templates/decision-record-template-by-michael-nygard).

> **For Copilot/Agents:** Use the [ADR management skill](../../.github/skills/adr-management/SKILL.md) to create, update, or manage ADRs.

## ADR Index

| ADR                                                                               | Title                                                                     | Status   | Date       | Related Quality Requirements                                                                                           |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------- | ---------- | ---------------------------------------------------------------------------------------------------------------------- |
| [ADR-0001](adr/0001-core-features-as-plugins.md)                                  | Core features are plugins                                                 | Accepted | 2024-11-07 | [10.2.2](10-quality-requirements.md#102-quality-scenarios), [10.2.3](10-quality-requirements.md#102-quality-scenarios) |
| [ADR-0002](adr/0002-communication-as-plugin.md)                                   | Communication as a plugin                                                 | Proposed | 2024-11-07 | [10.2.4](10-quality-requirements.md#102-quality-scenarios)                                                             |
| [ADR-0003](adr/0003-plugins-allow-streaming.md)                                   | Plugins should allow for streaming                                        | Proposed | 2024-11-07 | [10.2.1](10-quality-requirements.md#102-quality-scenarios), [10.2.2](10-quality-requirements.md#102-quality-scenarios) |
| [ADR-0004](adr/0004-plugins-run-isolated.md)                                      | Plugins should run isolated                                               | Proposed | 2024-11-07 | [10.2.3](10-quality-requirements.md#102-quality-scenarios)                                                             |
| [ADR-0005](adr/0005-tags-over-source-version-bumps.md)                            | Use git tags for release versions                                         | Accepted | 2026-01-31 | —                                                                                                                      |
| [ADR-0006](adr/0006-e2e-test-infrastructure-decisions.md)                         | E2E test infrastructure decisions                                         | Accepted | 2026-03-31 | [10.1](10-quality-requirements.md#101-quality-requirements-overview): Reliability                                      |
| [ADR-0007](adr/0007-core-owns-validation-entrypoints-plugins-own-execution.md)    | Core owns validation entrypoints, plugins own validation execution        | Accepted | 2026-03-27 | —                                                                                                                      |
| [ADR-0008](adr/0008-package-naming-conventions.md)                                | Package naming conventions (`plugin-*`, `rules-*`, `common-*`)            | Accepted | 2026-04-09 | —                                                                                                                      |
| [ADR-0009](adr/0009-rule-system-as-core-concern.md)                               | Rule system as a core concern                                             | Accepted | 2026-04-09 | —                                                                                                                      |
| [ADR-0010](adr/0010-core-owned-infrastructure-actions.md)                         | Core-owned infrastructure actions                                         | Accepted | 2026-04-09 | —                                                                                                                      |
| [ADR-0011](adr/0011-action-naming-conventions.md)                                 | Action naming conventions (`core.<domain>.<verb>`)                        | Accepted | 2026-04-09 | —                                                                                                                      |
| [ADR-0012](adr/0012-http-test-framework-absorption-into-core.md)                  | HTTP test framework absorption into core                                  | Accepted | 2026-04-09 | —                                                                                                                      |
| [ADR-0013](adr/0013-thymian-format-must-not-contain-circular-references.md)       | Thymian format must not contain circular references                       | Proposed | 2026-05-04 | [10.2.3](10-quality-requirements.md#102-quality-scenarios)                                                             |
| [ADR-0014](adr/0014-rule-results-carry-violations-and-findings.md)                | Rule results carry violations and findings via a single `RuleFnResult`    | Accepted | 2026-06-18 | —                                                                                                                      |
| [ADR-0015](adr/0015-cli-exit-status-is-severity-independent.md)                   | CLI exit status is severity-independent                                   | Accepted | 2026-07-07 | —                                                                                                                      |
| [ADR-0016](adr/0016-two-stage-report-actions.md)                                  | Two-stage report actions under `thymian report`                           | Accepted | 2026-07-30 | [10.2.1](10-quality-requirements.md#102-quality-scenarios), [10.2.3](10-quality-requirements.md#102-quality-scenarios) |
| [ADR-0017](adr/0017-typed-input-arguments.md)                                     | Typed input arguments (`<type>:<location>`)                               | Accepted | 2026-07-30 | [10.2.1](10-quality-requirements.md#102-quality-scenarios), [10.2.3](10-quality-requirements.md#102-quality-scenarios) |
| [ADR-0018](adr/0018-recommended-rule-configuration-profiles.md)                   | Recommended rule-configuration profiles on RuleSet                        | Accepted | 2026-08-03 | —                                                                                                                      |
| [ADR-0019](adr/0019-virtual-samples-and-selector-anchored-hooks.md)               | Virtual samples with a committed type surface and selector-anchored hooks | Accepted | 2026-08-16 | [10.2.1](10-quality-requirements.md#102-quality-scenarios), [10.2.3](10-quality-requirements.md#102-quality-scenarios) |
| [ADR-0020](adr/0020-report-inputs-are-cli-only-for-merge-and-diff.md)             | Report inputs are CLI-only for `report merge` and `report diff`           | Accepted | 2026-08-24 | —                                                                                                                      |
| [ADR-0021](adr/0021-http-security-rule-sets.md)                                   | Adding a rule set: package per source, concern tags, executability gate   | Accepted | 2026-09-10 | [10.1](10-quality-requirements.md#101-quality-requirements-overview): Reliability                                      |
| [ADR-0022](adr/0022-reports-land-in-per-report-run-directories.md)                | One run directory per report under a plugin-level `reportsDir`            | Accepted | 2026-09-23 | —                                                                                                                      |
| [ADR-0023](adr/0023-selector-is-the-transaction-label.md)                         | The Selector is the transaction label, application-wide                   | Accepted | 2026-09-04 | [10.2.1](10-quality-requirements.md#102-quality-scenarios)                                                             |
| [ADR-0024](adr/0024-a-per-transaction-problem-must-not-end-the-run.md)            | A per-transaction problem must not end the run                            | Accepted | 2026-09-04 | [10.2.1](10-quality-requirements.md#102-quality-scenarios)                                                             |
| [ADR-0025](adr/0025-applicability-and-violation-condition.md)                     | Rule validation calls name applicability and violation condition          | Accepted | 2026-09-24 | —                                                                                                                      |
| [ADR-0026](adr/0026-rules-are-tested-through-each-contexts-real-engine.md)        | Rules are tested through each context's real engine                       | Accepted | 2026-11-13 | [10.1](10-quality-requirements.md#101-quality-requirements-overview): Reliability                                      |
| [ADR-0027](adr/0027-default-is-a-response-node-and-matching-is-staged.md)         | `default` is a response node; matching resolves the operation first       | Accepted | 2026-11-16 | —                                                                                                                      |
| [ADR-0028](adr/0028-rule-context-calls-judge-the-live-status.md)                  | Rule-context calls judge the response the server actually sent            | Accepted | 2026-11-18 | —                                                                                                                      |
| [ADR-0029](adr/0029-capture-gaps-are-marked-on-the-captured-message.md)           | Capture Gaps are marked on the captured message; rules ask per field      | Accepted | 2026-11-16 | —                                                                                                                      |
| [ADR-0030](adr/0030-a-rule-that-applies-to-nothing-is-reported-not-applicable.md) | A rule that applies to nothing is reported `notApplicable`                | Accepted | 2026-11-23 | —                                                                                                                      |
| [ADR-0031](adr/0031-a-hook-fail-verdict-is-a-violation-in-test.md)                | A hook's fail verdict is a violation in `Test`                            | Accepted | 2026-11-27 | —                                                                                                                      |
| [ADR-0032](adr/0032-the-cli-does-not-list-not-applicable-executions.md)           | The CLI does not list `notApplicable` executions                          | Accepted | 2026-11-30 | —                                                                                                                      |

## Creating New ADRs

To create a new ADR:

1. Copy the [ADR template](adr/ADR-TEMPLATE.md)
2. Use the next available 4-digit number (e.g., `0005-short-title.md`)
3. Fill in all sections, including cross-references to relevant quality requirements
4. Add the new ADR to the index table above
5. Update [Chapter 10 (Quality Requirements)](10-quality-requirements.md) with a back-reference if applicable

### Status Values

- **Proposed**: Under discussion, not yet accepted
- **Accepted**: Decision has been made and is in effect
- **Deprecated**: No longer recommended, but not replaced
- **Superseded**: Replaced by another ADR (must link to successor)
