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
  type ThymianNextStepsOptions,
} from '@thymian/common-cli';
import { ajv } from '@thymian/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

process.env.OCLIF_TEST_ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** A prompt as the stub saw it: its kind and its config. */
type AskedPrompt = {
  kind: string;
  message: string;
  default?: unknown;
  choices?: Array<{ name?: string; value: unknown; checked?: boolean }>;
  validate?: (value: string) => boolean | string;
};
type Answer = unknown | ((prompt: AskedPrompt) => unknown);

/**
 * The shared prompt helper, stubbed: a prompt whose message contains a key of
 * `answers` gets that answer, and is recorded in `asked`. `init`'s own prompts
 * and the plugins' prompts all go through it. An unanswered prompt fails the
 * run with a TTY, and reaches the real prompt, which refuses it, without one.
 */
const stub = vi.hoisted(() => ({
  answers: {} as Record<string, Answer>,
  asked: [] as AskedPrompt[],
}));

vi.mock('@thymian/common-cli/prompts', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@thymian/common-cli/prompts')>();
  const stubbed =
    (kind: 'checkbox' | 'confirm' | 'input' | 'select') =>
    async (config: Omit<AskedPrompt, 'kind'>) => {
      const key = Object.keys(stub.answers).find((text) =>
        config.message.includes(text),
      );
      if (key === undefined) {
        if (process.stdin.isTTY) {
          throw new Error(`Unanswered prompt: ${config.message}`);
        }
        return (actual[kind] as (c: unknown) => Promise<unknown>)(config);
      }
      const prompt = { kind, ...config };
      stub.asked.push(prompt);
      const answer = stub.answers[key];
      return typeof answer === 'function' ? answer(prompt) : answer;
    };

  return {
    ...actual,
    checkbox: stubbed('checkbox'),
    confirm: stubbed('confirm'),
    input: stubbed('input'),
    select: stubbed('select'),
  };
});

import Init from '../../src/commands/init.js';
import nextStepsHook from '../../src/hooks/next-steps.js';
import { loadOclifConfigWithPlugins } from '../support/oclif-config.js';

const PETSTORE = [
  'openapi: "3.0.0"',
  'info:',
  '  title: Petstore',
  '  version: 1.0.0',
  'paths: {}',
].join('\n');

const HAR = '{"log":{"entries":[]}}';

const RULESET = 'extends: spectral:oas\n';

