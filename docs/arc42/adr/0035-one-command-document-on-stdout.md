# ADR-0035: Machine-readable output is one Command Document on stdout

| Status   | Date       | Supersedes | Superseded by |
| -------- | ---------- | ---------- | ------------- |
| Accepted | 2026-12-16 | —          | —             |

## Context

Thymian is run by CI pipelines, scripts, IDE integrations and coding agents, not only by people
at a terminal. Each of them needs the result of a command as data. Two features are about to
give them that:

- **`--json` on every command**: the result as JSON on stdout.
- **`--formatter`**: choose per run which Report Files the reporter writes, `json` among them.

Both print or write JSON, so readers will expect the two to agree. What Thymian has today does
not form one contract:

- `--json` exists only on the five `sampler` commands (oclif's `enableJsonFlag`). Each prints
  its own return value, pretty-printed. Nothing defines what the other commands would print.
- Errors under `--json` go through oclif's `toErrorJson`: an `oclif` key carrying the exit code,
  and the error's `ref`, which is attached via `defineProperty`, is dropped. In debug mode the
  causes are printed as further JSON documents on stdout, so stdout can hold more than one.
- The `json` formatter writes `JSON.stringify([report])`: an array holding one Report,
  compact, to `<reportsDir>/<run>/report.json` ([ADR-0022](0022-reports-land-in-per-report-run-directories.md)).
  Every Report File holds exactly one Report, `serve` included, so the array carries nothing.
- Next Steps and Guidance are rendered on stderr; `serve` prints its banner on stdout and runs
  until it is stopped, producing zero or more Reports.

Once scripts parse this output, changing its shape breaks them. As with the report layout in
ADR-0022, the shape needs to be settled once, for every command, before `--json` reaches them.
The project is still on `0.x`, so a break costs little now.

The Report itself, its fields and any version it carries, is the Report Format's business, not
this ADR's. This ADR fixes what the CLI does with it.

## Decision

### 1. One Command Document on stdout, its shape told by the exit code

Under `--json`, stdout holds **exactly one Command Document**, for every command that has
`--json`, and nothing else. There is no envelope. The exit code ([ADR-0015](0015-cli-exit-status-is-severity-independent.md))
says which shape it is:

| Exit     | Command Document                                        |
| -------- | ------------------------------------------------------- |
| `0`, `1` | the command's payload: an object (2, 3) or a Report (2) |
| `2`      | the Error Document (4)                                  |

Every Command Document, the Error Document included, is pretty-printed with a 2-space indent
and a trailing newline.

### 2. `lint`, `test` and `analyze` print what they show; the report commands print the Report

`lint`, `test` and `analyze` print a payload under the rule of (3): **their human output, as
data**. It holds what the terminal shows, and nothing else:

- every Execution the terminal lists, that is every `failed` and `skipped` one, with its rule,
  its status, its severity already resolved, its reason, and its location rendered as the
  terminal renders it (`GET /api/hello -> 200 (*/*)`). A test case carries its name, and its
  steps when it has more than one;
- the findings the terminal renders for it;
- the summary counts per severity.

`passed` and `notApplicable` Executions are left out, as in the terminal
([ADR-0033](0033-the-cli-does-not-list-not-applicable-executions.md)). `--sort-reports-by`
groups the terminal output only; the payload is a flat list in the Report's order. The Report
itself is not printed. A caller that needs it writes a Report File: `--formatter json`.

`report convert` and `report merge` print **the Report**, unwrapped: no envelope, no array,
exactly one per run. A Report is what they produce, so the output is itself a valid Report: it
validates against the Report's published schema and is a direct input to `report merge`.

- A run with findings prints its document and exits `1`. The findings exit does not go through
  the error path.
- The outcome lives only in the exit code. The CLI never adds a field of its own (`outcome`,
  `nextSteps`, …) to a printed Report, so it never differs from a Report File in a way the
  schema can't see.

Rejected:

- **The bare Report from `lint`, `test` and `analyze`.** It is complete, but it is not what the
  command shows. Measured on a `lint` run with one failed Execution: 440 bytes in the terminal,
  41.8 KB as a Report, 84 % of it the descriptions of every rule that ran and 7 % the API's
  format graph. Reading the one failure takes three lookups: the Execution, its severity in the
  rule list, its endpoint by resolving an edge hash in the format graph.
- **Making the Report readable instead** (severity and a location label on each Execution, a
  rule list trimmed to the rules that failed). `report merge`, `report convert` and the
  formatters need everything the Report holds; it stays complete.
- **A separate command deriving the view from a Report**, piped behind `lint --json`: a second
  step for the common case, and `lint --json` would still not be what `lint` shows.

### 3. Every other command prints an object, under a payload rule

Commands that don't print a Report, `lint`, `test` and `analyze` among them, get no enumerated
schema here; each follows this rule:

- **Schema**: the payload is defined in TypeBox, one schema per command, from which the type and
  a JSON Schema are derived and shipped in the npm package.
- **No version of its own.** An incompatible payload change is a breaking change of the CLI, a
  major release. A Command Document is read by the caller of the CLI version that produced it;
  a Report is stored and read later, elsewhere, which is why only the Report may carry a
  version.
- **Always an object** at the top level (`{"rules":[...]}`), never a bare array or primitive.
  Readers ignore unknown fields, so adding a field is not breaking.
- **The same information as the human output, as data.** No field only `--json` has, nothing
  only the human output has. Strings are data (names, paths, messages), never instructions.
- **Side effects are data.** Files written, changed or skipped are listed in the payload
  (`{"wrote":[...],"skipped":[...]}`); the human message about them goes to stderr.
- **No prompts.** A missing input a prompt would supply ends the run with exit `2` and an Error
  Document whose `suggestions` name the flags. Every interactive command must therefore be fully
  drivable by flags.

The five `sampler` payloads stay as they are, except that `sampler init`'s `rootExcludeNote`,
lines of prose, becomes structured data, with its text on stderr.

### 4. An error prints the Error Document, and only it

A run that ends in an error prints:

```json
{
  "error": {
    "name": "…",
    "message": "…",
    "code": "…",
    "ref": "…",
    "suggestions": ["…"]
  }
}
```

`name` and `message` are always present; `code`, `ref` and `suggestions` when the error has
them. The shape is Thymian's own: no `oclif` key, no exit code, never `cause`, `severity` or
`stack`. `ref` is made serialisable.

- **Every error source** uses it: flag-parse failures, oclif `CLIError`s, plain `Error`s and
  `ThymianBaseError`s.
- **Never alongside a payload.** An exit `2` run that does have a (partial) Report prints the
  Error Document only; the partial Report still reaches the Report Files the formatters write.
  Unreachable today, since `tool-error` can't be classified, but this rule covers the day it can.
- **Debug output** (causes, stack traces) goes to stderr, never to stdout.

The error goes to stdout, not stderr, although the human error message belongs on stderr: under
`--json` it is machine-readable output the caller asked for ([clig.dev](https://clig.dev/#the-basics):
"Anything that is machine readable should also go to `stdout`"), and the non-zero exit stops a
pipeline from mistaking it for a payload. On stderr it would need a rule for finding it among
the warnings, Guidance and Next Steps that also go there.

### 5. `--json` changes stdout only

- The human rendering of the result is dropped, not moved to stderr.
- stderr keeps what it carries without `--json`: logger warnings, Guidance, Next Steps, the
  feedback tip, one `Report File: <path>` line per written file.
- Everything else a run does, it still does: the configured formatters write their Report Files,
  other output flags keep working (`rules list --to-csv out.csv --json` writes the file and
  prints the payload). `--json` and `--formatter json` combine.

### 6. Next Steps are never inside a Command Document

No Command Document carries Next Steps: no `nextSteps` field, no envelope, for any command.
Under `--json` they keep their human rendering on stderr, silenced by `--no-guidance` as
without `--json`; `--no-guidance` therefore never changes stdout. Their machine-readable source
is `thymian next --json`, whose payload _is_ the Next Steps as structured data. Nothing that
prints a suggestion for an agent writes to stdout under `--json` either.

A command may put **its own steps** ahead of the Journey's, in the same Next Steps list on
stderr: what is left to do after it, such as the install `thymian init` suggests. They are its
result, not Next Steps of the Journey, so the Next Steps cap applies only to the Journey's part
and never cuts them. Under `--json` they are part of the command's payload as well (`init`'s
`suggestions`), since the payload holds what the human output shows (3).

### 7. The `json` Report File is the bare Report

The `json` formatter writes **the bare Report**, serialised as a Command Document:
pretty-printed, 2-space indent, trailing newline. It is byte-identical to what `report convert
--json` and `report merge --json` print for the same Report.

The `[Report]` files written so far stay readable: the `thymian:` input of `report merge` and
`report convert` keeps accepting them, permanently and without a warning. The change of shape
is announced as a breaking change in the release notes; no version field is added for it.

### 8. `serve` has no Command Document

`serve` is the one command without `--json`. It runs until stopped and produces zero or more
Reports, so it can't print exactly one Command Document, and that rule stays absolute.
`thymian serve --json` prints an Error Document and exits `2`, so every caller that passes
`--json` still gets a parseable document; its `suggestions` name the two machine-readable
channels `serve` already has:

- the **websocket proxy**, which streams Reports while the session runs, and
- **`--formatter json`**, which writes one Report File per Report, each announced on stderr.

Rejected:

- **An NDJSON stream** on stdout: no consumer needs it today, and it would be a second stdout
  format beside the pretty one-shot documents.
- **One document at the end**: it needs an array or an envelope, and prints nothing when the
  session crashes.

A stream mode can be added later, behind its own flag, without breaking anything.

## Consequences

**Positive:**

- One rule for every reader: parse stdout as one JSON document, branch on the exit code.
- `lint`, `test` and `analyze` under `--json` say what they say in the terminal, small enough
  to read in one step, by a script or an agent.
- The Report `report convert` and `report merge` print and the `json` Report File are the same
  bytes, so whatever reads one reads the other, and both feed `report merge`.
- Reports stay valid against their own schema; nothing CLI-specific leaks into them.
- Every interactive command becomes scriptable, because `--json` forbids prompts.
- A machine reader never has to separate data from warnings or advice: those are only on
  stderr.

**Negative:**

- **Breaking:** the `json` Report File changes from a compact `[Report]` to a pretty bare
  Report. Anyone parsing it themselves (`jq '.[0]'`) has to adapt.
- **Breaking:** error output under `--json` loses oclif's shape (`oclif.exit`), and debug causes
  leave stdout. Affects the `sampler` commands, the only ones with `--json` today.
- `lint`, `test` and `analyze` under `--json` don't print the Report. Who needs it, for
  `report merge` or for a rule's full description, has to write the Report File as well
  (`--formatter json`), and `lint --json` is no input to `report merge`.
- Two shapes come out of Report-producing work: the result payload of `lint`, `test` and
  `analyze`, and the Report of `report convert` and `report merge`. Each needs its own schema.
- The outcome is in the exit code only, so a reader that drops the exit code (some CI steps
  capture output alone) can't tell a clean run from one with findings without inspecting the
  Report.
- Every command needs a TypeBox schema for its payload and a flag for every input it prompts
  for today (`request`, `feedback`, `generate config`, `generate rule`).
- Pretty-printing makes large Reports larger on stdout and on disk.
- `serve` is the one command `--json` doesn't fit, and its help has to say so.

**Neutral:**

- Exit codes are unchanged; this ADR only reads them ([ADR-0015](0015-cli-exit-status-is-severity-independent.md)).
- The Report File layout of [ADR-0022](0022-reports-land-in-per-report-run-directories.md)
  stays: `<reportsDir>/<run>/report.json`. Only the file's content changes.
- Whether the Report carries a format version is left to the Report Format.
- An NDJSON stream for `serve` and a `--formatter none` remain open and non-breaking.
- The paths of the Report Files a run wrote are not yet in the payload of `lint`, `test` and
  `analyze`, nor on stderr (5): the command does not learn them today. Adding them is not
  breaking.

## Related

- [Quality Requirement 10.2.4](../10-quality-requirements.md#102-quality-scenarios): Interoperability — other tools integrate Thymian through one documented JSON contract.
- [Quality Requirement 10.2.1](../10-quality-requirements.md#102-quality-scenarios): Learnability — stdout for data, stderr for messages, exit code for the outcome, as in other CLIs.
- [ADR-0015](0015-cli-exit-status-is-severity-independent.md): the exit codes that tell a payload from an Error Document.
- [ADR-0020](0020-report-inputs-are-cli-only-for-merge-and-diff.md): `report merge`, which reads the Report `report convert --json` and `report merge --json` print and Report Files alike.
- [ADR-0022](0022-reports-land-in-per-report-run-directories.md): where Report Files land; this ADR fixes what the `json` one holds.
- [ADR-0033](0033-the-cli-does-not-list-not-applicable-executions.md): which Executions the terminal lists, and therefore the payload of `lint`, `test` and `analyze`.
- [clig.dev, _The Basics_](https://clig.dev/#the-basics): machine-readable output on stdout.

---

## Status History

| Date       | Status   | Notes                                                               |
| ---------- | -------- | ------------------------------------------------------------------- |
| 2026-12-16 | Proposed | Initial draft (ticket #883)                                         |
| 2026-12-16 | Accepted | Implemented: `--json` and the Error Document on both base commands  |
| 2026-12-18 | Accepted | Amended: a command's own steps ahead of the Journey's (ticket #904) |
