<!-- nx configuration start-->
<!-- Leave the start & end comments to automatically receive updates. -->

# General Guidelines for working with Nx

- For navigating/exploring the workspace, invoke the `nx-workspace` skill first - it has patterns for querying projects, targets, and dependencies
- When running tasks (for example build, lint, test, e2e, etc.), always prefer running the task through `nx` (i.e. `nx run`, `nx run-many`, `nx affected`) instead of using the underlying tooling directly
- Prefix nx commands with the workspace's package manager (e.g., `pnpm nx build`, `npm exec nx test`) - avoids using globally installed CLI
- You have access to the Nx MCP server and its tools, use them to help the user
- For Nx plugin best practices, check `node_modules/@nx/<plugin>/PLUGIN.md`. Not all plugins have this file - proceed without it if unavailable.
- NEVER guess CLI flags - always check nx_docs or `--help` first when unsure

## Scaffolding & Generators

- For scaffolding tasks (creating apps, libs, project structure, setup), ALWAYS invoke the `nx-generate` skill FIRST before exploring or calling MCP tools

## When to use nx_docs

- USE for: advanced config options, unfamiliar flags, migration guides, plugin configuration, edge cases
- DON'T USE for: basic generator syntax (`nx g @nx/react:app`), standard commands, things you already know
- The `nx-generate` skill handles generator discovery internally - don't call nx_docs just to look up generator syntax

<!-- nx configuration end-->

---

## Thymian Workspace Overview

Thymian is a monorepo managed with Nx, organized into several packages under the `packages/` directory.

### Key Conventions

- All packages use TypeScript and Nx for builds, tests, and linting.
- Plugins and libraries are decoupled for extensibility.
- The workspace uses strict linting, formatting, and commit conventions.
- Core functionality is extended via the plugin system in `packages/core/`.

## Architecture docs

This project's decisions and mechanism docs live under `docs/arc42/`, not `docs/adr/`. Read the
ones your change touches, not the set:

- `docs/arc42/adr/` — the ADRs, indexed by `docs/arc42/09-architectural-decisions.md`. ADR-0007
  fixes the core/plugin boundary and constrains any change to a plugin or to core's validation
  entrypoints.
- `docs/arc42/08-crosscutting-concepts.md` — events and actions, plugin lifecycle, the Thymian
  format graph, rule contexts. How the machinery works.
- `docs/arc42/05-building-block-view.md` — the ports model, and which package owns what.

Vocabulary lives elsewhere: `GLOSSARY.md` is canonical for terms, and where
`docs/arc42/12-glossary.md` disagrees with it, `GLOSSARY.md` wins.

## Some docs under `astro-docs/` are build output — never commit them

These are checked in as **stubs** and rewritten by the `generate-docs` and
`generate-schema-docs` targets, which any `nx build` of the docs site runs:

- `astro-docs/src/content/docs/references/cli.md`
- `astro-docs/src/content/docs/references/configuration-schema.md`
- `astro-docs/src/content/docs/references/Plugins/*/cli.md`
- `astro-docs/src/content/docs/references/Plugins/*/options.md`

So they turn up modified in `git status` after a build you ran for some other reason, and the
text they gain embeds the **absolute path of the machine that generated it**
(`--cwd=<value> [default: /Users/…]`). `git checkout --` them before staging. Changing a CLI
flag needs no doc commit; the site build regenerates the page.

Everything else under `astro-docs/` is hand-written and _is_ committed — including the
reference pages that sit beside the generated ones, such as
`references/Plugins/Sampler/hooks-api.md`.

## Plugin Architecture

Thymian is built around a highly extensible plugin system—virtually everything is a plugin. Core features, integrations, and extensions are implemented as plugins, which are registered and orchestrated by the framework.

- **Core Framework**: The `packages/core/` package provides the fundamental framework infrastructure including ThymianEmitter, event system, plugin interfaces, and base types.
- **Official Plugins**: Additional functionality (e.g., format validation, HTTP linting, OpenAPI support, reporting) is provided via plugins in separate packages under `packages/`.
- **Custom Plugins**: Developers can create their own plugins to extend or override core behavior, add new rules, or integrate with external systems.
- **Plugin Registration**: Plugins are registered by the core framework. For each registered plugin an event (`core.register`) is emitted. This lets other plugins know which plugins are registered.
- **Decoupling**: Plugins interact through well-defined APIs and events, ensuring loose coupling and maximum extensibility.
- **Lifecycle**: Plugins can hook into core events, actions, and error flows, allowing deep integration and customization.

This architecture allows Thymian to be flexible, modular, and easy to extend for a wide range of use cases.

## Event Architecture

Thymian uses a reactive event-driven architecture at its core. The main components are:

- **ThymianEmitter**: Central event bus for dispatching and listening to events, actions, and errors.
- **Events**: Defined in `packages/core/src/events/`, including core events like `core.error`, `core.register`, `core.report`, and `core.exit`. Events operate in a fire-and-forget manner.
- **Actions**: Action events and responses are used when a response to an event is required. Performs and wait and block until the corresponding response event(s) are received.
- **Error Events**: Errors are propagated as structured events, supporting correlation and tracing.
- **Event Types**: All events have unique IDs, names, payloads, timestamps, and sources for traceability. And a response event also has a correlation ID that uniquely associates the response with an event.
- **Utilities**: Helper functions for event type guards and correlation.

