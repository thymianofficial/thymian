import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { parse } from 'yaml';

/**
 * A Scenario: the project files a command starts from, plus the command line
 * typed after the binary's name. It is replayed in every Mode, and each replay
 * is compared with its checked-in Transcript.
 */
export interface Scenario {
  /** Slash-separated path below the Transcripts root, e.g. `lint/clean-spec`. */
  name: string;
  dir: string;
  summary: string;
  /** The arguments typed after the binary's name. */
  args: string[];
  env: Record<string, string>;
  /** The Modes this Scenario is not replayed in, each with the reason why. */
  skip: Partial<Record<Mode, string>>;
  /**
   * The paths through the command's prompts the TTY Mode replays, one
   * Transcript each. Never empty: without `answers`, one unnamed, empty script.
   */
  answerScripts: AnswerScript[];
}

/**
 * One named path through a command's prompts in the TTY Mode. The pipe Modes
 * ignore it. The unnamed script (`name` empty) is the one a Scenario without
 * `answers` gets; it writes `tty.txt`, a named one `tty.<name>.txt`.
 */
export interface AnswerScript {
  name: string;
  steps: AnswerStep[];
}

/** The Answer Script of a Scenario without `answers`: no prompt is answered. */
export const noAnswers: AnswerScript = { name: '', steps: [] };

/**
 * Wait until `prompt` shows as a substring of the newly rendered lines, then
 * send `keys`: whitespace-separated, each `⏎`, `space`, `↑`, `↓`, or literal
 * text.
 */
export interface AnswerStep {
  prompt: string;
  keys: string;
}

/**
 * How a Scenario is replayed. `tty`: a real pseudo-terminal, recorded as the
 * screen a user sees. `pipe`: no terminal, stdin closed. `json`: as `pipe`,
 * with `--json` appended to the command line.
 */
export type Mode = 'tty' | 'pipe' | 'json';

export const modes: readonly Mode[] = ['tty', 'pipe', 'json'];

/** The Modes a Scenario is replayed in: every Mode it does not skip. */
export function activeModes(scenario: Scenario): Mode[] {
  return modes.filter((mode) => scenario.skip[mode] === undefined);
}

/** The arguments a Mode replays: the Scenario's own, plus what the Mode adds. */
export function modeArgs(scenario: Scenario, mode: Mode): string[] {
  return mode === 'json' ? [...scenario.args, '--json'] : scenario.args;
}

export function projectDir(scenario: Scenario): string {
  return join(scenario.dir, 'project');
}

export function transcriptsDir(scenario: Scenario): string {
  return join(scenario.dir, 'transcripts');
}

/**
 * Where the Transcript of one replay lives: `tty.txt`, `tty.<script>.txt` for
 * a named Answer Script, `pipe.txt` or `json.txt`. The pipe Modes ignore
 * `script`.
 */
export function transcriptPath(
  scenario: Scenario,
  mode: Mode,
  script?: AnswerScript,
): string {
  return join(transcriptsDir(scenario), `${replayLabel(mode, script)}.txt`);
}

/** A replay's name in tests and errors: `tty`, `tty.<script>`, `pipe`, `json`. */
export function replayLabel(mode: Mode, script?: AnswerScript): string {
  return mode === 'tty' && script?.name ? `tty.${script.name}` : mode;
}

/** One replay of a Scenario, labelled `tty`, `tty.<script>`, `pipe` or `json`. */
export interface Replay {
  mode: Mode;
  /** Only in TTY; the pipe Modes ignore Answer Scripts. */
  script?: AnswerScript;
  label: string;
}

/** Every replay of the Scenario: one per Answer Script in TTY, one per pipe Mode. */
export function replays(scenario: Scenario): Replay[] {
  return activeModes(scenario).flatMap((mode): Replay[] =>
    mode === 'tty'
      ? scenario.answerScripts.map((script) => ({
          mode,
          script,
          label: replayLabel(mode, script),
        }))
      : [{ mode, label: mode }],
  );
}

