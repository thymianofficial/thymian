import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Config } from '@oclif/core';
import { captureOutput } from '@oclif/test';
import {
  defaultConfig,
  prompts,
  type ThymianInitPhases,
} from '@thymian/common-cli';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

process.env.OCLIF_TEST_ROOT = fileURLToPath(new URL('../../', import.meta.url));

import Init from '../../src/commands/init.js';
import { loadOclifConfigWithPlugins } from '../support/oclif-config.js';

const PETSTORE = [
  'openapi: "3.0.0"',
  'info:',
  '  title: Petstore',
  '  version: 1.0.0',
  'paths: {}',
].join('\n');

const HAR = '{"log":{"entries":[]}}';

const EXISTING = 'plugins:\n  "@thymian/plugin-openapi": {}\n';

const BASELINE_CONFIG = {
  '@thymian/plugin-openapi': {},
  '@thymian/plugin-http-linter': {},
  '@thymian/plugin-reporter': { options: { formatters: {} } },
  '@thymian/plugin-request-dispatcher': {},
  '@thymian/plugin-http-tester': {},
  '@thymian/plugin-sampler': {},
  '@thymian/plugin-http-analyzer': {},
};

/** The installed plugins, as `bin/run.js` loads them without a config. */
const oclifConfig = await loadOclifConfigWithPlugins(
  Object.keys(defaultConfig.plugins),
);
const cacheDirKey = oclifConfig.scopedEnvVarKey('CACHE_DIR');
const runHook = Config.prototype.runHook;
const stdinTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');

function exitCode(error: Error | undefined): number {
  return (
    (error as { oclif?: { exit?: number } } | undefined)?.oclif?.exit ??
    Number(process.exitCode ?? 0)
  );
}

function readConfig(file: string): Record<string, unknown> {
  return parse(readFileSync(file, 'utf-8')) as Record<string, unknown>;
}

/**
 * Plugins that answer `thymian.init` beside the installed ones, as if they
 * were installed. On the prototype, because `Command.run` loads a fresh Config
 * from the one it is given. Listed in reverse, so a test sees that `init`
 * orders them itself.
 */
function installPlugins(plugins: Record<string, ThymianInitPhases>): void {
  vi.spyOn(Config.prototype, 'runHook').mockImplementation(async function (
    this: Config,
    event,
    options,
    ...rest
  ) {
    const result = await runHook.call(this, event, options, ...rest);

    if (event === 'thymian.init') {
      for (const [name, phases] of Object.entries(plugins).reverse()) {
        result.successes.push({
          plugin: { name } as never,
          result: phases as never,
        });
      }
    }

    return result;
  } as Config['runHook']);
}

