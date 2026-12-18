# Thymian

The context for `thymian`, the core HTTP conformance and API governance tool. It extends the
Thymian workspace glossary and does not redefine anything in it. The
terms below are only what this project adds on top.

Package-internal vocabulary belongs one level further down, in the relevant
`packages/<pkg>/GLOSSARY.md`: the event bus and emitter mechanics, action naming, the
rule-authoring API types, and the internals of the report model. What stays here is what a
user of the tool or a contributor across packages has to name.

## Language

Two labels appear under a term: `_Avoid_` lists words not to use, and `_In code_` records the
names the code itself uses for the same concept.

### Validation contexts

The three `Validation Context`s the workspace glossary names. Each is a CLI command, and each
carries a different name in the rule system than in the report model.

**Lint**:
The `Validation Context` that reads an `API Specification` alone and makes no HTTP request.
Drives `thymian lint`.
_In code_: `RuleType`/`mode` value `'static'`, rule function `lintRule`, rule context
`LintContext`, report `runType` `'lint'`.

**Test**:
The `Validation Context` that exercises an API's live endpoints, sending requests and checking
the responses against the `Thymian Format`. Drives `thymian test`.
_In code_: `RuleType`/`mode` value `'test'`, rule function `testRule`, rule context
`TestContext`, report `runType` `'test'`.

**Analyze**:
The `Validation Context` that evaluates recorded traffic after the fact, making no request of
its own. Drives `thymian analyze`.
_In code_: `RuleType`/`mode` value `'analytics'`, rule function `analyzeRule`, rule context
`AnalyzeContext`, report `runType` `'analyze'`.

`packages/core/src/rules/rule-execution-invariant.ts` holds the authoritative mapping, as
`ruleFnPropertyByType`. `RuleType` carries a fourth value, `'informational'`, which is not a
validation context — it is excluded from `ExecutableRuleType` and runs no rule function.

The two vocabularies are not reconciled: the report model uses this glossary's words, the rule
system does not, and the workspace glossary lists `mode` and `run type` under _Avoid_ though
both are type names in core. Renaming `RuleType` would break every rule package, so reconciling
them is an ADR, not a glossary edit. Until then, prefer `lint`/`test`/`analyze` in prose and
leave the code's own names alone.

### Extensibility

**Plugin**:
The unit of extensibility. Nearly all Thymian functionality is delivered as a plugin,
including the built-in capabilities; the framework itself only orchestrates them.
_Avoid_: extension, module, addon

**Proxy Plugin**:
A plugin that runs inside the Thymian process and forwards events and actions to plugins
outside it. Core never learns whether an event came from a local plugin or a remote one, which
is what keeps remote plugins out of the core contract. `websocket-proxy` is the built-in one.
_Avoid_: bridge, connector, adapter

**Remote Plugin**:
A plugin that runs outside the Thymian process and reaches it through a proxy plugin, letting
plugins be written in any language.

### The format

**Thymian Format**:
The protocol-agnostic intermediate representation of an `API Specification`: a graph of
request and response nodes joined by transaction edges, which every validation plugin reads
instead of the source document. Loaded by a plugin, and tree-serializable by contract.
_Avoid_: report format, report model, AST

**Transaction**:
A request paired with the response it expects — one edge in the `Thymian Format` graph, and
the unit that rules, samples, and selectors all address.
_Avoid_: interaction, exchange, call

**Undocumented Response**:
A recorded response to a request whose `Operation` the `API Specification` declares, matching
none of that operation's `Transaction`s by status and media type. Not the same as an unknown
operation, for which no `Transaction` can be looked up at all.
_Avoid_: unknown response, unmatched response, missing response

**Range-Derived Response**:
A response the `API Specification` documents only through a status code range such as `5XX`,
not under its own code; in the `Thymian Format`, one response node per code in the range. A
code documented explicitly takes precedence over the range.
_Avoid_: implicit response (collides with the implicit HEAD), generic response (sounds like
`default`)

