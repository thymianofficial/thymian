import { spawn, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { render } from 'cli-testing-library';
import { afterEach, beforeEach } from 'vitest';

import { getCleanEnv } from './env-utils.js';

export const fixturesDir = join(import.meta.dirname, '..', 'fixtures');

/**
 * The workspace build's entry script. `local` mode spawns it with Node, so a
 * replay needs a build and nothing else: no registry, no global install.
 */
const localEntryScript = join(
  import.meta.dirname,
  '..',
  '..',
  'packages',
  'thymian',
  'bin',
  'run.js',
);

export type InstallationMode = 'npx' | 'global' | 'local';
const validModes: InstallationMode[] = ['npx', 'global', 'local'];
const rawMode = process.env.THYMIAN_E2E_MODE || 'npx';
if (!validModes.includes(rawMode as InstallationMode)) {
  throw new Error(
    `Invalid THYMIAN_E2E_MODE: '${rawMode}'. Must be one of: ${validModes.join(', ')}`,
  );
}
export const installationMode: InstallationMode = rawMode as InstallationMode;

const isWindows = process.platform === 'win32';
const npxCmd = isWindows ? 'npx.cmd' : 'npx';

export interface ExecThymianResult {
  stdout: string;
  stderr: string;
  output: string;
  exitCode: number | null;
}

/**
 * npx fetches `thymian@<e2e version>`, which exists only on the local
 * Verdaccio registry, so the registry is passed to that call explicitly.
 */
function getNpxEnv(): Record<string, string> {
  const registry = process.env.THYMIAN_E2E_REGISTRY;
  if (!registry) {
    throw new Error(
      'THYMIAN_E2E_REGISTRY must be set by the global setup before npx mode can run.',
    );
  }
  return { ...getCleanEnv(), npm_config_registry: registry };
}

/**
 * Resolve the command and argument list for the current installation mode.
 */
function resolveThymianCommand(args: string[]): {
  cmd: string;
  argv: string[];
  env: Record<string, string>;
} {
  const version = thymianVersion();
  switch (installationMode) {
    case 'npx':
      return {
        cmd: npxCmd,
        argv: ['--yes', `thymian@${version}`, ...args],
        env: getNpxEnv(),
      };
    case 'global':
      return {
        cmd: process.env.THYMIAN_E2E_GLOBAL_BIN ?? 'thymian',
        argv: args,
        env: getCleanEnv(),
      };
    case 'local':
      return {
        cmd: process.execPath,
        argv: [localEntryScript, ...args],
        env: getCleanEnv(),
      };
  }
}

/**
 * The version the thymian binary reports: the one the global setup installed,
 * else the workspace build's own.
 */
function thymianVersion(): string {
  return (
    process.env.THYMIAN_E2E_VERSION ||
    (JSON.parse(
      readFileSync(
        join(
          import.meta.dirname,
          '..',
          '..',
          'packages',
          'thymian',
          'package.json',
        ),
        'utf-8',
      ),
    ).version as string)
  );
}

/**
 * The thymian binary for the current installation mode, as a command, the
 * arguments that precede the user's own, and the version it reports.
 */
export function resolveThymianBinary(): {
  cmd: string;
  args: string[];
  env: Record<string, string>;
  version: string;
} {
  const { cmd, argv, env } = resolveThymianCommand([]);
  return { cmd, args: argv, env, version: thymianVersion() };
}

/**
 * Spawn thymian synchronously and return the raw SpawnSyncReturns result.
 */
function spawnThymian(
  args: string[],
  opts: { cwd?: string } = {},
): SpawnSyncReturns<string> {
  const { cmd, argv, env } = resolveThymianCommand(args);
  return spawnSync(cmd, argv, {
    cwd: opts.cwd,
    env,
    encoding: 'utf-8',
    timeout: 90_000,
  });
}

export function execThymian(
  args: string[],
  opts: { cwd?: string; allowFailure?: boolean } = {},
): string {
  const result = execThymianRaw(args, opts);
  return result.output;
}

export function execThymianRaw(
  args: string[],
  opts: { cwd?: string; allowFailure?: boolean } = {},
): ExecThymianResult {
  const result = spawnThymian(args, opts);
  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  const output = stdout + stderr;
  if (result.status !== 0) {
    console.warn(
      `execThymian exited with status ${result.status ?? 'unknown'}`,
    );
    if (output) {
      console.warn(output);
    }
    if (opts.allowFailure) {
      return { stdout, stderr, output, exitCode: result.status };
    }
    const err = new Error(
      `execThymian failed with status ${result.status ?? 'unknown'}.\n\nOutput:\n${output}`,
    );
    throw err;
  }
  return { stdout, stderr, output, exitCode: result.status };
}

/**
 * Async version of execThymianRaw that uses `spawn` instead of `spawnSync`.
 * This keeps the Node.js event loop running, which is essential when the test
 * process also hosts a server that the spawned CLI process needs to reach.
 */
export function execThymianRawAsync(
  args: string[],
  opts: { cwd?: string; allowFailure?: boolean } = {},
): Promise<ExecThymianResult> {
  const { cmd, argv, env } = resolveThymianCommand(args);

  const timeoutMs = 90_000;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  return new Promise<ExecThymianResult>((resolve, reject) => {
    const child = spawn(cmd, argv, {
      cwd: opts.cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      signal: controller.signal,
    });

    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];

    if (child.stdout) {
      child.stdout.setEncoding('utf-8');
      child.stdout.on('data', (chunk: string) => stdoutChunks.push(chunk));
    }

    if (child.stderr) {
      child.stderr.setEncoding('utf-8');
      child.stderr.on('data', (chunk: string) => stderrChunks.push(chunk));
    }

    child.on('error', (err) => {
      clearTimeout(timeoutId);
      const stdout = stdoutChunks.join('');
      const stderr = stderrChunks.join('');
      const output = stdout + stderr;

      if (controller.signal.aborted) {
        if (opts.allowFailure) {
          resolve({ stdout, stderr, output, exitCode: null });
          return;
        }
        reject(
          new Error(
            `execThymian timed out after ${timeoutMs}ms.\n\nOutput so far:\n${output}`,
          ),
        );
        return;
      }
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timeoutId);
      const stdout = stdoutChunks.join('');
      const stderr = stderrChunks.join('');
      const output = stdout + stderr;
      const exitCode = code;

      if (code !== 0) {
        console.warn(`execThymian exited with status ${code ?? 'unknown'}`);
        if (output) {
          console.warn(output);
        }
        if (opts.allowFailure) {
          resolve({ stdout, stderr, output, exitCode });
          return;
        }
        reject(
          new Error(
            `execThymian failed with status ${code ?? 'unknown'}.\n\nOutput:\n${output}`,
          ),
        );
        return;
      }
      resolve({ stdout, stderr, output, exitCode });
    });
  });
}