/** The JSON Schema of the payload, as `thymian`'s npm package ships it. */
const payloadSchema = JSON.parse(
  readFileSync(new URL('../../schemas/init.schema.json', import.meta.url), {
    encoding: 'utf-8',
  }),
) as object;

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
    if (event === 'thymian.next-steps') {
      const result = await nextStepsHook({
        ...(options as ThymianNextStepsOptions),
        config: this,
      });
      return { successes: [{ result, plugin: this.pjson }], failures: [] };
    }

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
    stub.answers = {};
    stub.asked = [];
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

  /** Run init in `dir`; with `nextSteps`, the Next Steps are printed too. */
  function run(dir: string, argv: string[] = [], nextSteps = false) {
    return captureOutput(
      () =>
        Init.run(
          ['--cwd', dir, ...(nextSteps ? [] : ['--no-guidance']), ...argv],
          oclifConfig,
        ),
      { stripAnsi: true },
    );
  }

  /** The lines of the Next Steps block on stderr, its heading first. */
  function nextStepsOf(stderr: string): string[] {
    const lines = stderr
      .slice(stderr.indexOf('\nNext steps:\n') + 1)
      .split('\n');
    const end = lines.findIndex((line, i) => i > 0 && !line.startsWith('  '));
    return stderr.includes('\nNext steps:\n')
      ? lines.slice(0, end === -1 ? undefined : end)
      : [];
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

  describe('with a TTY', () => {
    /** Run with a TTY on stdin, answering the prompts with `answers`. */
    function answering(answers: Record<string, Answer> = {}): void {
      Object.defineProperty(process.stdin, 'isTTY', {
        value: true,
        configurable: true,
      });
      stub.answers = answers;
    }

    function asked(text: string): AskedPrompt | undefined {
      return stub.asked.find(({ message }) => message.includes(text));
    }

    /** Answer the file multi-select by unticking the files at `locations`. */
    const untick =
      (...locations: string[]) =>
      ({ choices }: AskedPrompt) =>
        (choices ?? [])
          .filter(
            ({ checked, name }) => checked && !locations.includes(name ?? ''),
          )
          .map(({ value }) => value);

    describe('an existing config', () => {
      it('is asked about before anything is searched, with stop as the default, which writes nothing', async () => {
        const discover = vi.fn(async () => []);
        installPlugins({ watcher: { discover } });
        answering({
          'already exists': ({ default: choice }: AskedPrompt) => choice,
        });
        const dir = project({
          'openapi.yaml': PETSTORE,
          'thymian.config.yaml': EXISTING,
        });

        const { error, stderr } = await run(dir);

        expect(exitCode(error)).toBe(0);
        expect(stub.asked.map(({ message }) => message)).toEqual([
          'thymian.config.yaml already exists. What should init do?',
        ]);
        expect(
          asked('already exists')?.choices?.map(({ value }) => value),
        ).toEqual(['overwrite', 'new-path', 'stop']);
        expect(asked('already exists')?.default).toBe('stop');
        expect(discover).not.toHaveBeenCalled();
        expect(stderr).not.toContain('openapi.yaml');
        expect(readFileSync(join(dir, 'thymian.config.yaml'), 'utf-8')).toBe(
          EXISTING,
        );
      });

      it('is replaced on overwrite', async () => {
        answering({ 'already exists': 'overwrite', 'Use all': true });
        const dir = project({
          'openapi.yaml': PETSTORE,
          'thymian.config.yaml': EXISTING,
        });

        const { error } = await run(dir);

        expect(exitCode(error)).toBe(0);
        expect(
          readConfig(join(dir, 'thymian.config.yaml')).specifications,
        ).toEqual([{ type: 'openapi', location: 'openapi.yaml' }]);
      });

      it('is asked about for --output too', async () => {
        answering({ 'already exists': 'overwrite', 'Use all': true });
        const dir = project({
          'openapi.yaml': PETSTORE,
          'my.config.yaml': EXISTING,
        });

        const { error } = await run(dir, ['--output', 'my.config.yaml']);

        expect(exitCode(error)).toBe(0);
        expect(asked('already exists')?.message).toContain(
          'my.config.yaml already exists',
        );
        expect(readConfig(join(dir, 'my.config.yaml'))).toHaveProperty(
          'specifications',
        );
      });

      it('is left unchanged when a new path is given, and the config is written there', async () => {
        answering({
          'already exists': 'new-path',
          'Path of the new configuration file': 'configs/new.config.yaml',
          'Use all': true,
        });
        const dir = project({
          'openapi.yaml': PETSTORE,
          'thymian.config.yaml': EXISTING,
          'configs/.keep': '',
        });

        const { error, stderr } = await run(dir);

        expect(exitCode(error)).toBe(0);
        expect(readFileSync(join(dir, 'thymian.config.yaml'), 'utf-8')).toBe(
          EXISTING,
        );
        expect(
          readConfig(join(dir, 'configs/new.config.yaml')).specifications,
        ).toEqual([{ type: 'openapi', location: 'openapi.yaml' }]);
        expect(stderr).toContain(
          `Configuration written to ${join('configs', 'new.config.yaml')}`,
        );
        const validate = asked('Path of the new configuration file')?.validate;
        expect(validate?.('thymian.config.yaml')).toContain('exists too');
        expect(validate?.('missing/new.config.yaml')).toContain(
          'does not exist',
        );
        expect(validate?.('other.config.yaml')).toBe(true);
      });
    });

    it('lists the found files by location only, and asks only "Use all of them?", defaulting to yes', async () => {
      answering({ 'Use all': ({ default: yes }: AskedPrompt) => yes });
      const dir = project({ 'openapi.yaml': PETSTORE, 'session.har': HAR });

      const { error, stderr } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(stderr).toContain(
        [
          'Thymian can work with these files in your project:',
          '  openapi.yaml',
          '  session.har',
        ].join('\n'),
      );
      expect(stub.asked).toEqual([
        expect.objectContaining({
          kind: 'confirm',
          message: 'Use all of them?',
          default: true,
        }),
      ]);
      const config = readConfig(join(dir, 'thymian.config.yaml'));
      expect(config.specifications).toEqual([
        { type: 'openapi', location: 'openapi.yaml' },
      ]);
      expect(config.traffic).toEqual([
        { type: 'har', location: 'session.har' },
      ]);
    });

    it('puts several specs into one config, asking no other question', async () => {
      answering({ 'Use all': true });
      const dir = project({
        'petstore.yaml': PETSTORE,
        'apis/orders.yaml': PETSTORE,
      });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(stub.asked.map(({ message }) => message)).toEqual([
        'Use all of them?',
      ]);
      expect(readConfig(join(dir, 'thymian.config.yaml'))).toEqual({
        specifications: [
          { type: 'openapi', location: 'apis/orders.yaml' },
          { type: 'openapi', location: 'petstore.yaml' },
        ],
        ruleSets: defaultConfig.ruleSets,
        ruleSeverity: 'error',
        plugins: BASELINE_CONFIG,
      });
    });

    it('on no, offers every found file pre-checked, and leaves an unticked one out', async () => {
      answering({
        'Use all': false,
        'Which files': untick('apis/orders.yaml'),
      });
      const dir = project({
        'petstore.yaml': PETSTORE,
        'apis/orders.yaml': PETSTORE,
        'session.har': HAR,
      });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      const select = asked('Which files');
      expect(select?.kind).toBe('checkbox');
      expect(
        select?.choices?.map(({ name, checked }) => ({ name, checked })),
      ).toEqual([
        { name: 'apis/orders.yaml', checked: true },
        { name: 'petstore.yaml', checked: true },
        { name: 'session.har', checked: true },
      ]);
      const config = readConfig(join(dir, 'thymian.config.yaml'));
      expect(config.specifications).toEqual([
        { type: 'openapi', location: 'petstore.yaml' },
      ]);
      expect(config.traffic).toEqual([
        { type: 'har', location: 'session.har' },
      ]);
    });

    it('leaves plugin-har out when every HAR file is unticked', async () => {
      answering({
        'Use all': false,
        'Which files': untick('session.har', 'recordings/checkout.har'),
      });
      const dir = project({
        'openapi.yaml': PETSTORE,
        'session.har': HAR,
        'recordings/checkout.har': HAR,
      });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      const config = readConfig(join(dir, 'thymian.config.yaml'));
      expect(config).not.toHaveProperty('traffic');
      expect(config.plugins).toEqual(BASELINE_CONFIG);
    });

    it('leaves plugin-spectral out when its ruleset is unticked, and never runs its configure or afterWrite phase', async () => {
      const configure = vi.fn();
      const afterWrite = vi.fn();
      installPlugins({
        '@thymian/plugin-spectral': {
          discover: async () => [
            {
              plugin: '@thymian/plugin-spectral',
              kind: 'spectral-ruleset',
              location: '.spectral.yaml',
            },
          ],
          configure,
          afterWrite,
        },
      });
      answering({ 'Use all': false, 'Which files': untick('.spectral.yaml') });
      const dir = project({ 'openapi.yaml': PETSTORE });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(asked('Which files')?.choices?.map(({ name }) => name)).toContain(
        '.spectral.yaml',
      );
      expect(configure).not.toHaveBeenCalled();
      expect(afterWrite).not.toHaveBeenCalled();
      expect(readConfig(join(dir, 'thymian.config.yaml')).plugins).toEqual(
        BASELINE_CONFIG,
      );
    });

    it('writes a config without specifications when every spec is unticked', async () => {
      answering({
        'Use all': false,
        'Which files': untick('petstore.yaml', 'apis/orders.yaml'),
      });
      const dir = project({
        'petstore.yaml': PETSTORE,
        'apis/orders.yaml': PETSTORE,
        'session.har': HAR,
      });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      const config = readConfig(join(dir, 'thymian.config.yaml'));
      expect(config).not.toHaveProperty('specifications');
      expect(config.traffic).toEqual([
        { type: 'har', location: 'session.har' },
      ]);
    });

    it('lists nothing and asks nothing when nothing is found', async () => {
      answering();
      const dir = project();

      const { error, stderr } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(stub.asked).toEqual([]);
      expect(stderr).not.toContain(
        'Thymian can work with these files in your project:',
      );
      expect(readConfig(join(dir, 'thymian.config.yaml'))).not.toHaveProperty(
        'specifications',
      );
    });

    it("answers a plugin's own prompt through the same stub", async () => {
      installPlugins({
        nosy: {
          discover: async () => [
            { plugin: 'nosy', kind: 'har', location: 'x.har' },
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
      answering({ 'Use all': true, 'Which one?': 'this one' });
      const dir = project({ 'openapi.yaml': PETSTORE });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(
        readConfig(join(dir, 'thymian.config.yaml')).plugins,
      ).toMatchObject({ nosy: { options: { answer: 'this one' } } });
    });
  });

  describe('a .spectral.yaml', () => {
    const INSTALL = 'npm install --save-dev @stoplight/spectral-cli';
    const LINT =
      'npx spectral lint api/petstore.yaml -f json -o ./spectral-report.json — produce the report the config reads';

    beforeEach(() => {
      // A PATH without Spectral, whatever the machine running the test has.
      vi.stubEnv('PATH', join(tmpDir, 'no-bin'));
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    /** Run with a TTY on stdin, unticking the files at `locations`. */
    function unticking(...locations: string[]): void {
      Object.defineProperty(process.stdin, 'isTTY', {
        value: true,
        configurable: true,
      });
      stub.answers = {
        'Use all': false,
        'Which files': ({ choices }: AskedPrompt) =>
          (choices ?? [])
            .filter(({ name }) => !locations.includes(name ?? ''))
            .map(({ value }) => value),
      };
    }

    it('is a file init lists, which puts plugin-spectral and its report into the config, and suggests installing Spectral and running npx spectral lint', async () => {
      const dir = project({
        'api/petstore.yaml': PETSTORE,
        '.spectral.yaml': RULESET,
      });

      const { error, stderr, stdout } = await run(dir, [], true);

      expect(exitCode(error)).toBe(0);
      expect(stderr).toContain(
        [
          'Thymian can work with these files in your project:',
          '  api/petstore.yaml',
          '  .spectral.yaml',
        ].join('\n'),
      );
      const config = readConfig(join(dir, 'thymian.config.yaml'));
      expect(config.reports).toEqual([
        { type: 'spectral', location: './spectral-report.json' },
      ]);
      expect(config.plugins).toEqual({
        ...BASELINE_CONFIG,
        '@thymian/plugin-spectral': {},
      });
      expect(stdout).toBe('');
      expect(nextStepsOf(stderr).slice(0, 3)).toEqual([
        'Next steps:',
        `  ${INSTALL} — Spectral is not installed`,
        `  ${LINT}`,
      ]);
      expect(existsSync(join(dir, 'node_modules'))).toBe(false);
      expect(existsSync(join(dir, 'spectral-report.json'))).toBe(false);
    });

    it('suggests no install when Spectral is installed in node_modules/.bin', async () => {
      const dir = project({
        'api/petstore.yaml': PETSTORE,
        '.spectral.yaml': RULESET,
        'node_modules/.bin/spectral': '',
      });

      const { error, stderr } = await run(dir, [], true);

      expect(exitCode(error)).toBe(0);
      expect(nextStepsOf(stderr).join('\n')).not.toContain(INSTALL);
      expect(nextStepsOf(stderr)).toContain(`  ${LINT}`);
    });

    it('suggests no install when package.json depends on Spectral', async () => {
      const dir = project({
        'api/petstore.yaml': PETSTORE,
        '.spectral.yaml': RULESET,
        'package.json': JSON.stringify({
          devDependencies: { '@stoplight/spectral-cli': '^6.0.0' },
        }),
      });

      const { error, stderr } = await run(dir, [], true);

      expect(exitCode(error)).toBe(0);
      expect(nextStepsOf(stderr).join('\n')).not.toContain(INSTALL);
      expect(nextStepsOf(stderr)).toContain(`  ${LINT}`);
    });

    it('suggests no install when Spectral is on PATH', async () => {
      const executable =
        process.platform === 'win32' ? 'spectral.cmd' : 'spectral';
      const bin = join(tmpDir, 'bin');
      mkdirSync(bin);
      writeFileSync(join(bin, executable), '#!/bin/sh\n', { mode: 0o755 });
      vi.stubEnv('PATH', bin);
      const dir = project({
        'api/petstore.yaml': PETSTORE,
        '.spectral.yaml': RULESET,
      });

      const { error, stderr } = await run(dir, [], true);

      expect(exitCode(error)).toBe(0);
      expect(nextStepsOf(stderr).join('\n')).not.toContain(INSTALL);
      expect(nextStepsOf(stderr)).toContain(`  ${LINT}`);
    });

    it('lints only the chosen specs', async () => {
      unticking('orders.yaml');
      const dir = project({
        'api/petstore.yaml': PETSTORE,
        'orders.yaml': PETSTORE,
        '.spectral.yaml': RULESET,
      });

      const { error, stderr } = await run(dir, [], true);

      expect(exitCode(error)).toBe(0);
      expect(nextStepsOf(stderr)).toContain(`  ${LINT}`);
    });

    it('unticked, leaves plugin-spectral out of the config, adds no report and suggests nothing', async () => {
      unticking('.spectral.yaml');
      const dir = project({
        'api/petstore.yaml': PETSTORE,
        '.spectral.yaml': RULESET,
      });

      const { error, stderr } = await run(dir, [], true);

      expect(exitCode(error)).toBe(0);
      const config = readConfig(join(dir, 'thymian.config.yaml'));
      expect(config).not.toHaveProperty('reports');
      expect(config.plugins).toEqual(BASELINE_CONFIG);
      expect(nextStepsOf(stderr).join('\n')).not.toContain('spectral');
    });

    it('without one, leaves plugin-spectral out of the config and adds no report', async () => {
      const dir = project({ 'api/petstore.yaml': PETSTORE });

      const { error, stderr } = await run(dir, [], true);

      expect(exitCode(error)).toBe(0);
      const config = readConfig(join(dir, 'thymian.config.yaml'));
      expect(config).not.toHaveProperty('reports');
      expect(config.plugins).not.toHaveProperty('@thymian/plugin-spectral');
      expect(nextStepsOf(stderr).join('\n')).not.toContain('spectral');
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
    it('runs the phases in the fixed plugin order and puts their suggestions first in the Next Steps', async () => {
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

      const { error, stderr } = await run(dir, [], true);

      expect(exitCode(error)).toBe(0);
      expect(calls).toEqual([
        'alpha:discover',
        'zeta:discover',
        'alpha:configure',
        'zeta:configure',
        'alpha:afterWrite',
        'zeta:afterWrite',
      ]);
      expect(nextStepsOf(stderr).slice(0, 5)).toEqual([
        'Next steps:',
        '  alpha lint — lint it',
        '  zeta lint — lint it',
        '  Tell alpha about it.',
        '  Tell zeta about it.',
      ]);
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

  describe('Next Steps', () => {
    it("follow a successful init on stderr, in one list: init's own steps first, then the Journey's", async () => {
      installPlugins({
        helper: {
          discover: async () => [
            { plugin: 'helper', kind: 'har', location: 'x.har' },
          ],
          configure: async () => ({
            pluginName: 'helper',
            configuration: {},
            suggestions: [
              { kind: 'command', command: 'helper setup', why: 'set it up' },
            ],
          }),
        },
      });
      const dir = project({ 'openapi.yaml': PETSTORE });

      const { error, stdout, stderr } = await run(dir, [], true);

      expect(exitCode(error)).toBe(0);
      expect(stdout).toBe('');
      expect(stderr).not.toContain('Left to do');
      expect(nextStepsOf(stderr)).toEqual([
        'Next steps:',
        '  helper setup — set it up',
        `  thymian validate --cwd ${dir} — check that the API description is valid`,
        `  thymian lint --cwd ${dir} — check the API description`,
      ]);
      expect(stderr.indexOf('Next steps:')).toBeGreaterThan(
        stderr.indexOf('Configuration written to'),
      );
    });

    it("never cuts init's own steps, nor lets them push the Journey's out", async () => {
      const own = ['one', 'two', 'three', 'four'];
      installPlugins({
        helper: {
          discover: async () => [
            { plugin: 'helper', kind: 'har', location: 'x.har' },
          ],
          configure: async () => ({
            pluginName: 'helper',
            configuration: {},
            suggestions: own.map((text) => ({ kind: 'manual', text })),
          }),
        },
      });
      const dir = project({ 'openapi.yaml': PETSTORE });

      const { error, stderr } = await run(dir, [], true);

      expect(exitCode(error)).toBe(0);
      const lines = nextStepsOf(stderr);
      expect(lines.slice(1, 5)).toEqual(own.map((text) => `  ${text}`));
      expect(lines.slice(5).map((line) => line.split(' --')[0])).toEqual([
        '  thymian validate',
        '  thymian lint',
      ]);
    });
  });

  describe('--json', () => {
    beforeEach(() => {
      // A PATH without Spectral, whatever the machine running the test has.
      vi.stubEnv('PATH', join(tmpDir, 'no-bin'));
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    const FOUND = {
      'api/petstore.yaml': PETSTORE,
      'recordings/session.har': HAR,
      '.spectral.yaml': RULESET,
    };

    /** stdout, parsed and checked against the shipped JSON Schema. */
    function payloadOf(stdout: string): unknown {
      const payload = JSON.parse(stdout) as unknown;
      expect(
        ajv.validate(payloadSchema, payload),
        ajv.errorsText(ajv.errors),
      ).toBe(true);
      return payload;
    }

    it('never prompts, even with a TTY, and prints one Command Document that validates against the shipped schema', async () => {
      Object.defineProperty(process.stdin, 'isTTY', {
        value: true,
        configurable: true,
      });
      const dir = project(FOUND);

      const { error, stdout } = await run(dir, ['--json']);

      expect(exitCode(error)).toBe(0);
      expect(stub.asked).toEqual([]);
      expect(stdout.endsWith('}\n')).toBe(true);
      expect(payloadOf(stdout)).toEqual({
        discoveries: [
          {
            plugin: '@thymian/plugin-openapi',
            kind: 'openapi',
            location: 'api/petstore.yaml',
          },
          {
            plugin: '@thymian/plugin-har',
            kind: 'har',
            location: 'recordings/session.har',
          },
          {
            plugin: '@thymian/plugin-spectral',
            kind: 'spectral-ruleset',
            location: '.spectral.yaml',
          },
        ],
        written: ['thymian.config.yaml'],
        suggestions: [
          {
            kind: 'command',
            command: 'npm install --save-dev @stoplight/spectral-cli',
            why: 'Spectral is not installed',
          },
          {
            kind: 'command',
            command:
              'npx spectral lint api/petstore.yaml -f json -o ./spectral-report.json',
            why: 'produce the report the config reads',
          },
        ],
      });
      expect(existsSync(join(dir, 'thymian.config.yaml'))).toBe(true);
    });

    it('carries the same Discoveries, written files and suggestions as the text output', async () => {
      const text = await run(project(FOUND), [], true);
      rmSync(join(tmpDir, 'project'), { recursive: true });
      const json = await run(project(FOUND), ['--json']);

      expect(exitCode(text.error)).toBe(0);
      expect(exitCode(json.error)).toBe(0);
      const payload = payloadOf(json.stdout) as {
        discoveries: Array<{ location: string }>;
        written: string[];
        suggestions: Array<{ command: string; why: string } | { text: string }>;
      };
      expect(text.stderr).toContain(
        [
          'Thymian can work with these files in your project:',
          ...payload.discoveries.map(({ location }) => `  ${location}`),
        ].join('\n'),
      );
      for (const file of payload.written) {
        expect(text.stderr).toContain(`Configuration written to ${file}`);
      }
      expect(
        nextStepsOf(text.stderr).slice(1, payload.suggestions.length + 1),
      ).toEqual(
        payload.suggestions.map((suggestion) =>
          'command' in suggestion
            ? `  ${suggestion.command} — ${suggestion.why}`
            : `  ${suggestion.text}`,
        ),
      );
      expect(text.stdout).toBe('');
    });

    it('keeps the Discoveries and the Next Steps, its own steps first, on stderr, and stdout to the one document', async () => {
      const dir = project(FOUND);

      const { error, stdout, stderr } = await run(dir, ['--json'], true);

      expect(exitCode(error)).toBe(0);
      const payload = payloadOf(stdout) as {
        suggestions: Array<{ command: string }>;
      };
      expect(stderr).toContain(
        'Thymian can work with these files in your project:',
      );
      expect(nextStepsOf(stderr)[1]).toContain(payload.suggestions[0]!.command);
    });

    it('lists only the config in written, at --output', async () => {
      const dir = project({ 'openapi.yaml': PETSTORE });

      const { error, stdout } = await run(dir, [
        '--json',
        '--output',
        'my.config.yaml',
      ]);

      expect(exitCode(error)).toBe(0);
      expect(payloadOf(stdout)).toMatchObject({
        written: ['my.config.yaml'],
      });
    });

    it('ends in the Error Document with exit 2 for an existing config, and writes nothing', async () => {
      const dir = project({
        'openapi.yaml': PETSTORE,
        'thymian.config.yaml': EXISTING,
      });

      const { error, stdout } = await run(dir, ['--json']);

      expect(exitCode(error)).toBe(2);
      const document = JSON.parse(stdout) as { error: { message: string } };
      expect(document.error.message).toContain('already exists');
      expect(readFileSync(join(dir, 'thymian.config.yaml'), 'utf-8')).toBe(
        EXISTING,
      );
    });

    it('ends in the Error Document with exit 2 when a plugin prompts, naming the plugin and --json', async () => {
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
      Object.defineProperty(process.stdin, 'isTTY', {
        value: true,
        configurable: true,
      });
      const dir = project({ 'openapi.yaml': PETSTORE });

      const { error, stdout } = await run(dir, ['--json']);

      expect(exitCode(error)).toBe(2);
      const document = JSON.parse(stdout) as { error: { message: string } };
      expect(document.error.message).toContain('configure phase of nosy');
      expect(document.error.message).toContain('--json');
      expect(document.error.message).not.toContain('TTY');
      expect(existsSync(join(dir, 'thymian.config.yaml'))).toBe(false);
    });

    it('ends in the Error Document with exit 2 when a plugin prompts without runPrompts', async () => {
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

      const { error, stdout } = await run(dir, ['--json']);

      expect(exitCode(error)).toBe(2);
      const document = JSON.parse(stdout) as { error: { message: string } };
      expect(document.error.message).toContain('afterWrite phase of rude');
      expect(document.error.message).toContain('under --json');
    });
  });
});
