import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { captureOutput } from '@oclif/test';
import type { RuleSetEntry } from '@thymian/common-cli';
import {
  defaultConfig,
  mergeRuleSets,
  thymianConfigSchema,
  toRuleSetInputs,
} from '@thymian/common-cli';
import { ajv } from '@thymian/core';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';
import { parse } from 'yaml';

process.env.OCLIF_TEST_ROOT = join(import.meta.url, '../../..');

vi.mock('@thymian/common-cli/prompts', () => ({
  checkbox: vi.fn(),
  confirm: vi.fn(),
  input: vi.fn(),
  select: vi.fn(),
}));

import { checkbox, confirm, input, select } from '@thymian/common-cli/prompts';

import GenerateConfig from '../../src/commands/generate/config.js';
import type { GenerateConfigPayload } from '../../src/payloads/generate-config.js';
import { loadOclifConfig } from '../support/oclif-config.js';

const __dirname = fileURLToPath(new URL('.', import.meta.url));

const PETSTORE = [
  'openapi: "3.0.0"',
  'info:',
  '  title: Petstore',
  '  version: 1.0.0',
  'paths: {}',
].join('\n');

const EXISTING = 'plugins:\n  "@thymian/plugin-openapi": {}\n';

const payloadSchema: unknown = JSON.parse(
  readFileSync(
    new URL('../../schemas/generate-config.schema.json', import.meta.url),
    'utf-8',
  ),
);

/** stdout as exactly one JSON document, printed the one way it is printed. */
function document<T>(stdout: string): T {
  const parsed: unknown = JSON.parse(stdout);

  expect(stdout).toBe(`${JSON.stringify(parsed, null, 2)}\n`);

  return parsed as T;
}

/** stdout as the payload, valid against the JSON Schema the package ships. */
function payload(stdout: string): GenerateConfigPayload {
  const parsed = document<GenerateConfigPayload>(stdout);

  expect(
    ajv.validate(payloadSchema as object, parsed),
    ajv.errorsText(ajv.errors),
  ).toBe(true);

  return parsed;
}

type ErrorDocument = {
  error: { name: string; message: string; suggestions?: string[] };
};

/** The exit code a run ends with: thrown, or set under --json. */
function exitCode(error: Error | undefined): number {
  const thrown = (error as { oclif?: { exit?: number } } | undefined)?.oclif
    ?.exit;

  return thrown ?? Number(process.exitCode ?? 0);
}

function readConfig(file: string): Record<string, unknown> {
  return parse(readFileSync(file, 'utf-8')) as Record<string, unknown>;
}

const oclifConfig = await loadOclifConfig();