### Recorded traffic

**Trace**:
The recorded transactions one request caused, one per hop it crossed, ordered from the client
inward. A hop is one segment between two adjacent participants, as in the workspace's
`First-Hop Traffic`; a trace of one hop is a single recorded exchange.
_In code_: `CapturedTrace`. Note that `ForwardingHop` in `rules-rfc-9110` names a _pair_ of
adjacent hops around one forwarding participant, not one hop.
_Avoid_: leg, chain

### Rules and configuration

**Rule Set**:
A named group of rules, consumed as a unit by a plugin or a configuration, and distributable
as a package so it can be shared across projects, teams, and the wider community. May ship
`Profile`s alongside its rules.

**Rule Tag**:
A closed, two-level `category:member` classification of what a rule is _about_ —
`security`/`privacy` today — orthogonal to a `Rule Set`'s own topic organization (a directory,
a chapter). Owned by core and exhaustive at both levels: adding a member is a union widening,
not a config value. A tag on a rule is fully qualified and terminal; a _pattern_ matching
against tags may be partial (a bare category, or a future third level), which is why the two
are distinct types over the same string space.
_In code_: `RuleTag`, narrows the builder's `.tags()` (`packages/core/src/rules/rule-tags.ts`).

**Impossibility Reason**:
The closed vocabulary of _why_ a rule, or one context of an otherwise-executable rule,
asserts nothing. Two tiers: a **world-claim**, whole-rule and permanent, which is what makes
a rule `informational`; and a **per-context claim**, recorded in a coverage record, which
does not affect what the rule executes. `tool-limitation` is the only code in both tiers —
the one claim about Thymian's own implementation rather than about the world — and it must
cite a tracker issue, so a fixable gap cannot be written off forever by omission. Owned by
core with the same closure discipline as `Rule Tag`: adding a code is a union widening.
_In code_: `WorldReason` (tier 1, narrows `.type('informational', reason, note)`) and
`ContextReason` (tier 2), both in `packages/core/src/rules/rule-impossibility.ts`.

