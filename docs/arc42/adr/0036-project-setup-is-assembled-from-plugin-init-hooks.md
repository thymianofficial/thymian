# ADR-0036: Project setup is assembled from plugin-contributed init hooks in three phases

| Status   | Date       | Supersedes | Superseded by |
| -------- | ---------- | ---------- | ------------- |
| Accepted | 2026-12-17 | —          | —             |

## Context

`thymian init` sets a project up from what it already has: its OpenAPI documents, its recorded
HAR files, a `.spectral.yaml`. Each of these is put to use by a different plugin, and only that
plugin knows how to find its files, what its part of the config looks like, and what is left to
do afterwards, such as installing Spectral or running `spectral lint`. Plugins are versioned and
loaded on their own, and third-party plugins should be able to join the setup too.

Some of what a plugin needs to know may only be askable, such as which of several rulesets to
read or where to put a file it writes. At the same time `init` must run unattended in CI, where
nothing can be asked and a prompt would hang the pipeline.

`common-cli` already declared a `thymian-plugin.init` hook type, with a single call returning a
plugin's configuration and whether to include it. Nothing called it, and one call cannot both
find files before the user has chosen and act after the config is written.

## Decision

We will assemble project setup from one plugin-contributed oclif hook, `thymian.init`, which
replaces `thymian-plugin.init`. It returns the plugin's phases, and a plugin implements any
subset of them:

- **discover**(`{cwd}`) returns the plugin's **Discoveries**. It runs for every installed
  plugin, and must not prompt and must not write.
- **configure**(`{cwd, interactive, discoveries}`) returns the plugin's config fragment, its
  specifications, traffic and reports, and its suggestions. It runs for every plugin in the
  config, with the chosen Discoveries.
- **afterWrite**(`{cwd, interactive, configPaths}`) returns suggestions and the files it wrote.
  It runs for every plugin in the config, once the config is on disk. It never installs a
  package.

`init` itself calls the phases, one plugin after the other, in a fixed order: `defaultConfig`'s
plugins in its order, then every other plugin alphabetically by package name. Prompts and
output are therefore stable. The baseline is `defaultConfig`'s plugins without the two that
read a project's files, `har` and `spectral`: `openapi`, `http-linter`, `reporter`,
`request-dispatcher`, `http-tester`, `sampler` and `http-analyzer`. `init` always writes the
baseline, adds `har` or `spectral` only for a file the user chose, and writes `defaultConfig`'s
rule sets. One list, `defaultConfig`, so `init`, `generate config` and a run without a config
cannot drift apart.

**Plugins may prompt**, in configure and afterWrite, through the shared prompt helper
`runPrompts` only. The helper takes the `interactive` flag `init` passes in. Without a TTY it
is false, and the helper throws an error naming the plugin instead of opening a prompt, so a
plugin that prompts when it must not fails loudly.

**`generate config` stays the non-interactive path.** It neither searches nor asks, and writes
exactly what its flags say.

The alternative was rejected:

- **`init` owns every prompt, and plugins return data only.** `init` would have to know every
  plugin's questions in advance, so a new plugin, or a new question, would be a change to
  `thymian`. Questions whose answers depend on a plugin's own findings, such as which ruleset
  to read, would need a data model for prompts that grows with each plugin.

## Consequences

**Positive:**

- A plugin joins `init` by registering the hook; the command does not change.
- Each plugin owns its Discovery, its config fragment and what it suggests next.
- One rule keeps CI safe: without a TTY every phase is told so, and a prompt fails rather than
  hangs.

**Negative:**

- A plugin can ask whatever it likes in an interactive run, so the length and quality of the
  setup depend on plugins `thymian` does not review.
- A plugin that prompts outside `runPrompts` gets no named error from the helper. `init`
  therefore also refuses every prompt for the rest of a run without a TTY, and names the
  plugin whose phase failed.

**Neutral:**

- Only the config's plugins, the baseline and every plugin with a chosen Discovery, appear
  under `plugins` in the written config; one without a configure phase gets its
  `defaultConfig` fragment.
- `init` never installs packages; an install is always a suggestion.

## Related

- [ADR-0034](0034-the-journey-is-one-data-module-reached-through-a-hook.md): `init` is a
  Command Step of _Set up_ in the Journey.
- [ADR-0035](0035-one-command-document-on-stdout.md): what `init --json` prints.
- [`GLOSSARY.md`](../../../GLOSSARY.md): Discovery.

---

## Status History

| Date       | Status   | Notes         |
| ---------- | -------- | ------------- |
| 2026-12-17 | Accepted | Initial draft |
