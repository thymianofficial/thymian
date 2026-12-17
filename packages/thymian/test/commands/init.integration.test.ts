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
import { fileURLToPath, pathToFileURL } from 'node:url';

import { Config, type Interfaces } from '@oclif/core';
import { captureOutput } from '@oclif/test';
import {
  defaultConfig,
  prompts,
  type ThymianInitHook,
  type ThymianInitPhases,
} from '@thymian/common-cli';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

process.env.OCLIF_TEST_ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** A prompt as the stub saw it: its kind and its config. */
type AskedPrompt = {
  kind: string;
  message: string;
  choices?: Array<{ name?: string; value: unknown; checked?: boolean }>;
  validate?: (value: string) => boolean | string;
};
type Answer = unknown | ((prompt: AskedPrompt) => unknown);

/**
 * The shared prompt helper, stubbed: a prompt whose message contains a key of
 * `answers` gets that answer, and is recorded in `asked`. `init`'s own prompts
 * and the plugins' prompts all go through it. An unanswered prompt without a
 * TTY reaches the real one, which refuses it.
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
      const prompt = { kind, ...config };
      const key = Object.keys(stub.answers).find((text) =>
        config.message.includes(text),
      );
      if (key === undefined) {
        if (process.stdin.isTTY) {
          throw new Error(`Unanswered prompt: ${config.message}`);
        }
        return (actual[kind] as (c: unknown) => Promise<unknown>)(config);
      }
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
import { loadOclifConfigWithPlugins } from '../support/oclif-config.js';

const PETSTORE = [
  'openapi: "3.0.0"',
  'info:',
  '  title: Petstore',
  '  version: 1.0.0',
  'paths: {}',
].join('\n');

/** A spec with one operation, for the sampler to generate a request type of. */
const PETS = [
  'openapi: "3.0.0"',
  'info:',
  '  title: Pets',
  '  version: 1.0.0',
  'paths:',
  '  /pets:',
  '    get:',
  '      responses:',
  '        "200":',
  '          description: OK',
].join('\n');

const HAR = '{"log":{"entries":[]}}';

const RULESET = 'extends: spectral:oas\n';

const SAMPLER_INIT =
  'thymian sampler init — shape the requests thymian test sends';

const EXISTING = 'plugins:\n  "@thymian/plugin-openapi": {}\n';