**Source**:
The external document — an RFC, a W3C specification, a working draft — a spec `Rule Set`
package derives its rules from and is measured against. Carried by the package itself (its
`url`, its `Coverage Record`'s revision), never asserted by an individual rule: a rule's own
`.url()` says where it is _explained_, not proof of where it _came from_. A self-referential
`Rule Set` — one that checks traffic against its own specification rather than an external
document — has no `Source` and carries no `Coverage Record`.
_Avoid_: spec, document, provenance (provenance is the _role_ a `Source` plays for a package,
not a synonym for the document itself)

**Source Unit**:
The smallest thing a `Rule Set`'s `Source` can be held to have covered — a normative
statement, a section, an ABNF production. Chosen per source and declared with its counting
rule, because sources differ in what they enumerate. Rules map to source units many-to-many.
_Avoid_: requirement, statement, clause

**Denominator**:
The count of source units a `Rule Set` is measured against, together with the counting rule
and source revision that produced it. A rule set may have no denominator; it may not have an
undeclared one.

**Coverage Record**:
A `Rule Set`'s account of itself — its `Denominator`, which `Source Unit`s its rules cover,
and for each rule what it can and cannot observe in each `Validation Context`, with a reason
wherever it cannot. Authored per rule, not per source unit: a rule's entry carries what it
covers, a declared-type-and-severity stamp, and a cell only for a context it does not
declare, or to mark a declared one heuristic — a declared context defaults to observable.
_In code_: `CoverageRecord`, `defineCoverage`, `packages/core/src/rules/rule-coverage.ts`.
_Avoid_: roadmap, manifest

**Applicability**:
Which `Transaction`s a rule speaks about — "responses with status 405". Asked of whatever the
`Validation Context` observes: the specification in `Lint`, the recorded pair in `Analyze`,
and in `Test` twice — of the specification to choose what to send, then of the pair that came
back, so a rule for 405 responses stays silent when the server answers 204. A transaction
outside a rule's applicability is never a violation of it, and a rule whose applicability
accepts nothing is `Not Applicable`.
_In code_: `appliesTo`.
_Avoid_: filter, candidate set, selection

**Violation Condition**:
What is wrong with an applicable `Transaction` — "no `Allow` header". Evaluated only against
transactions inside the rule's `Applicability`, and against the same observation. A fact only
live traffic carries, such as a `Content-Length` header, belongs here: in the
applicability it would also be asked of a specification, which cannot answer it.
_In code_: `violatedWhen`.
_Avoid_: check, assertion, validation

**Status Drift**:
A live response in `Test` whose status code differs from the one the specification declares
for the `Transaction` it was sent for, while the pair stays inside the rule's `Applicability`
and is judged. Reported as an informational finding, never a violation and never a skip.
_Avoid_: status mismatch

**Fixture**:
The proof that a rule's declared `Validation Context` really observes what the rule asserts:
for one rule in one context, an input it must flag, one it must pass, and — where the rule can
meet an input it cannot decide — one it must skip, each evaluated by that context's own engine.
A spec `Rule Set` carries one per rule per declared context, with no exemptions; that
requirement is the _fixture bar_.
_In code_: `RuleFixtures`, one `*.fixtures.ts` module beside each rule file.
_Avoid_: sample, example, test case (a `Sample` is test data Thymian derives for the user's own
API; a fixture is test data a rule author writes for a rule)

**Convention Rule**:
A rule that asserts an obligation no `Source` imposes, over a mechanism a `Source` defines —
send HSTS at all, mark a session cookie `HttpOnly`. Lives in its source's own package, never
a package of its own. Ships `.severity('off')` with a real executable `.type()`, which is
what tells it apart from an `informational` rule; a shipped `Profile` may promote it.

**Media Type**:
The bare, lowercased `type/subtype` of a message's `Content-Type` (or of an OpenAPI `content`
key), with parameters such as `charset` removed. Empty when there is no usable value: missing,
or not a single `type/subtype`. This is what a rule sees on the common response in `lint`,
`test` and `analyze`.
_Avoid_: content type, MIME type
_In code_: `mediaType` on `CommonHttpResponse`

**Profile**:
A named set of rule-configuration overrides that a rule set ships with its rules, so adopting
a curated configuration is one line of `Config` rather than a pasted block. An exception list
scoped to its own rule set: it names only the rules that deviate from shipped defaults, and
the user's `Config` still wins over it.
_Avoid_: preset, variant, flavour

**Promotion**:
A `Profile` entry that sets a rule above the severity the rule ships at — a `Convention Rule`
turned on from `off`, or a `SHOULD` promoted from its keyword's `warn` to `error`. Lowering a
rule, or overriding only its contexts, is not a promotion.
_Avoid_: raise, escalation

**Config**:
The declarative file that selects the API specification, rules, and plugins for a run.
Optional; Thymian runs without one.

A rule's `Validation Context`s are not fixed by the rule that declares them: `rules.<id>.type`
in a `Config`, or in a `Profile`, replaces them outright rather than merging into them. That is
how a rule shipped for `lint` is narrowed to `analyze` and `test`, and how naming
`informational` alone retires a rule from executing while keeping it documented. A context
whose rule function the rule does not define is rejected when rules load, so the override
cannot silently register a rule that never runs.

**Discovery**:
A file or tool in the project that `init` found and that a plugin can put to use: an API
description, a HAR file, a Spectral ruleset.
_Avoid_: finding (what a rule attaches to an Execution), detection, match

### Sampling

The vocabulary of authoring hooks — `Hook`, `Transaction Filter`, `Path Glob`, `Seed`
and `Outcome` — lives one level down, in
[`packages/plugin-sampler/GLOSSARY.md`](./packages/plugin-sampler/GLOSSARY.md). What stays
here is what the rest of the tool names too.

