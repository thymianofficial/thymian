# ADR-0034: The Journey is one data module, reached through a hook

| Status   | Date       | Supersedes | Superseded by |
| -------- | ---------- | ---------- | ------------- |
| Accepted | 2026-12-11 | —          | —             |

## Context

Nothing in Thymian describes the path through the CLI. Root help lists the commands
alphabetically, the `--guidance` channel carries two messages, and the docs describe `lint`,
`test` and `analyze` on separate pages. So no command can point to the next one, a
`thymian next` command has nothing to answer from, and the docs cannot draw the path or order
their tutorials by it.

Several consumers need the same answer to "what can follow this?":

- the Next Steps a command prints when it ends
- `thymian next`, which answers it when no command has just run
- help's links to tutorials
- the diagram in the docs, and the order of the docs' Tutorials group

Some of these run in the CLI process, some in the docs build. The answer depends on how the
command ended, which only the ending process knows, and on what is true of the project, which a
fresh process can check without evaluating the API. Commands come from several packages:
`thymian` itself, and plugins such as `plugin-sampler`.

## Decision

We will define the **Journey** as one central data module in `packages/thymian`
(`src/journey/journey.ts`): five fixed, ordered Phases (_Set up_, _Evaluate_, _Understand_,
_Tailor_, _Report_), every Step, the sampler's included, and every Next Step from a Step or
from Start. It exports typed, plain data and no functions, so the CLI imports it and the docs
build serialises it.

- **The condition language is closed.** A condition is a list of atoms that must all hold. An
  atom is an Outcome of the source, or a Fact, which may be negated. There is no _or_; an
  alternative is a second Next Step. Every condition can then be drawn as an edge label. The
  types refuse a Fact without an evaluator, an Outcome that does not fit the source's kind,
  and an Outcome on a Next Step from Start.
- **Every Fact has one evaluator in `thymian`.** The evaluator map is typed by the Fact names.
  One query answers which Next Steps apply. It drops those to a command that is not loaded,
  evaluates a Fact only when a remaining candidate needs it and at most once, and sorts the
  rest by Phase, then Step.
- **Every command signals its end through the custom oclif hook `thymian.next-steps`.** Both
  base classes in `common-cli`, `BaseCliRunCommand` and `ThymianBaseCommand`, emit it from an
  override of oclif's `finally()`, with `{ commandId, outcome, flags }`. `flags` holds only the
  flags the user passed. `common-cli` owns the signal, the payload type and the Outcome values,
  and knows no Step. `thymian` registers the listener, which runs the query and returns the
  applicable Next Steps.
- **The emit never changes a command's exit code, error or output.** A failing listener is
  logged at debug level.
- The docs build reads the Journey through a generate target of `thymian`, like the schema
  docs.

The alternatives were rejected:

- **Plugin-contributed fragments in each `package.json`.** Decided on 2026-11-20 and reversed
  on 2026-11-27. Plugins are versioned and loaded on their own, so the graph would be assembled
  at runtime from pieces no one reviews together. Its edges cross package boundaries (a clean
  `lint` leads to `sampler init`), which a fragment cannot own. The docs build would have to
  load every plugin to draw it.
- **Static fields on the command classes.** They scatter the graph over every command file,
  and the docs build would have to import every command to read them.
- **A `postrun` hook.** oclif skips it when a command throws, and a failed run is exactly when a
  Next Step helps most. The `execute()` wrapper in `common-cli/src/oclif.ts` would not see the
  command instance, so it knows neither the Outcome nor the parsed flags.

## Consequences

**Positive:**

- The path through the CLI changes in exactly one place, and every consumer follows.
- The docs draw the diagram and order the tutorials from the same data the CLI uses.
- A tested property holds the graph together: no dangling edge, every Step in one Phase, every
  Command Step a command that `thymian` or a Thymian plugin defines.

**Negative:**

- A plugin cannot add a Step. A third-party command that extends a base class emits the hook
  and gets an empty answer.
- A new Fact or Phase is a change in `thymian`, and a renamed command must be renamed in the
  Journey too. The well-formedness test catches the latter.
- Every command runs the listener when it ends. The query reads the file system only for the
  Facts a remaining candidate needs, and never evaluates the API.

**Neutral:**

- `thymian feedback` is the one Next Step target that is not a Step: Start leads to it after a
  recent error. It has no Phase and comes after every Step.
- Existing uses of _workflow_ in code and docs are not renamed.

## Related

- [ADR-0015](0015-cli-exit-status-is-severity-independent.md): the exit codes the Outcome is
  derived from.
- [`GLOSSARY.md`](../../../GLOSSARY.md#journey): Journey, Step, Command Step, Manual Step, Next
  Step, Phase, Fact, Outcome, Start, Guidance.

---

## Status History

| Date       | Status   | Notes         |
| ---------- | -------- | ------------- |
| 2026-12-11 | Accepted | Initial draft |
