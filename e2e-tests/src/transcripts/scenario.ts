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

export function transcriptPath(scenario: Scenario, mode: Mode): string {
  return join(transcriptsDir(scenario), `${mode}.txt`);
}

const scenarioFile = 'scenario.yaml';
const knownKeys = new Set(['summary', 'command', 'env', 'skip']);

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

  const { summary, command, env = {}, skip = {} } = data;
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
    summary: summary as string,
    // Plain whitespace splitting: no quoting until a Scenario needs it.
    args: (command as string).trim().split(/\s+/),
    env: env as Record<string, string>,
    skip: skip as Partial<Record<Mode, string>>,
  };
}