describe('generate config (integration)', () => {
  let exitSpy: MockInstance<typeof vi.spyOn>;
  let tmpDir: string;

  beforeAll(() => {
    tmpDir = join(__dirname, '__tmp_generate_config__');
    if (existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true });
    }
    mkdirSync(tmpDir, { recursive: true });
  });

  afterAll(() => {
    if (existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true });
    }
  });

  beforeEach(() => {
    exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as () => never);
  });

  afterEach(() => {
    // generate config never prompts, whatever the test.
    expect(vi.mocked(checkbox)).not.toHaveBeenCalled();
    expect(vi.mocked(confirm)).not.toHaveBeenCalled();
    expect(vi.mocked(input)).not.toHaveBeenCalled();
    expect(vi.mocked(select)).not.toHaveBeenCalled();

    exitSpy.mockRestore();
    vi.clearAllMocks();
    process.exitCode = undefined;
  });

  /** A fresh folder for one test, holding the given files. */
  function project(name: string, files: Record<string, string> = {}): string {
    const dir = join(tmpDir, name);
    mkdirSync(dir, { recursive: true });
    for (const [file, content] of Object.entries(files)) {
      writeFileSync(join(dir, file), content);
    }
    return dir;
  }

  function run(dir: string, argv: string[]) {
    return captureOutput(() =>
      GenerateConfig.run(['--cwd', dir, ...argv], oclifConfig),
    );
  }

  describe('inputs from flags', () => {
    it('writes exactly the given specifications, traffic and reports, plus the default plugins and rule sets', async () => {
      const dir = project('all-inputs');

      const { error, stdout, stderr } = await run(dir, [
        '--for-spec',
        'openapi:./petstore.yaml',
        '--for-spec',
        'openapi:./orders.yaml',
        '--for-traffic',
        'har:./recordings/a.har',
        '--for-traffic',
        'har:./recordings/b.har',
        '--for-report',
        'spectral:./report.json',
      ]);

      expect(exitCode(error)).toBe(0);
      expect(stdout).toBe('');
      expect(stderr).toContain('Configuration written to thymian.config.yaml');
      expect(readConfig(join(dir, 'thymian.config.yaml'))).toEqual({
        ...defaultConfig,
        specifications: [
          { type: 'openapi', location: './petstore.yaml' },
          { type: 'openapi', location: './orders.yaml' },
        ],
        traffic: [
          { type: 'har', location: './recordings/a.har' },
          { type: 'har', location: './recordings/b.har' },
        ],
        reports: [{ type: 'spectral', location: './report.json' }],
      });
    });

    it('writes the default config with only the specification when that is all it is given', async () => {
      const dir = project('spec-only');

      const { error } = await run(dir, ['--for-spec', 'openapi:./api.yaml']);

      expect(exitCode(error)).toBe(0);
      const config = readConfig(join(dir, 'thymian.config.yaml'));
      expect(config).toEqual({
        ...defaultConfig,
        specifications: [{ type: 'openapi', location: './api.yaml' }],
      });
      expect(config).not.toHaveProperty('reports');
    });

    it('lists every input in the header comment', async () => {
      const dir = project('header');

      await run(dir, [
        '--for-spec',
        'openapi:./petstore.yaml',
        '--for-traffic',
        'har:./a.har',
        '--for-traffic',
        'har:./b.har',
        '--for-report',
        'spectral:./report.json',
      ]);

      const content = readFileSync(join(dir, 'thymian.config.yaml'), 'utf-8');
      const header = content
        .split('\n')
        .filter((line) => line.startsWith('#'))
        .join('\n');
      expect(header).toContain('# Generated by `thymian generate config`');
      expect(header).toContain('# Specification: openapi:./petstore.yaml');
      expect(header).toContain('# Traffic: har:./a.har');
      expect(header).toContain('# Traffic: har:./b.har');
      expect(header).toContain('# Report input: spectral:./report.json');
      expect(header).toContain(
        'Run `thymian report convert` to import the configured external reports.',
      );
    });

    it('refuses a --for-traffic value that is not <type>:<location>', async () => {
      const dir = project('bad-traffic');

      const { error } = await run(dir, [
        '--for-spec',
        'openapi:./api.yaml',
        '--for-traffic',
        'recording.har',
      ]);

      expect(error?.message).toContain('<type>:<location>');
      expect(existsSync(join(dir, 'thymian.config.yaml'))).toBe(false);
    });
  });

  describe('without --for-spec', () => {
    it('exits 1 and names the flag', async () => {
      const dir = project('no-spec');

      const { error } = await run(dir, []);

      expect(exitCode(error)).toBe(1);
      expect(error?.message).toContain('--for-spec');
      expect(existsSync(join(dir, 'thymian.config.yaml'))).toBe(false);
    });

    it('does not search, even when specification files lie in cwd', async () => {
      const dir = project('no-spec-but-files', {
        'petstore.yaml': PETSTORE,
        'orders.yaml': PETSTORE,
      });

      const { error } = await run(dir, []);

      expect(exitCode(error)).toBe(1);
      expect(error?.message).toContain('--for-spec');
      expect(error?.message).not.toContain('petstore.yaml');
      expect(existsSync(join(dir, 'thymian.config.yaml'))).toBe(false);
    });

    it('ends in an Error Document naming the flag under --json', async () => {
      const dir = project('no-spec-json');

      const { error, stdout } = await run(dir, ['--json']);

      expect(exitCode(error)).toBe(2);
      const { error: doc } = document<ErrorDocument>(stdout);
      expect(doc.message).toContain('--for-spec');
      expect(doc.suggestions?.join('\n')).toContain(
        '--for-spec <type>:<location>',
      );
    });
  });

  describe('no search', () => {
    it('lists only the --for-spec specification when others lie in cwd', async () => {
      const dir = project('no-search', {
        'petstore.yaml': PETSTORE,
        'orders.yaml': PETSTORE,
      });

      const { error, stdout } = await run(dir, [
        '--for-spec',
        'openapi:./mine.yaml',
        '--json',
      ]);

      expect(exitCode(error)).toBe(0);
      expect(payload(stdout)).not.toHaveProperty('detectedSpecifications');
      expect(
        readConfig(join(dir, 'thymian.config.yaml')).specifications,
      ).toEqual([{ type: 'openapi', location: './mine.yaml' }]);
    });
  });

  describe('an existing target file', () => {
    it('fails without --force and leaves the default file as it was', async () => {
      const dir = project('exists-default', {
        'thymian.config.yaml': EXISTING,
      });

      const { error } = await run(dir, ['--for-spec', 'openapi:./api.yaml']);

      expect(exitCode(error)).toBe(1);
      expect(error?.message).toContain('thymian.config.yaml');
      expect(error?.message).toContain('--force');
      expect(readFileSync(join(dir, 'thymian.config.yaml'), 'utf-8')).toBe(
        EXISTING,
      );
    });

    it('overwrites the default file with --force', async () => {
      const dir = project('exists-default-force', {
        'thymian.config.yaml': EXISTING,
      });

      const { error } = await run(dir, [
        '--for-spec',
        'openapi:./api.yaml',
        '--force',
      ]);

      expect(exitCode(error)).toBe(0);
      expect(
        readConfig(join(dir, 'thymian.config.yaml')).specifications,
      ).toEqual([{ type: 'openapi', location: './api.yaml' }]);
    });

    it('fails without --force for an existing --output file', async () => {
      const dir = project('exists-output', { 'my.config.yaml': EXISTING });

      const { error } = await run(dir, [
        '--for-spec',
        'openapi:./api.yaml',
        '--output',
        'my.config.yaml',
      ]);

      expect(exitCode(error)).toBe(1);
      expect(error?.message).toContain('my.config.yaml');
      expect(readFileSync(join(dir, 'my.config.yaml'), 'utf-8')).toBe(EXISTING);
      expect(existsSync(join(dir, 'thymian.config.yaml'))).toBe(false);
    });

    it('overwrites an existing --output file with --force', async () => {
      const dir = project('exists-output-force', {
        'my.config.yaml': EXISTING,
      });

      const { error } = await run(dir, [
        '--for-spec',
        'openapi:./api.yaml',
        '--output',
        'my.config.yaml',
        '--force',
      ]);

      expect(exitCode(error)).toBe(0);
      expect(readFileSync(join(dir, 'my.config.yaml'), 'utf-8')).toContain(
        '# Generated by `thymian generate config`',
      );
    });

    it('writes to --output while the default file exists', async () => {
      const dir = project('output-beside-default', {
        'thymian.config.yaml': EXISTING,
      });

      const { error, stderr } = await run(dir, [
        '--for-spec',
        'openapi:./api.yaml',
        '--output',
        'other.config.yaml',
      ]);

      expect(exitCode(error)).toBe(0);
      expect(stderr).toContain('Configuration written to other.config.yaml');
      expect(existsSync(join(dir, 'other.config.yaml'))).toBe(true);
      expect(readFileSync(join(dir, 'thymian.config.yaml'), 'utf-8')).toBe(
        EXISTING,
      );
    });

    it('ends in an Error Document naming --force under --json', async () => {
      const dir = project('exists-json', { 'thymian.config.yaml': EXISTING });

      const { error, stdout } = await run(dir, [
        '--for-spec',
        'openapi:./api.yaml',
        '--json',
      ]);

      expect(exitCode(error)).toBe(2);
      const { error: doc } = document<ErrorDocument>(stdout);
      expect(doc.message).toContain('already exists');
      expect(doc.suggestions?.join('\n')).toContain('--force');
      expect(readFileSync(join(dir, 'thymian.config.yaml'), 'utf-8')).toBe(
        EXISTING,
      );
    });
  });

  describe('removed flags', () => {
    it.each(['--interactive', '--no-interactive'])(
      '%s is an unknown flag',
      async (flag) => {
        const dir = project(`removed${flag}`);

        const { error } = await run(dir, [
          flag,
          '--for-spec',
          'openapi:./api.yaml',
        ]);

        expect(error?.message).toContain('Nonexistent flag');
        expect(error?.message).toContain(flag);
        expect(existsSync(join(dir, 'thymian.config.yaml'))).toBe(false);
      },
    );

    it.each(['--overwrite', '--no-overwrite'])(
      '%s is an unknown flag',
      async (flag) => {
        const { error } = await run(project(`removed${flag}`), [
          flag,
          '--for-spec',
          'openapi:./api.yaml',
        ]);

        expect(error?.message).toContain('Nonexistent flag');
      },
    );
  });

  describe('--json', () => {
    it('lists the file it wrote and what it configured', async () => {
      const dir = project('json-written');

      const { error, stdout, stderr } = await run(dir, [
        '--for-spec',
        'openapi:./petstore.yaml',
        '--for-traffic',
        'har:./a.har',
        '--for-report',
        'spectral:./report.json',
        '--json',
      ]);

      expect(exitCode(error)).toBe(0);
      expect(payload(stdout)).toEqual({
        wrote: [join(dir, 'thymian.config.yaml')],
        specifications: [{ type: 'openapi', location: './petstore.yaml' }],
        traffic: [{ type: 'har', location: './a.har' }],
        reports: [{ type: 'spectral', location: './report.json' }],
      });
      expect(stderr).toContain('Configuration written to thymian.config.yaml');
    });

    it('lists an overwritten file as changed', async () => {
      const dir = project('json-changed', { 'my.config.yaml': EXISTING });

      const { error, stdout } = await run(dir, [
        '--for-spec',
        'openapi:./petstore.yaml',
        '--output',
        'my.config.yaml',
        '--force',
        '--json',
      ]);

      expect(exitCode(error)).toBe(0);
      expect(payload(stdout)).toEqual({
        changed: [join(dir, 'my.config.yaml')],
        specifications: [{ type: 'openapi', location: './petstore.yaml' }],
        traffic: [],
        reports: [],
      });
    });

    it('prints the same payload with --no-guidance', async () => {
      const argv = ['--for-spec', 'openapi:./petstore.yaml', '--json'];

      const guided = await run(project('json-guided'), argv);
      const unguided = await run(project('json-guided'), [
        ...argv,
        '--force',
        '--no-guidance',
      ]);

      expect(unguided.stdout).toBe(
        guided.stdout.replace('"wrote"', '"changed"'),
      );
    });
  });

  describe('the generated config', () => {
    it('validates, and its ruleSets resolve to recommended', async () => {
      const dir = project('recommended-resolving');

      await run(dir, ['--for-spec', 'openapi:./spec.yaml']);

      const config = readConfig(join(dir, 'thymian.config.yaml'));

      // The scaffolded config must satisfy the published schema.
      const validate = ajv.compile(thymianConfigSchema);
      expect(validate(config)).toBe(true);

      // The emitted ruleSets are bare strings; every one must resolve to the
      // recommended profile through the normal merge/split path.
      const ruleSets = config.ruleSets as RuleSetEntry[];
      expect(ruleSets.every((entry) => typeof entry === 'string')).toBe(true);

      const { ruleProfiles } = toRuleSetInputs(
        mergeRuleSets(ruleSets, undefined),
      );

      expect(Object.values(ruleProfiles)).toEqual(
        ruleSets.map(() => 'recommended'),
      );
    });
  });
});