This architecture enables extensibility, plugin integration, and robust error handling across the monorepo.

---

## Shared Rules Architecture

Thymian supports sharing and reusing rules across plugins and libraries. For example:

- **Rule Libraries**: The `packages/rules-rfc-9110` package provides reusable HTTP rules based on RFC 9110, organized by fields, methods, and status codes.
- **Rule Sets**: Rules are grouped into sets (see `src/index.ts` in `rules-rfc-9110`) for easy integration with linters and validators.
- **Extensibility**: Plugins (e.g., `http-linter`) can consume these shared rule sets to enforce standards or add custom validation.
- **Utilities**: Helper functions and constants (e.g., field lists, array utilities) are provided for rule composition and reporting.

This approach enables consistent validation, extensibility, and code reuse throughout the Thymian ecosystem.

### Adding or extending a rule set

One source document is one package, on this principle: **package = provenance, tag = concern,
profile = strictness, coverage record = denominator**. Four rules a rule change must hold to:

- A rule declares **every** validation context that can observe its assertion. `static`,
  `test` and `analytics` are lifecycle stages, not a cost ladder, and declaring several is
  what detects drift.
- `informational` means no context is possible, and needs a reason from a closed vocabulary.
- Severity carries strictness, not the RFC keyword. Keyword-to-severity tuning lives in the
  package's profiles.
- A spec package's coverage record is what makes partial coverage honest; the gap is computed
  from a declared denominator.

Invoke the `add-http-rule-set` skill to do the work — it carries the procedure.
[ADR-0021](docs/arc42/adr/0021-http-security-rule-sets.md) is why. The older
`generate-rfc-rule` and `extract-rules-from-rfc-chapter` skills contradict all four points
above and are superseded.

## Type-level tests

Compile-refusal tests (`// @ts-expect-error` in `test/**`) and `expectTypeOf` assertions in
`*.test-d.ts` are enforced by the package's `typecheck` target, not by `nx test`. Vitest
transpiles without type-checking, so `nx test` is runtime only. In `core`, `plugin-har` and
`plugin-sampler`, `typecheck` builds `test/**/*.ts` through `tsconfig.spec.json` against the
**emitted `.d.ts`** of `tsconfig.lib.json`, which is what an external consumer of the package
sees, and CI runs it via `nx affected -t typecheck`. In other packages, `test/**` is not
type-checked yet. `plugin-openapi` is the known exception: its `typecheck` still covers
`test/**` through a flat `tsconfig.json` over `src` and `test`, and it is waiting to be migrated
to the `tsconfig.spec.json` pattern.

To check one by hand, run `nx run <package>:typecheck`. Never use a flat `tsc -p` over `src` and
`test` together: it reads source instead of declarations and can pass where the real check fails.

## CLI output Transcripts

What a `thymian` command prints is pinned by Transcripts: each Scenario under
`e2e-tests/transcripts/<command>/<case>/` is replayed in every Mode, and the output is
compared with its checked-in `transcripts/*.txt`
([ADR-0037](docs/arc42/adr/0037-cli-output-is-checked-in-four-layers.md); the terms are in
`GLOSSARY.md`). Three rules:

- A change to a command's output updates its Transcripts **in the same PR**, with
  `npm run transcripts:update`. Never edit a Transcript by hand, and never add a wildcard to
  one: a new source of variance gets a placeholder in `e2e-tests/src/transcripts/runner.ts`.
- A new command, or a new case a user can see (a prompt path, an error, a flag that changes
  what is printed), adds a Scenario.
- A Transcript diff is reviewed as the change's playthrough: read it as what the user now
  sees, not as a snapshot to accept.

CI replays them twice: the `transcripts` job against the workspace build, and the `e2e` job
against the package Verdaccio installs (`THYMIAN_E2E_MODE=global`). With `CI` set a missing,
different or obsolete Transcript fails and nothing is written, so a difference that shows
only in `e2e` is a packaging difference.

## Test timeouts

`vitest.preset.ts` at the repo root sets `testTimeout` to 20 s on Windows and keeps vitest's 5 s
default on Linux and macOS. A test that is slow only on Windows therefore needs no timeout
override. Every `vitest.config.ts` whose `test` target runs in the CI matrix merges the preset
with `mergeConfig`, and a new package's config must do the same. `e2e-tests` is the exception:
it runs only on Ubuntu and sets its own timeouts. The preset is in `sharedGlobals` in
`nx.json`, so changing it reruns every project's tests.

---

## Deployment & Release

### Skipping Canary Deployment

To skip the canary release deployment for a commit, include `[skip-canary]` in the commit message:

```bash
git commit -m "docs: update documentation

[skip-canary]"
```

When this flag is present in the commit message pushed to `main`, the canary release workflow will be skipped, and no new version will be published to npm.