**Sample**:
Test data for one `Transaction`, derived as a deterministic in-memory projection of the
`Thymian Format`. Virtual: nothing is written to disk as canonical state, so a sample cannot
drift from the specification it came from.
_Avoid_: fixture, mock, stub

**Selector**:
The address of exactly one `Transaction`, qualified by method, path, status — or the literal
`default`, for a response the specification declares as its default — and the media types the
request and response nodes _declare_; a declared media type earns its part whether or not a
body exists. Fully qualified by construction, so adding a status code or a media type
to the specification cannot silently change what an existing selector points at. Rendering is
total and injective: a path or media type that would collide with the grammar is quoted, never
rejected — a quote fences the value rather than substituting characters inside it, so two
distinct declarations can never render one selector.
Also the only spelling of a `Transaction` anywhere Thymian writes one — terminal lines,
reports, error messages — so any printed transaction other than a `default` one can be pasted
back as a hook target. A label naming only a request or only a response uses the selector
grammar's corresponding half.
_Avoid_: pattern, matcher

**Operation**:
What a `Selector`'s request half names: a method, a path, and the media type the request
declares. Every `Transaction` sharing it is one response that operation declares, which is
why a `Seed` addressed at one of them may be answered by another. Narrower than OpenAPI's
operation, which is method and path alone — two request media types on one path are two
operations here, because they are two different requests to send. Note that the generated
`Endpoints` map is keyed by `Selector`, so it is a map of transactions and not of
operations; the operations are the keys of `Responses`.
_Avoid_: route

### Reporting

**Report Format**:
The concrete shape of a Thymian report — this project's implementation of the workspace's
`Unified Report Format`, and the contract another tool's output is converted into.

**Execution**:
One rule evaluated at one location, carrying a status — `passed`, `failed`, `skipped` or
`notApplicable` — and its findings. A `Run` is a flat list of executions.
_Avoid_: result, check, test run

**Not Applicable**:
The status of an `Execution` whose rule's `Applicability` accepted nothing it observed: so the
rule judged nothing, as opposed to `skipped`, where it had something to judge and could not.
In `Test` this includes a request whose live response the applicability rejects, though the
specification placed the transaction inside it. Never a failure, and never silent: a rule that
applied to nothing in a run is reported as not applicable rather than left out of the report.
_In code_: `notApplicable`, in `ExecutionStatus` and in `rules-testing`.
_Avoid_: n/a, inapplicable, vacuous pass, ignored

**Skipped**:
The status of an `Execution` whose rule had something to judge and could not: a precondition
never held, the request could not be built as described, a hook skipped it, or the rule itself
broke. Never a failure. A hook that declares the response wrong produces a failed execution,
never a skipped one.
_Avoid_: ignored, errored, could not run

**Finding**:
This project's concrete `Governance Signal`: what a rule attaches to an `Execution`. Carried
whether the rule passed or not, so a pass that still has something to report is not discarded.
_Avoid_: message, note, diagnostic

**Severity**:
How loudly a failure is labelled — `error`, `warn`, `hint`, `info` — resolved per failed
`Execution` for display and for the report's summary counts. Presentational only: it does not
decide whether a run passed, and a `hint` violation fails a run exactly as an `error` does.
A rule also ships at a severity, ordered `off` < `hint` < `warn` < `error`, where _above_
means more severe. A run's `ruleSeverity` floor compares it in that order to decide whether
the rule loads at all; a `Promotion` sets a rule above it within a `Profile`.
_Avoid_: level, priority, importance

**Command Document**:
The single JSON document a command prints on stdout when asked for machine-readable output.
For `report convert` and `report merge` it is the Report they produce, unwrapped; for any other
command, `lint`, `test` and `analyze` included, a JSON object holding as data what the command
shows and what it changed; for a run that ends in an error, it is the `Error Document`.
_Avoid_: JSON result, JSON output

**Error Document**:
The `Command Document` of a run that ended in an error: the error alone, never alongside a
payload.
_Avoid_: error JSON, error output