const BASELINE_CONFIG = {
  '@thymian/plugin-openapi': {},
  '@thymian/plugin-http-linter': {},
  '@thymian/plugin-reporter': { options: { formatters: {} } },
  '@thymian/plugin-request-dispatcher': {},
  '@thymian/plugin-http-tester': {},
  '@thymian/plugin-sampler': {},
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

/** Plugins that answer `thymian.init` beside the installed ones. */
let extraPlugins: Record<string, ThymianInitPhases> = {};

/**
 * Plugins that answer `thymian.init` beside the installed ones, as if they
 * were installed. Listed in reverse, so a test sees that `init` orders them
 * itself.
 */
function installPlugins(plugins: Record<string, ThymianInitPhases>): void {
  extraPlugins = plugins;
}

/**
 * Answer `thymian.init` from the test's own module graph. oclif imports the
 * installed plugins' hooks natively, where the prompt stub does not reach, so
 * each one is imported again here and answers instead; then come the
 * {@link installPlugins}. On the prototype, because `Command.run` loads a
 * fresh Config from the one it is given.
 */
function answerInitHooksHere(): void {
  vi.spyOn(Config.prototype, 'runHook').mockImplementation(async function (
    this: Config,
    event,
    options,
    ...rest
  ) {
    const result = await runHook.call(this, event, options, ...rest);

    if (event === 'thymian.init') {
      for (const success of result.successes) {
        success.result = (await reloadInitHook(success.plugin, this)) as never;
      }
      for (const [name, phases] of Object.entries(extraPlugins).reverse()) {
        result.successes.push({
          plugin: { name } as never,
          result: phases as never,
        });
      }
    }

    return result;
  } as Config['runHook']);
}

/** An installed plugin's init phases, from its hook imported in this graph. */
async function reloadInitHook(
  plugin: Interfaces.Plugin,
  config: Config,
): Promise<ThymianInitPhases> {
  const [{ target }] = plugin.hooks['thymian.init']!;
  const file = pathToFileURL(join(plugin.root, `${target}.js`)).href;
  const hook = (await import(/* @vite-ignore */ file)) as {
    default: ThymianInitHook;
  };

  return hook.default({ config });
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
    answerInitHooksHere();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    extraPlugins = {};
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
        traffic: [],
        ruleSets: [
          '@thymian/rules-rfc-9110',
          '@thymian/rules-api-description-validation',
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

    it('prints the Discoveries before the config is written', async () => {
      const dir = project({ 'openapi.yaml': PETSTORE, 'session.har': HAR });

      const { stderr } = await run(dir);

      const discovered = stderr.indexOf('Discovered:');
      expect(discovered).toBeGreaterThanOrEqual(0);
      expect(stderr).toContain('OpenAPI document: openapi.yaml');
      expect(stderr).toContain('HAR file: session.har');
      expect(stderr.indexOf('Configuration written to')).toBeGreaterThan(
        discovered,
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
      expect(config.traffic).toEqual([]);
      expect(config.plugins).not.toHaveProperty('@thymian/plugin-har');
    });
    it('offers no sampler init, and prints thymian sampler init as a suggestion on stdout', async () => {
      const dir = project({ 'openapi.yaml': PETSTORE });

      const { error, stdout } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(stub.asked).toEqual([]);
      expect(stdout).toBe(['Left to do:', `  ${SAMPLER_INIT}`, ''].join('\n'));
      expect(existsSync(join(dir, '.thymian'))).toBe(false);
    });
  });

  describe('with a TTY', () => {
    /** Answer the checkboxes with what they pre-select. */
    const preselection = ({ choices }: AskedPrompt) =>
      (choices ?? [])
        .filter(({ checked }) => checked)
        .map(({ value }) => value);

    /** Run with a TTY on stdin, answering the prompts with `answers`. */
    function answering(answers: Record<string, Answer> = {}): void {
      Object.defineProperty(process.stdin, 'isTTY', {
        value: true,
        configurable: true,
      });
      stub.answers = {
        'Which plugins': preselection,
        'Which rule sets': preselection,
        'Run thymian sampler init': false,
        ...answers,
      };
    }

    function asked(text: string): AskedPrompt | undefined {
      return stub.asked.find(({ message }) => message.includes(text));
    }

    const SEVERAL = {
      'petstore.yaml': PETSTORE,
      'apis/orders.yaml': PETSTORE,
      'session.har': HAR,
    };

    it('with one spec asks no strategy question, only for the plugins and the rule sets, then offers sampler init', async () => {
      answering();
      const dir = project({ 'openapi.yaml': PETSTORE });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(stub.asked.map(({ message }) => message)).toEqual([
        'Which plugins should the config use?',
        'Which rule sets should the config apply?',
        'Run thymian sampler init now, to shape the requests thymian test sends?',
      ]);
      expect(readConfig(join(dir, 'thymian.config.yaml'))).toEqual({
        specifications: [{ type: 'openapi', location: 'openapi.yaml' }],
        traffic: [],
        ruleSets: [
          '@thymian/rules-rfc-9110',
          '@thymian/rules-api-description-validation',
        ],
        ruleSeverity: 'error',
        plugins: BASELINE_CONFIG,
      });
    });

    it('with several specs, all in one config writes them all into one config', async () => {
      answering({ 'How should they be split': 'one' });
      const dir = project(SEVERAL);

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(asked('How should they be split')?.message).toContain(
        'Found 2 API descriptions',
      );
      expect(
        readConfig(join(dir, 'thymian.config.yaml')).specifications,
      ).toEqual([
        { type: 'openapi', location: 'apis/orders.yaml' },
        { type: 'openapi', location: 'petstore.yaml' },
      ]);
    });

    it('with several specs, one config per spec writes thymian.<spec-basename>.config.yaml with all traffic, and prints the --config note', async () => {
      answering({ 'How should they be split': 'per-spec' });
      const dir = project(SEVERAL);

      const { error, stdout, stderr } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(existsSync(join(dir, 'thymian.config.yaml'))).toBe(false);
      for (const [file, location] of [
        ['thymian.orders.config.yaml', 'apis/orders.yaml'],
        ['thymian.petstore.config.yaml', 'petstore.yaml'],
      ] as const) {
        const config = readConfig(join(dir, file));
        expect(config.specifications).toEqual([{ type: 'openapi', location }]);
        expect(config.traffic).toEqual([
          { type: 'har', location: 'session.har' },
        ]);
        expect(config.plugins).toHaveProperty('@thymian/plugin-har');
        expect(stderr).toContain(`Configuration written to ${file}`);
      }
      expect(stdout).toContain(
        '--config, e.g. thymian lint --config thymian.orders.config.yaml',
      );
    });

    it('with one config per spec, gives two specs of one basename two configs', async () => {
      answering({ 'How should they be split': 'per-spec' });
      const dir = project({
        'v1/openapi.yaml': PETSTORE,
        'v2/openapi.yaml': PETSTORE,
      });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(
        readConfig(join(dir, 'thymian.openapi.config.yaml')).specifications,
      ).toEqual([{ type: 'openapi', location: 'v1/openapi.yaml' }]);
      expect(
        readConfig(join(dir, 'thymian.openapi-2.config.yaml')).specifications,
      ).toEqual([{ type: 'openapi', location: 'v2/openapi.yaml' }]);
    });

    it('with several specs, a chosen subset writes only those into one config', async () => {
      answering({
        'How should they be split': 'subset',
        'Which API descriptions': ({ choices }: AskedPrompt) =>
          (choices ?? [])
            .filter(({ name }) => name === 'petstore.yaml')
            .map(({ value }) => value),
      });
      const dir = project(SEVERAL);

      const { error, stderr } = await run(dir);

      expect(exitCode(error)).toBe(0);
      const config = readConfig(join(dir, 'thymian.config.yaml'));
      expect(config.specifications).toEqual([
        { type: 'openapi', location: 'petstore.yaml' },
      ]);
      expect(config.traffic).toEqual([
        { type: 'har', location: 'session.har' },
      ]);
      expect(stderr).toContain('OpenAPI document: apis/orders.yaml');
    });

    it('offers every bundled plugin, and pre-selects the baseline and every plugin with a Discovery', async () => {
      answering();
      const dir = project({ 'openapi.yaml': PETSTORE, 'session.har': HAR });

      await run(dir);

      const choices = asked('Which plugins')?.choices ?? [];
      expect(choices.map(({ name }) => name)).toEqual([
        ...Object.keys(BASELINE_CONFIG),
        '@thymian/plugin-har',
        '@thymian/plugin-http-analyzer',
        '@thymian/plugin-spectral',
      ]);
      expect(
        choices.filter(({ checked }) => checked).map(({ name }) => name),
      ).toEqual([...Object.keys(BASELINE_CONFIG), '@thymian/plugin-har']);
    });

    it('leaves a deselected plugin out of the config and never runs its configure or afterWrite phase', async () => {
      const configure = vi.fn();
      const afterWrite = vi.fn();
      installPlugins({
        alpha: {
          discover: async () => [
            {
              plugin: 'alpha',
              kind: 'spectral-ruleset',
              location: '.alpha.yaml',
              description: 'alpha ruleset',
            },
          ],
          configure,
          afterWrite,
        },
      });
      answering({
        'Which plugins': (prompt: AskedPrompt) =>
          (preselection(prompt) as string[]).filter(
            (name) => name !== 'alpha' && name !== '@thymian/plugin-har',
          ),
      });
      const dir = project({ 'openapi.yaml': PETSTORE, 'session.har': HAR });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(
        asked('Which plugins')
          ?.choices?.filter(({ checked }) => checked)
          .map(({ name }) => name),
      ).toEqual(expect.arrayContaining(['alpha', '@thymian/plugin-har']));
      expect(configure).not.toHaveBeenCalled();
      expect(afterWrite).not.toHaveBeenCalled();
      const config = readConfig(join(dir, 'thymian.config.yaml'));
      expect(config.plugins).toEqual(BASELINE_CONFIG);
      expect(config.traffic).toEqual([]);
    });

    it('writes nothing when no selected plugin adds a spec', async () => {
      answering({
        'Which plugins': (prompt: AskedPrompt) =>
          (preselection(prompt) as string[]).filter(
            (name) => name !== '@thymian/plugin-openapi',
          ),
      });
      const dir = project({ 'openapi.yaml': PETSTORE });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(1);
      expect(error?.message).toContain('No selected plugin added');
      expect(existsSync(join(dir, 'thymian.config.yaml'))).toBe(false);
    });

    it('offers the installed rule-set packages, pre-selects the two defaults, and writes the selection', async () => {
      answering({
        'Which rule sets': [
          '@thymian/rules-rfc-9110',
          '@thymian/rules-rfc-6797',
        ],
      });
      const dir = project({ 'openapi.yaml': PETSTORE });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      const choices = asked('Which rule sets')?.choices ?? [];
      expect(choices.map(({ name }) => name)).toEqual([
        '@thymian/rules-rfc-9110',
        '@thymian/rules-api-description-validation',
        '@thymian/rules-rfc-6265bis',
        '@thymian/rules-rfc-6797',
      ]);
      expect(
        choices.filter(({ checked }) => checked).map(({ name }) => name),
      ).toEqual([
        '@thymian/rules-rfc-9110',
        '@thymian/rules-api-description-validation',
      ]);
      expect(readConfig(join(dir, 'thymian.config.yaml')).ruleSets).toEqual([
        '@thymian/rules-rfc-9110',
        '@thymian/rules-rfc-6797',
      ]);
    });

    it('overwrites an existing config when told to', async () => {
      answering({ 'already exists': 'overwrite' });
      const dir = project({
        'openapi.yaml': PETSTORE,
        'thymian.config.yaml': EXISTING,
      });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(asked('already exists')?.message).toContain(
        'thymian.config.yaml already exists',
      );
      expect(
        readConfig(join(dir, 'thymian.config.yaml')).specifications,
      ).toEqual([{ type: 'openapi', location: 'openapi.yaml' }]);
    });

    it('writes to a new path when told to, leaving the existing config unchanged', async () => {
      answering({
        'already exists': 'new-path',
        'Path of the new configuration file': 'configs/new.config.yaml',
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
      expect(
        asked('Path of the new configuration file')?.validate?.(
          'thymian.config.yaml',
        ),
      ).toContain('exists too');
    });

    it('asks for a spec path when none is found, and uses the answer', async () => {
      answering({ 'No API description found': 'api/spec.yaml' });
      const dir = project({ 'session.har': HAR });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(
        readConfig(join(dir, 'thymian.config.yaml')).specifications,
      ).toEqual([{ type: 'openapi', location: 'api/spec.yaml' }]);
    });

    it("answers a plugin's own prompt through the same stub", async () => {
      installPlugins({
        nosy: {
          discover: async () => [
            {
              plugin: 'nosy',
              kind: 'har',
              location: 'x.har',
              description: 'HAR file',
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
      answering({ 'Which one?': 'this one' });
      const dir = project({ 'openapi.yaml': PETSTORE });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(
        readConfig(join(dir, 'thymian.config.yaml')).plugins,
      ).toMatchObject({ nosy: { options: { answer: 'this one' } } });
    });

    it('offers thymian sampler init once the config is written, yes by default, and runs it against that config when accepted', async () => {
      answering({ 'Run thymian sampler init': true });
      const dir = project({ 'openapi.yaml': PETS });

      const { error, stdout } = await run(dir, ['--output', 'my.config.yaml']);

      expect(exitCode(error)).toBe(0);
      expect(asked('Run thymian sampler init')).toMatchObject({
        kind: 'confirm',
        default: true,
      });
      const generated = join(dir, '.thymian', 'sampler', 'generated');
      expect(
        readFileSync(join(generated, 'request-types.d.ts'), 'utf-8'),
      ).toContain('/pets');
      expect(
        existsSync(join(dir, '.thymian', 'sampler', 'tsconfig.json')),
      ).toBe(true);
      expect(stdout).not.toContain(SAMPLER_INIT);
    });

    it('runs nothing when the sampler init offer is declined', async () => {
      answering({ 'Run thymian sampler init': false });
      const dir = project({ 'openapi.yaml': PETS });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(asked('Run thymian sampler init')).toBeDefined();
      expect(existsSync(join(dir, '.thymian'))).toBe(false);
    });
  });

  describe('a .spectral.yaml', () => {
    const INSTALL = 'npm install --save-dev @stoplight/spectral-cli';
    const LINT =
      'spectral lint api/petstore.yaml -f json -o ./spectral-report.json — produce the report the config reads';

    beforeEach(() => {
      // A PATH without Spectral, whatever the machine running the test has.
      vi.stubEnv('PATH', join(tmpDir, 'no-bin'));
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('is a Discovery that selects plugin-spectral, wires its report into the config, and suggests installing Spectral and running spectral lint', async () => {
      const dir = project({
        'api/petstore.yaml': PETSTORE,
        '.spectral.yaml': RULESET,
      });

      const { error, stderr, stdout } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(stderr).toContain('Spectral ruleset: .spectral.yaml');
      const config = readConfig(join(dir, 'thymian.config.yaml'));
      expect(config.reports).toEqual([
        { type: 'spectral', location: './spectral-report.json' },
      ]);
      expect(config.plugins).toEqual({
        ...BASELINE_CONFIG,
        '@thymian/plugin-spectral': {},
      });
      expect(stdout).toBe(
        [
          'Left to do:',
          `  ${INSTALL} — Spectral is not installed`,
          `  ${LINT}`,
          `  ${SAMPLER_INIT}`,
          '',
        ].join('\n'),
      );
      expect(existsSync(join(dir, 'node_modules'))).toBe(false);
      expect(existsSync(join(dir, 'spectral-report.json'))).toBe(false);
    });

    it('suggests no install when Spectral is installed in node_modules/.bin', async () => {
      const dir = project({
        'api/petstore.yaml': PETSTORE,
        '.spectral.yaml': RULESET,
        'node_modules/.bin/spectral': '',
      });

      const { error, stdout } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(stdout).not.toContain(INSTALL);
      expect(stdout).toContain(LINT);
    });

    it('suggests no install when package.json depends on Spectral', async () => {
      const dir = project({
        'api/petstore.yaml': PETSTORE,
        '.spectral.yaml': RULESET,
        'package.json': JSON.stringify({
          devDependencies: { '@stoplight/spectral-cli': '^6.0.0' },
        }),
      });

      const { error, stdout } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(stdout).not.toContain(INSTALL);
      expect(stdout).toContain(LINT);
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

      const { error, stdout } = await run(dir);

      expect(exitCode(error)).toBe(0);
      expect(stdout).not.toContain(INSTALL);
      expect(stdout).toContain(LINT);
    });

    it('without one, leaves plugin-spectral unselected and adds no report', async () => {
      const dir = project({ 'api/petstore.yaml': PETSTORE });

      const { error, stdout } = await run(dir);

      expect(exitCode(error)).toBe(0);
      const config = readConfig(join(dir, 'thymian.config.yaml'));
      expect(config).not.toHaveProperty('reports');
      expect(config.plugins).not.toHaveProperty('@thymian/plugin-spectral');
      expect(stdout).not.toContain('spectral');
    });
  });

  describe('an existing target config without a TTY', () => {
    it('exits 1 and writes nothing', async () => {
      const dir = project({
        'openapi.yaml': PETSTORE,
        'thymian.config.yaml': EXISTING,
      });

      const { error, stderr } = await run(dir);

      expect(exitCode(error)).toBe(1);
      expect(error?.message).toContain('already exists');
      expect(readFileSync(join(dir, 'thymian.config.yaml'), 'utf-8')).toBe(
        EXISTING,
      );
      expect(stderr).toContain('Discovered:');
    });

    it('exits 1 for an existing --output file, and writes nothing', async () => {
      const dir = project({
        'openapi.yaml': PETSTORE,
        'my.config.yaml': EXISTING,
      });

      const { error } = await run(dir, ['--output', 'my.config.yaml']);

      expect(exitCode(error)).toBe(1);
      expect(readFileSync(join(dir, 'my.config.yaml'), 'utf-8')).toBe(EXISTING);
      expect(existsSync(join(dir, 'thymian.config.yaml'))).toBe(false);
    });
  });

  describe('no spec without a TTY', () => {
    it('exits 1, points to generate config --for-spec, and writes nothing', async () => {
      const dir = project({ 'session.har': HAR });

      const { error } = await run(dir);

      expect(exitCode(error)).toBe(1);
      expect(error?.message).toContain('No API specification found');
      expect(
        (error as { oclif?: unknown; suggestions?: string[] }).suggestions,
      ).toEqual([
        expect.stringContaining('thymian generate config --for-spec'),
      ]);
      expect(existsSync(join(dir, 'thymian.config.yaml'))).toBe(false);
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
              description: `${name} ruleset`,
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
          `  ${SAMPLER_INIT}`,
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

    it('leaves a plugin without a Discovery unselected: it is not configured and not in the config', async () => {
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
              description: 'HAR file',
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
              description: 'HAR file',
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