export interface ThymianResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

/**
 * Execute thymian and return stdout, stderr, and exitCode separately.
 * Never throws on non-zero exit — callers can assert on exitCode.
 */
export function execThymianResult(
  args: string[],
  opts: { cwd?: string } = {},
): ThymianResult {
  const result = spawnThymian(args, opts);
  return {
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    exitCode: result.status,
  };
}

export function renderThymian(args: string[], opts?: { cwd?: string }) {
  const { cmd, argv, env } = resolveThymianCommand(args);
  return render(cmd, argv, { ...opts, spawnOpts: { env } });
}

export function copyFixturesToTempDir(sourceDir: string, tempDir: string) {
  cpSync(sourceDir, tempDir, { recursive: true, force: true });
}

export function writeConfigToTempDir(
  tempDir: string,
  config: string,
  filename = 'thymian.config.yaml',
) {
  writeFileSync(join(tempDir, filename), config, 'utf-8');
}

/**
 * Write one sampler hook file into a temp workspace.
 *
 * The path is spelled out rather than derived: `.thymian/sampler/hooks` is the
 * documented default a user types, and these suites exist to check the
 * published contract rather than to agree with the implementation about it.
 */
export function writeSamplerHook(
  tempDir: string,
  name: string,
  source: string,
): void {
  const hooksDir = join(tempDir, '.thymian', 'sampler', 'hooks');

  mkdirSync(hooksDir, { recursive: true });
  writeFileSync(join(hooksDir, name), source, 'utf-8');
}

/**
 * Sets up and tears down a temporary directory for each test.
 * Returns a getter function that returns the current temp dir path.
 */
export function useTempDir(): () => string {
  let e2eTempDir = '';

  beforeEach(() => {
    e2eTempDir = mkdtempSync(join(tmpdir(), 'thymian-e2e-'));
    console.log(`Created e2e test temp dir: ${e2eTempDir}`);
  });

  afterEach(() => {
    console.log(`Removing e2e test temp dir: ${e2eTempDir}`);
    rmSync(e2eTempDir, { recursive: true, force: true });
  });

  return () => e2eTempDir;
}