describe('init (integration)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(os.tmpdir(), 'thymian-init-'));
    // Never the user's cache: a failing run writes an error record there.
    process.env[cacheDirKey] = join(tmpDir, '.cache');
    // Without a TTY on stdin, init is non-interactive.
    Object.defineProperty(process.stdin, 'isTTY', {
      value: false,
      configurable: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(tmpDir, { recursive: true, force: true });
    delete process.env[cacheDirKey];
    process.exitCode = undefined;
    if (stdinTTY) {
      Object.defineProperty(process.stdin, 'isTTY', stdinTTY);
    } else {
      delete (process.stdin as { isTTY?: boolean }).isTTY;
    }
  });

  /** A fresh project folder holding the given files. */
  function project(files: Record<string, string> = {}): string {
    const dir = join(tmpDir, 'project');
    mkdirSync(dir, { recursive: true });
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), content);
    }
    return dir;
  }

  function run(dir: string, argv: string[] = []) {
    return captureOutput(
      () => Init.run(['--cwd', dir, '--no-guidance', ...argv], oclifConfig),
      { stripAnsi: true },
    );
  }

  describe('without a TTY', () => {
    it('writes a config with the one spec, the default rule sets, ruleSeverity error and only the baseline plugins', async () => {
      const dir = project({ 'openapi.yaml': PETSTORE });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(readConfig(join(dir, 'thymian.config.yaml'))).toEqual({
        specifications: [{ type: 'openapi', location: 'openapi.yaml' }],
        ruleSets: [
          '@thymian/rules-rfc-9110',
          '@thymian/rules-api-description-validation',
          '@thymian/rules-rfc-6265bis',
          '@thymian/rules-rfc-6797',
        ],
        ruleSeverity: 'error',
        plugins: BASELINE_CONFIG,
      });
    });

    it('puts several specs into one config', async () => {
      const dir = project({
        'petstore.yaml': PETSTORE,
        'apis/orders.yaml': PETSTORE,
      });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(existsSync(join(dir, 'thymian.config.yaml'))).toBe(true);
      expect(
        readConfig(join(dir, 'thymian.config.yaml')).specifications,
      ).toEqual([
        { type: 'openapi', location: 'apis/orders.yaml' },
        { type: 'openapi', location: 'petstore.yaml' },
      ]);
    });

    it('makes every .har file a traffic entry of type har, and selects plugin-har because of them', async () => {
      const dir = project({
        'openapi.yaml': PETSTORE,
        'session.har': HAR,
        'recordings/checkout.har': HAR,
      });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      const config = readConfig(join(dir, 'thymian.config.yaml'));
      expect(config.traffic).toEqual([
        { type: 'har', location: 'recordings/checkout.har' },
        { type: 'har', location: 'session.har' },
      ]);
      expect(config.plugins).toEqual({
        ...BASELINE_CONFIG,
        '@thymian/plugin-har': {},
      });
    });

    it('writes the generate config-style header, naming thymian init', async () => {
      const dir = project({ 'openapi.yaml': PETSTORE, 'session.har': HAR });

      await run(dir);

      const header = readFileSync(join(dir, 'thymian.config.yaml'), 'utf-8')
        .split('\n')
        .filter((line) => line.startsWith('#'));
      expect(header).toEqual([
        '# Thymian Configuration',
        '# Generated by `thymian init`',
        '#',
        '# Specification: openapi:openapi.yaml',
        '# Traffic: har:session.har',
        '#',
        '# Each `ruleSets` entry may be a bare package name (which uses that',
        "# package's `recommended` profile — the curated, noise-tuned defaults)",
        '# or an object `{ name, profile }` to opt into `strict` (spec-faithful',
        '# shipped defaults) or `minimal`.',
        '#',
        '# For documentation, see: https://thymian.dev/references/configuration/',
        '#',
        '# Run `thymian lint` to validate your API specification.',
        '# Run `thymian test` to test a live API against the specification.',
        '#',
      ]);
    });

    it('lists the found locations, and only them, before the config is written', async () => {
      const dir = project({ 'openapi.yaml': PETSTORE, 'session.har': HAR });

      const { stderr } = await run(dir);

      const listed = stderr.indexOf(
        'Thymian can work with these files in your project:',
      );
      expect(listed).toBeGreaterThanOrEqual(0);
      expect(stderr).toContain(
        [
          'Thymian can work with these files in your project:',
          '  openapi.yaml',
          '  session.har',
        ].join('\n'),
      );
      expect(stderr).not.toContain('@thymian/plugin-');
      expect(stderr.indexOf('Configuration written to')).toBeGreaterThan(
        listed,
      );
    });

    it('writes to --output', async () => {
      const dir = project({ 'openapi.yaml': PETSTORE });

      const { error, stderr } = await run(dir, ['--output', 'my.config.yaml']);

      expect(exitCode(error)).toBe(0);
      expect(stderr).toContain('Configuration written to my.config.yaml');
      expect(existsSync(join(dir, 'my.config.yaml'))).toBe(true);
      expect(existsSync(join(dir, 'thymian.config.yaml'))).toBe(false);
    });

    it('never discovers files under node_modules, .git or gitignored paths', async () => {
      const dir = project({
        'openapi.yaml': PETSTORE,
        'node_modules/some-dep/openapi.yaml': PETSTORE,
        'node_modules/some-dep/fixture.har': HAR,
        '.git/stale.har': HAR,
        '.gitignore': 'tmp/\n',
        'tmp/scratch.har': HAR,
        'tmp/openapi.yaml': PETSTORE,
      });

      const { error, stderr } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(stderr).not.toMatch(/node_modules|\.git\/|tmp\//);
      const config = readConfig(join(dir, 'thymian.config.yaml'));
      expect(config.specifications).toEqual([
        { type: 'openapi', location: 'openapi.yaml' },
      ]);
      expect(config).not.toHaveProperty('traffic');
      expect(config.plugins).not.toHaveProperty('@thymian/plugin-har');
    });
  });

  describe('an existing target config without a TTY', () => {
    it('exits 1 before anything is searched, and writes nothing', async () => {
      const discover = vi.fn(async () => []);
      installPlugins({ watcher: { discover } });
      const dir = project({
        'openapi.yaml': PETSTORE,
        'thymian.config.yaml': EXISTING,
      });

      const { error, stderr } = await run(dir);

      expect(exitCode(error)).toBe(1);
      expect(error?.message).toContain('already exists');
      expect(discover).not.toHaveBeenCalled();
      expect(stderr).not.toContain('openapi.yaml');
      expect(readFileSync(join(dir, 'thymian.config.yaml'), 'utf-8')).toBe(
        EXISTING,
      );
    });

    it('exits 1 for an existing --output file, and writes nothing', async () => {
      const discover = vi.fn(async () => []);
      installPlugins({ watcher: { discover } });
      const dir = project({
        'openapi.yaml': PETSTORE,
        'my.config.yaml': EXISTING,
      });

      const { error } = await run(dir, ['--output', 'my.config.yaml']);

      expect(exitCode(error)).toBe(1);
      expect(discover).not.toHaveBeenCalled();
      expect(readFileSync(join(dir, 'my.config.yaml'), 'utf-8')).toBe(EXISTING);
      expect(existsSync(join(dir, 'thymian.config.yaml'))).toBe(false);
    });
  });

  describe('nothing usable found, without a TTY', () => {
    it('writes a config without specifications, and says nothing about it', async () => {
      const dir = project();

      const { error, stdout, stderr } = await run(dir);

      expect(exitCode(error)).toBe(0);
      const config = readConfig(join(dir, 'thymian.config.yaml'));
      expect(config).not.toHaveProperty('specifications');
      expect(config.ruleSets).toEqual(defaultConfig.ruleSets);
      expect(config.plugins).toEqual(BASELINE_CONFIG);
      expect(stdout).toBe('');
      expect(stderr).not.toMatch(/specification|nothing|discover|no files/i);
      expect(stderr).not.toContain(
        'Thymian can work with these files in your project:',
      );
    });

    it('writes a config without specifications from HAR traffic alone', async () => {
      const dir = project({ 'session.har': HAR });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      const config = readConfig(join(dir, 'thymian.config.yaml'));
      expect(config).not.toHaveProperty('specifications');
      expect(config.traffic).toEqual([
        { type: 'har', location: 'session.har' },
      ]);
      expect(config.plugins).toEqual({
        ...BASELINE_CONFIG,
        '@thymian/plugin-har': {},
      });
    });
  });

  describe('plugins taking part through the init hook', () => {
    it('runs the phases in the fixed plugin order and prints their suggestions on stdout', async () => {
      const calls: string[] = [];
      const plugin = (name: string): ThymianInitPhases => ({
        async discover() {
          calls.push(`${name}:discover`);
          return [
            {
              plugin: name,
              kind: 'spectral-ruleset',
              location: `.${name}.yaml`,
            },
          ];
        },
        async configure() {
          calls.push(`${name}:configure`);
          return {
            pluginName: name,
            configuration: { options: { from: name } },
            suggestions: [
              { kind: 'command', command: `${name} lint`, why: 'lint it' },
            ],
          };
        },
        async afterWrite({ cwd, configPaths }) {
          calls.push(`${name}:afterWrite`);
          // The config is on disk by now.
          expect(existsSync(join(cwd, configPaths[0]!))).toBe(true);
          return {
            suggestions: [{ kind: 'manual', text: `Tell ${name} about it.` }],
            filesWritten: [],
          };
        },
      });
      installPlugins({ alpha: plugin('alpha'), zeta: plugin('zeta') });
      const dir = project({ 'openapi.yaml': PETSTORE });

      const { error, stdout } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(calls).toEqual([
        'alpha:discover',
        'zeta:discover',
        'alpha:configure',
        'zeta:configure',
        'alpha:afterWrite',
        'zeta:afterWrite',
      ]);
      expect(stdout).toBe(
        [
          'Left to do:',
          '  alpha lint — lint it',
          '  zeta lint — lint it',
          '  Tell alpha about it.',
          '  Tell zeta about it.',
          '',
        ].join('\n'),
      );
      expect(
        readConfig(join(dir, 'thymian.config.yaml')).plugins,
      ).toMatchObject({
        alpha: { options: { from: 'alpha' } },
        zeta: { options: { from: 'zeta' } },
      });
    });

    it('leaves a plugin without a Discovery out of the config, and never configures it', async () => {
      const configure = vi.fn();
      const afterWrite = vi.fn();
      installPlugins({
        quiet: { discover: async () => [], configure, afterWrite },
      });
      const dir = project({ 'openapi.yaml': PETSTORE });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(configure).not.toHaveBeenCalled();
      expect(afterWrite).not.toHaveBeenCalled();
      expect(readConfig(join(dir, 'thymian.config.yaml')).plugins).toEqual(
        BASELINE_CONFIG,
      );
    });

    it('fails clearly, naming the plugin, when a plugin prompts without a TTY', async () => {
      installPlugins({
        nosy: {
          discover: async () => [
            {
              plugin: 'nosy',
              kind: 'har',
              location: 'x.har',
            },
          ],
          configure: async ({ interactive }) => {
            const answer = await prompts.runPrompts(
              () => prompts.input({ message: 'Which one?' }),
              { interactive, plugin: 'nosy' },
            );
            return {
              pluginName: 'nosy',
              configuration: { options: { answer } },
              suggestions: [],
            };
          },
        },
      });
      const dir = project({ 'openapi.yaml': PETSTORE });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(1);
      expect(error?.message).toContain('configure phase of nosy');
      expect(error?.message).toContain('non-interactive');
      expect(existsSync(join(dir, 'thymian.config.yaml'))).toBe(false);
    });

    it('fails clearly, naming the plugin, when a plugin prompts without runPrompts and without a TTY', async () => {
      installPlugins({
        rude: {
          discover: async () => [
            {
              plugin: 'rude',
              kind: 'har',
              location: 'x.har',
            },
          ],
          afterWrite: async () => {
            await prompts.confirm({ message: 'Go on?' });
            return { suggestions: [], filesWritten: [] };
          },
        },
      });
      const dir = project({ 'openapi.yaml': PETSTORE });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(1);
      expect(error?.message).toContain('afterWrite phase of rude');
      expect(error?.message).toContain('Go on?');
      expect(error?.message).toContain('not a TTY');
    });
  });
});