const scenarioFile = 'scenario.yaml';
const knownKeys = new Set(['summary', 'command', 'env', 'answers', 'skip']);
const stepKeys = new Set(['prompt', 'keys']);
/** An Answer Script's name ends up in a file name, so it stays plain. */
const scriptName = /^[a-z0-9][a-z0-9-]*$/;

/** Every Scenario folder below `root`, sorted by name. */
export function discoverScenarios(root: string): Scenario[] {
  const found: Scenario[] = [];
  const walk = (dir: string): void => {
    if (existsSync(join(dir, scenarioFile))) {
      found.push(loadScenario(root, dir));
      return;
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        walk(join(dir, entry.name));
      }
    }
  };
  walk(root);
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

function loadScenario(root: string, dir: string): Scenario {
  const name = relative(root, dir).split(sep).join('/');
  const file = join(dir, scenarioFile);
  const raw: unknown = parse(readFileSync(file, 'utf-8'));
  const fail = (problem: string): never => {
    throw new Error(`Scenario ${name} (${file}): ${problem}`);
  };

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return fail('expected a mapping');
  }
  const data = raw as Record<string, unknown>;
  for (const key of Object.keys(data)) {
    if (!knownKeys.has(key)) {
      fail(`unknown key '${key}'`);
    }
  }

  const { summary, command, env = {}, answers, skip = {} } = data;
  if (typeof summary !== 'string' || summary.trim() === '') {
    fail("'summary' must be a non-empty string");
  }
  if (typeof command !== 'string' || command.trim() === '') {
    fail("'command' must be a non-empty string");
  }
  if (
    typeof env !== 'object' ||
    env === null ||
    Array.isArray(env) ||
    Object.values(env).some((value) => typeof value !== 'string')
  ) {
    fail("'env' must map names to strings");
  }
  if (typeof skip !== 'object' || skip === null || Array.isArray(skip)) {
    fail("'skip' must map Modes to reasons");
  }
  for (const [mode, reason] of Object.entries(skip as object)) {
    if (!(modes as readonly string[]).includes(mode)) {
      fail(`'skip.${mode}' names no Mode; the Modes are ${modes.join(', ')}`);
    }
    if (typeof reason !== 'string' || reason.trim() === '') {
      fail(`'skip.${mode}' needs a non-empty reason`);
    }
  }

  return {
    name,
    dir,
    answerScripts: answers === undefined ? [noAnswers] : answerScripts(answers),
    summary: summary as string,
    // Plain whitespace splitting: no quoting until a Scenario needs it.
    args: (command as string).trim().split(/\s+/),
    env: env as Record<string, string>,
    skip: skip as Partial<Record<Mode, string>>,
  };

  function answerScripts(value: unknown): AnswerScript[] {
    if (
      typeof value !== 'object' ||
      value === null ||
      Array.isArray(value) ||
      Object.keys(value).length === 0
    ) {
      return fail("'answers' must map Answer Script names to their steps");
    }
    return Object.entries(value).map(([script, steps]) => {
      const at = `'answers.${script}'`;
      if (!scriptName.test(script)) {
        fail(`${at}: a name is lowercase letters, digits and dashes`);
      }
      if (!Array.isArray(steps) || steps.length === 0) {
        fail(`${at} must be a non-empty list of steps`);
      }
      return {
        name: script,
        steps: (steps as unknown[]).map((step, i): AnswerStep => {
          const where = `${at}[${i}]`;
          if (
            typeof step !== 'object' ||
            step === null ||
            Array.isArray(step)
          ) {
            return fail(`${where} must be a mapping with 'prompt' and 'keys'`);
          }
          for (const key of Object.keys(step)) {
            if (!stepKeys.has(key)) {
              fail(`${where}: unknown key '${key}'`);
            }
          }
          const { prompt, keys } = step as Record<string, unknown>;
          for (const [field, text] of [
            ['prompt', prompt],
            ['keys', keys],
          ] as const) {
            if (typeof text !== 'string' || text.trim() === '') {
              fail(`${where}: '${field}' must be a non-empty string`);
            }
          }
          return {
            prompt: (prompt as string).trim(),
            keys: (keys as string).trim().split(/\s+/).join(' '),
          };
        }),
      };
    });
  }
}
