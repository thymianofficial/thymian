import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { parse } from 'yaml';

import { defaultConfig } from './default-config.js';
import type { ThymianConfig } from './thymian-config.js';
import { validateConfig } from './validate-config.js';

export interface GetConfigOptions {
  /**
   * Explicit config file path provided via `--config` flag.
   * When set, the file MUST exist — a missing file is a hard error (exit 2).
   */
  configPath?: string;

  /** Working directory for file resolution. Defaults to `process.cwd()`. */
  cwd?: string;

  /**
   * Return `defaultConfig`, silently, where a config that is missing or does
   * not load would end the process. For a caller that must run whatever the
   * config holds.
   */
  fallbackToDefault?: boolean;
}

/** Well-known config file names checked in order when no explicit `--config` is given. */
const DEFAULT_CONFIG_NAMES = ['thymian.config.yaml'] as const;

/**
 * Resolve and load a Thymian configuration.
 *
 * Resolution chain:
 * 1. If `configPath` is given (explicit `--config`), load that file or error.
 * 2. Otherwise probe cwd for well-known config file names.
 * 3. If no file is found, return `defaultConfig`.
 */
export async function getConfig(
  options: GetConfigOptions = {},
): Promise<ThymianConfig> {
  const fullPath = configFilePath(options);

  // Step A: explicit --config path
  if (options.configPath) {
    if (!existsSync(fullPath)) {
      if (options.fallbackToDefault) {
        return defaultConfig;
      }

      console.error(`Config not found at ${fullPath}.`);
      process.exit(2);
    }

    return loadAndValidate(fullPath, options.fallbackToDefault);
  }

  // Step B: probe well-known config file names in cwd
  if (existsSync(fullPath)) {
    return loadAndValidate(fullPath, options.fallbackToDefault);
  }

  // Step B fallback: no config file found — use built-in defaults
  return defaultConfig;
}

/**
 * The absolute path of the config file {@link getConfig} reads: the explicit
 * `--config` path, else the first well-known name in cwd that exists, else the
 * first well-known name — the file it looked for and did not find.
 */
export function configFilePath(options: GetConfigOptions = {}): string {
  const cwd = path.resolve(options.cwd ?? process.cwd());

  if (options.configPath) {
    return path.resolve(cwd, options.configPath);
  }

  const candidates = DEFAULT_CONFIG_NAMES.map((name) => path.join(cwd, name));

  return (
    candidates.find((candidate) => existsSync(candidate)) ??
    path.join(cwd, DEFAULT_CONFIG_NAMES[0])
  );
}

async function loadAndValidate(
  fullPath: string,
  fallbackToDefault = false,
): Promise<ThymianConfig> {
  try {
    const fileContent = await fs.readFile(fullPath, 'utf-8');
    const { ext } = path.parse(fullPath);

    let config!: unknown;

    if (ext === '.json') {
      try {
        config = JSON.parse(fileContent);
      } catch {
        throw new Error(`Invalid JSON file at path ${fullPath}.`);
      }
    } else if (ext === '.yaml' || ext === '.yml') {
      try {
        config = parse(fileContent);
      } catch {
        throw new Error(`Invalid yaml file at path ${fullPath}.`);
      }
    } else {
      throw new Error(
        `Unsupported file extension "${ext}" for Thymian configuration.`,
      );
    }

    const validationResult = validateConfig(config);

    if (!validationResult.valid) {
      throw new Error(`Invalid Thymian config`, {
        cause: validationResult.message,
      });
    }

    return config as ThymianConfig;
  } catch (e) {
    if (fallbackToDefault) {
      return defaultConfig;
    }

    if (e instanceof Error) {
      console.error(`Cannot run Thymian CLI because of: ${e.message}`);

      if (e.cause) {
        console.error(e.cause);
      }
    }
    process.exit(2);
  }
}
