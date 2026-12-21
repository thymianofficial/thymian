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
}

export type Mode = 'pipe';

export const modes: readonly Mode[] = ['pipe'];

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
const knownKeys = new Set(['summary', 'command', 'env']);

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

  const { summary, command, env = {} } = data;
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

  return {
    name,
    dir,
    summary: summary as string,
    // Plain whitespace splitting: no quoting until a Scenario needs it.
    args: (command as string).trim().split(/\s+/),
    env: env as Record<string, string>,
  };
}