**Report File**:
A Report a formatter writes to disk for a run, kept beside the run rather than printed.
_Avoid_: JSON report, report output

### Journey

The vocabulary of the path through the CLI. One module in `packages/thymian` defines it, as
plain data: `src/journey/journey.ts`
([ADR-0034](docs/arc42/adr/0034-the-journey-is-one-data-module-reached-through-a-hook.md)).

**Journey**:
The graph of `Step`s a user takes with the CLI, grouped into `Phase`s, and the `Next Step`s
that can follow each `Step`, or `Start`, under a condition. A graph, not a sequence: most
`Step`s can be reached more than one way.
_Avoid_: workflow, pipeline, flow, path
_In code_: `JOURNEY`. The existing `workflow` names (`workflow-outcome.ts`,
`LintWorkflowInput`, `core.workflow.*`, the `*-workflow.mdx` tutorials) predate it and are not
renamed.

**Step**:
One thing a user does on the `Journey`: a `Command Step` or a `Manual Step`. Every `Step`
belongs to exactly one `Phase`. A command that only inspects or looks something up, such as
`config show`, `rules list` or `feedback`, is not a `Step`.

**Command Step**:
A `Step` the user runs as a Thymian command, named by its oclif command id. An evaluation
(`lint`, `test`, `analyze`, `report convert`, `report merge`) ends in an `Outcome` of
`clean-run`, `findings` or `tool-error`; any other `Command Step` in `succeeded` or `failed`.

**Manual Step**:
A `Step` taken outside Thymian, by a person or an agent: start the API, record traffic, fix the
specification or the API. One imperative sentence and a docs page, never a command. It stays
in the `Journey` whatever is loaded.

**Next Step**:
A `Step` that can follow a source, a `Step` or `Start`, under a condition: a list of atoms that
must all hold, each an `Outcome` of the source or a `Fact`, which may be negated. There is no
_or_: an alternative is a second `Next Step`. A `Next Step` to a command carries its command
line, with placeholders such as `<rule-id>` for what Thymian cannot know, and a few words on
why. Its target may also be `thymian feedback`, which is not a `Step`, has no `Phase` and comes
after every `Step`.
A command may put its own steps ahead of the `Journey`'s, in the same list, such as `init`'s
steps to install Spectral. They are not `Next Steps` of the `Journey`, and the cap on how many
`Next Steps` are shown does not apply to them. Under `--json` they are the `suggestions` field
of the command's payload; that field name is the one exception to the _Avoid_ below.
_Avoid_: hint, suggestion

**Phase**:
One of five fixed, ordered groups of `Step`s: _Set up_, _Evaluate_, _Understand_, _Tailor_,
_Report_. Applicable `Next Step`s come in `Phase` order, then `Step` order.
_Avoid_: stage

**Fact**:
Something Thymian can check in a fresh process without evaluating the API: config present,
specification found, traffic source configured, target API configured, sampler hooks present,
recent error. The set is closed, and each `Fact` has exactly one evaluator in `thymian`. A
config that exists but does not load makes every `Fact` that needs it false.

**Outcome**:
How a `Command Step`'s run ended, derived from its exit code (ADR-0015) and carried by the
`thymian.next-steps` hook. Distinct from the sampler's `Outcome`, which is what one
`Transaction` earned in a sampler check.

**Start**:
Where the `Journey` begins when no `Step` has just ended, as for `thymian next`. Not a `Step`
and in no `Phase`; its `Next Step`s draw on `Fact`s only.

**Guidance**:
What a command prints on stderr to help its user on, beside its own output: its `Next Step`s,
or how to read what it found. On by default, with or without a terminal, and turned off by
`--no-guidance`; it never changes a command's exit code or stdout. Not a `Severity`: a `hint`
labels a failed `Execution`, while Guidance labels nothing. The feedback tip is not Guidance
either: it goes to stderr too, but `--suppress-feedback` controls it.
_In code_: `--guidance`, `guidance()` on both CLI base classes.
_Avoid_: hint, tip, help
