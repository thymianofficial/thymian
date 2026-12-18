import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, resolve } from 'node:path';

import {
  ErrorCache,
  type PassedFlags,
  type ThymianConfig,
  validateConfig,
  yaml,
} from '@thymian/common-cli';
import { RECENT_ERROR_WINDOW_MS } from '@thymian/core';

import type { FactName } from './journey.js';

/** The name the config file has when `--config` does not name another. */
const DEFAULT_CONFIG_FILENAME = 'thymian.config.yaml';
const SAMPLER_PLUGIN = '@thymian/plugin-sampler';

/** What a query knows about the run it answers for. */
export type FactContext = {
  /** Where the command ran. A passed `--cwd` wins over it. */
  cwd: string;
  /** The flags the user passed on the run. */
  flags: PassedFlags;
  /** The user's cache directory, where `last_error.json` is written. */
  cacheDir: string;
  /** Whether a plugin's spec search finds a specification in `cwd`. */
  searchSpecifications: (cwd: string) => Promise<boolean>;
  /** The current time in ms. Defaults to `Date.now`. */
  now?: () => number;
};

/** The config, as the Facts see it. A file that does not load is `broken`. */
export type ConfigState =
  | { kind: 'absent' }
  | { kind: 'broken' }
  | { kind: 'loaded'; config: ThymianConfig };

/**
 * What one query shares between its evaluators: the context, and the config,
 * which is read at most once and only if an evaluator asks for it.
 */
export type FactSession = {
  context: FactContext;
  cwd: string;
  config: () => Promise<ConfigState>;
};

/** Decides one Fact. Must never throw: the query treats a throw as false. */
export type FactEvaluator = (session: FactSession) => Promise<boolean>;

export function createFactSession(context: FactContext): FactSession {
  const cwd =
    typeof context.flags.cwd === 'string' ? context.flags.cwd : context.cwd;
  let config: Promise<ConfigState> | undefined;

  return {
    context,
    cwd,
    config: () => (config ??= readConfig(configPath(context.flags, cwd))),
  };
}

function configPath(flags: PassedFlags, cwd: string): string {
  const passed = typeof flags.config === 'string' ? flags.config : undefined;

  if (passed === undefined) {
    return join(cwd, DEFAULT_CONFIG_FILENAME);
  }

  return isAbsolute(passed) ? passed : join(cwd, passed);
}

/**
 * Reads the config the way the CLI does, except that a file which does not
 * load is reported as `broken` instead of ending the process.
 */
async function readConfig(path: string): Promise<ConfigState> {
  if (!existsSync(path)) {
    return { kind: 'absent' };
  }

  try {
    const content = await readFile(path, 'utf-8');
    const ext = extname(path);
    const parsed: unknown =
      ext === '.json'
        ? JSON.parse(content)
        : ext === '.yaml' || ext === '.yml'
          ? yaml.parse(content)
          : undefined;

    return parsed !== undefined && validateConfig(parsed).valid
      ? { kind: 'loaded', config: parsed as ThymianConfig }
      : { kind: 'broken' };
  } catch {
    return { kind: 'broken' };
  }
}

function hasEntries(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

/**
 * The loaded config, or `undefined` when there is no file. A file that does
 * not load makes every Fact that needs it false, which `null` signals.
 */
async function loadedConfig(
  session: FactSession,
): Promise<ThymianConfig | undefined | null> {
  const state = await session.config();

  return state.kind === 'loaded'
    ? state.config
    : state.kind === 'absent'
      ? undefined
      : null;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** One evaluator per Fact. A Fact without one does not compile. */
export const FACT_EVALUATORS: { [F in FactName]: FactEvaluator } = {
  'config-present': async (session) =>
    (await session.config()).kind !== 'absent',

  // A passed flag needs no config, so it holds even when the config does not
  // load. What comes from the config, or stands in for it, does not.
  'specification-found': async (session) => {
    if (hasEntries(session.context.flags.spec)) {
      return true;
    }

    const config = await loadedConfig(session);

    return (
      config !== null &&
      (hasEntries(config?.specifications) ||
        (await session.context.searchSpecifications(session.cwd)))
    );
  },

  'traffic-source-configured': async (session) => {
    if (hasEntries(session.context.flags.traffic)) {
      return true;
    }

    const config = await loadedConfig(session);

    return config !== null && hasEntries(config?.traffic);
  },

  'target-api-configured': async (session) => {
    const passed = session.context.flags['target-url'];

    if (typeof passed === 'string' && passed.length > 0) {
      return true;
    }

    const config = await loadedConfig(session);

    return config !== null && Boolean(config?.targetUrl);
  },

  // Where `sampler init` writes the hooks: `<root>/hooks`, with the root at
  // the sampler's `path` option, or `.thymian/sampler` by default.
  'sampler-hooks-present': async (session) => {
    const config = await loadedConfig(session);

    if (config === null) {
      return false;
    }

    const path = config?.plugins?.[SAMPLER_PLUGIN]?.options?.['path'];
    const root =
      typeof path === 'string'
        ? resolve(session.cwd, path)
        : join(session.cwd, '.thymian', 'sampler');

    return isDirectory(join(root, 'hooks'));
  },

  // The record belongs to the user, not to the project, so it may come from
  // another project. That is accepted: it only ever leads to `feedback`.
  'recent-error': async (session) => {
    const record = await new ErrorCache(session.context.cacheDir).read();
    const now = (session.context.now ?? Date.now)();

    return (
      record !== undefined && now - record.timestamp < RECENT_ERROR_WINDOW_MS
    );
  },
};
