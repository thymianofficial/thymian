# ADR-0037: CLI output is checked in four layers; Transcripts are the review surface, replayed in a real PTY across a Mode matrix

| Status   | Date       | Supersedes | Superseded by |
| -------- | ---------- | ---------- | ------------- |
| Accepted | 2026-12-21 | —          | —             |

## Context

Every change to a `thymian` command changes what a user sees in the terminal, and nothing
shows it. To follow such a change, a reviewer reads the code and reconstructs the sessions in
their head, or builds the branch and plays each case through by hand. Neither happens
reliably, and the cases nobody thinks of are the ones that break. An interactive command such
as `init` makes this worse: one change can move prompts, wording and written files in several
places at once.

The output also has rules that were decided one change at a time: the exit status is
severity-independent ([ADR-0015](0015-cli-exit-status-is-severity-independent.md)), and under
`--json` stdout carries one Command Document (ADR-0035, in review at the time of writing). Some of those rules a machine can
check; others, such as wording, order and spacing, only a human can judge. One mechanism
cannot do both jobs well. A snapshot that tries to enforce rules hides them in a diff, and a
rule checker cannot tell whether a sentence reads well.

## Decision

CLI output is checked in four layers, each with its own job:

1. **Base classes** in `common-cli` enforce what they own by construction.
2. **ESLint rules for command files** catch the bypasses: `console.log`, `process.exit`,
   writing to `process.stdout` directly, a redeclared `json` flag.
3. **The Command Check** walks every registered command with static checks and in-process
   probes, so it also finds a command nobody listed.
4. **Transcripts** are the **review surface** for what a human judges. They record how a
   session looks and do not check rules themselves: the pull request's Transcript diff is the
   playthrough a reviewer reads.

The checks a machine can make — under `--json` stdout is exactly one document, the exit code
is 0, 1 or 2, an Error Document goes with exit code 2 — live in one shared invariant function,
each check citing its ADR. The Command Check's probes and every Transcript replay call it, so
a rule is encoded once and a Transcript can never bless a broken contract.

A **Scenario** — the project files a command starts from plus a command line — is replayed in
**every Mode**: `TTY`, `pipe` and `--json`. A Scenario leaves a Mode out only with a written
reason. Each replay produces one **Transcript**, a plain-text file with txtar-style sections:
the command, the output (the rendered screen in `TTY`, `stdout` and `stderr` apart in the pipe
Modes), the exit code, and every file the command created, changed or deleted.

The `TTY` Mode runs in a **real pseudo-terminal** (`@homebridge/node-pty-prebuilt-multiarch`,
prebuilt for every platform, no compiler), rendered through `@xterm/headless`. Prompts are
answered by named **Answer Scripts**. There is no TTY override in product code: interactivity
stays decided by the real `isTTY`, because an override would test a path no user takes.

Transcripts are deterministic without hiding output. Each replay starts from a fresh copy of
the project files with its own home and XDG directories, the sampled feedback tip is pinned by
a test-only `THYMIAN_FEEDBACK=always|never` (default `never` in replays), and values that
differ between machines and replays are replaced by named placeholders such as `[ROOT]`,
`[HOME]` and `[VERSION]`. A Transcript never contains a wildcard; a new source of variance
needs a new placeholder.

Colour is recorded, never forced. The runner removes every variable of the replaying machine
that changes how a command colours — `FORCE_COLOR`, `NO_COLOR`, `CI`, `COLORTERM`,
`TERM_PROGRAM`, `TERM_PROGRAM_VERSION` and `TERM` — so the terminal is the Mode's alone: the
pseudo-terminal's `xterm-256color` in `TTY`, none in a pipe. Colour shows as tokens, read from
the rendered cells in `TTY` and from the SGR sequences in the pipe Modes. A span in one style
opens with one token naming all its attributes and closes with `[/]`, as in `[bold red]…[/]`:
the 16 named colours (`red`, `bright-red`, …), `bold`, `dim`, `italic`, `underline` and the
other SGR attributes, `fg:<n>` and `fg:#rrggbb`, and the same with `bg:`. A literal `[` is
written `[[`, so a token or placeholder is never mistaken for output; stdout under `--json` is
the exception and stays raw JSON, since it holds one document and no escape codes. An SGR code
without a token fails the replay rather than being dropped.

Transcripts are compared through Vitest's file snapshots. One command rewrites them from the
current build; a dedicated CI job replays every Scenario against the workspace build on each
pull request and, with `CI` set, fails on a missing, different or obsolete Transcript without
writing one. The end-to-end job is to replay the same Scenarios against the installed package as
well, so that a packaging difference shows up as a Transcript difference.

## Consequences

**Positive:**

- A reviewer sees every user-visible change of a pull request as a diff of readable sessions,
  without building the branch.
- A deliberate output change costs one command plus a reviewed diff; an unintended one fails
  CI.
- Adding coverage is data, not code: a new Scenario is a folder with project files and a
  `scenario.yaml`.
- Each machine-checkable rule is written once and applied to every replay and every command.
- Replaying every Scenario in every Mode keeps pipe and `--json` behaviour from drifting
  silently behind the interactive path.

**Negative:**

- The Mode matrix multiplies Transcripts: every Scenario carries at least three files, plus
  one per extra Answer Script.
- The pseudo-terminal is a native dependency in the test toolchain, prebuilt but still
  platform-specific.
- A change to shared output, such as the summary line, rewrites many Transcripts at once; the
  diff is large even when the change is one line of code.
- Replays in CI cover Linux only; a Windows- or macOS-only difference in output is not caught.

**Neutral:**

- Transcripts record output; they do not decide what good output is. The output rules are
  decided separately, against real Transcripts.
- The runner takes its binary from a switch and makes no workspace-only assumptions, so a kit
  for third-party plugin authors would be packaging rather than a rewrite.

## Related

- [ADR-0015](0015-cli-exit-status-is-severity-independent.md): the exit-code invariant every
  replay asserts.
- ADR-0035 (in review): one Command Document on stdout, the `--json` invariant every replay
  asserts.
- [ADR-0006](0006-e2e-test-infrastructure-decisions.md): the end-to-end infrastructure whose
  installation modes the replays reuse; `local` is the workspace build.
- [Glossary](../../../GLOSSARY.md): Scenario, Mode, Answer Script, Transcript, Command Check.

---

## Status History

| Date       | Status   | Notes                                       |
| ---------- | -------- | ------------------------------------------- |
| 2026-12-21 | Accepted | Decided in the checked-CLI-output grilling. |
