import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { captureOutput } from '@oclif/test';
import type { RuleSetEntry } from '@thymian/common-cli';
import {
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
  confirm: vi.fn(),
  input: vi.fn(),
  select: vi.fn(),
}));

import { confirm, input, select } from '@thymian/common-cli/prompts';

import GenerateConfig from '../../src/commands/generate/config.js';
import type { GenerateConfigPayload } from '../../src/payloads/generate-config.js';
import { loadOclifConfig } from '../support/oclif-config.js';

const __dirname = fileURLToPath(new URL('.', import.meta.url));

/**
 * Helper to read and parse a generated YAML config file.
 */
async function loadGeneratedConfig(
  filePath: string,
): Promise<Record<string, unknown>> {
  const content = await readFile(filePath, 'utf-8');
  return parse(content) as Record<string, unknown>;
}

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

function expectNoPrompt(): void {
  expect(vi.mocked(input)).not.toHaveBeenCalled();
  expect(vi.mocked(confirm)).not.toHaveBeenCalled();
  expect(vi.mocked(select)).not.toHaveBeenCalled();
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

  describe('driven by flags', () => {
    it('asks nothing when --for-spec is given and no file exists', async () => {
      const dir = project('flags-new');

      const { error, stdout, stderr } = await run(dir, [
        '--for-spec',
        'openapi:./petstore.yaml',
      ]);

      expect(exitCode(error)).toBe(0);
      expectNoPrompt();
      expect(stdout).toBe('');
      expect(stderr).toContain('Configuration written to thymian.config.yaml');
      const loaded = await loadGeneratedConfig(
        join(dir, 'thymian.config.yaml'),
      );
      expect(loaded.specifications).toEqual([
        { type: 'openapi', location: './petstore.yaml' },
      ]);
    });

    it('overwrites the existing default file with --overwrite, asking nothing', async () => {
      const dir = project('flags-overwrite', {
        'thymian.config.yaml': EXISTING,
      });

      const { error } = await run(dir, [
        '--for-spec',
        'openapi:./petstore.yaml',
        '--overwrite',
      ]);

      expect(exitCode(error)).toBe(0);
      expectNoPrompt();
      const loaded = await loadGeneratedConfig(
        join(dir, 'thymian.config.yaml'),
      );
      expect(loaded.specifications).toEqual([
        { type: 'openapi', location: './petstore.yaml' },
      ]);
    });

    it('overwrites an existing --output file with --overwrite, asking nothing', async () => {
      const dir = project('flags-overwrite-output', {
        'my.config.yaml': EXISTING,
      });

      const { error } = await run(dir, [
        '--for-spec',
        'openapi:./petstore.yaml',
        '--output',
        'my.config.yaml',
        '--overwrite',
      ]);

      expect(exitCode(error)).toBe(0);
      expectNoPrompt();
      expect(readFileSync(join(dir, 'my.config.yaml'), 'utf-8')).toContain(
        '# Generated by `thymian generate config`',
      );
    });

    it('keeps the existing file with --no-overwrite, asking nothing', async () => {
      const dir = project('flags-no-overwrite', {
        'thymian.config.yaml': EXISTING,
        'petstore.yaml': PETSTORE,
      });

      const { error, stderr } = await run(dir, ['--no-overwrite']);

      expect(exitCode(error)).toBe(0);
      expectNoPrompt();
      expect(readFileSync(join(dir, 'thymian.config.yaml'), 'utf-8')).toBe(
        EXISTING,
      );
      expect(stderr).toContain(
        'Kept the existing configuration file thymian.config.yaml',
      );
    });

    it('writes a new file with --no-overwrite when none exists', async () => {
      const dir = project('flags-no-overwrite-new');

      const { error } = await run(dir, [
        '--for-spec',
        'openapi:./petstore.yaml',
        '--no-overwrite',
      ]);

      expect(exitCode(error)).toBe(0);
      expect(existsSync(join(dir, 'thymian.config.yaml'))).toBe(true);
    });
  });

  describe('interactive flow', () => {
    it('still asks for a new path when the default file exists', async () => {
      const dir = project('interactive-existing', {
        'thymian.config.yaml': EXISTING,
      });
      vi.mocked(input).mockResolvedValueOnce('other.config.yaml');

      const { error, stdout } = await run(dir, [
        '--for-spec',
        'openapi:./petstore.yaml',
      ]);

      expect(exitCode(error)).toBe(0);
      expect(vi.mocked(input)).toHaveBeenCalledOnce();
      expect(stdout).toContain('A configuration file already exists');
      expect(existsSync(join(dir, 'other.config.yaml'))).toBe(true);
      expect(readFileSync(join(dir, 'thymian.config.yaml'), 'utf-8')).toBe(
        EXISTING,
      );
    });

    it('still asks before overwriting an existing --output file', async () => {
      const dir = project('interactive-overwrite', {
        'my.config.yaml': EXISTING,
      });
      vi.mocked(confirm).mockResolvedValueOnce(false);

      const { error } = await run(dir, [
        '--for-spec',
        'openapi:./petstore.yaml',
        '--output',
        'my.config.yaml',
      ]);

      expect(vi.mocked(confirm)).toHaveBeenCalledOnce();
      expect(error?.message).toMatch(/Aborted to avoid overwriting/);
      expect(readFileSync(join(dir, 'my.config.yaml'), 'utf-8')).toBe(EXISTING);
    });

    it('still asks to confirm a single detected specification', async () => {
      const dir = project('interactive-detected', {
        'petstore.yaml': PETSTORE,
      });
      vi.mocked(confirm).mockResolvedValueOnce(true);

      const { error } = await run(dir, []);

      expect(exitCode(error)).toBe(0);
      expect(vi.mocked(confirm)).toHaveBeenCalledOnce();
      const loaded = await loadGeneratedConfig(
        join(dir, 'thymian.config.yaml'),
      );
      expect(loaded.specifications).toEqual([
        { type: 'openapi', location: 'petstore.yaml' },
      ]);
    });
  });

  describe('--json', () => {
    it('lists the file it wrote and what it configured', async () => {
      const dir = project('json-written');

      const { error, stdout, stderr } = await run(dir, [
        '--for-spec',
        'openapi:./petstore.yaml',
        '--for-report',
        'spectral:./report.json',
        '--json',
      ]);

      expect(exitCode(error)).toBe(0);
      expectNoPrompt();
      expect(payload(stdout)).toEqual({
        wrote: [join(dir, 'thymian.config.yaml')],
        specifications: [{ type: 'openapi', location: './petstore.yaml' }],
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
        '--overwrite',
        '--json',
      ]);

      expect(exitCode(error)).toBe(0);
      const result = payload(stdout);
      expect(result.changed).toEqual([join(dir, 'my.config.yaml')]);
      expect(result.wrote).toBeUndefined();
    });

    it('lists a kept file as skipped, and configures nothing', async () => {
      const dir = project('json-skipped', {
        'thymian.config.yaml': EXISTING,
      });

      const { error, stdout, stderr } = await run(dir, [
        '--no-overwrite',
        '--json',
      ]);

      expect(exitCode(error)).toBe(0);
      expectNoPrompt();
      expect(payload(stdout)).toEqual({
        skipped: [join(dir, 'thymian.config.yaml')],
      });
      expect(stderr).toContain('Kept the existing configuration file');
      expect(readFileSync(join(dir, 'thymian.config.yaml'), 'utf-8')).toBe(
        EXISTING,
      );
    });

    it('lists the detected specifications with --no-interactive', async () => {
      const dir = project('json-detected', {
        'petstore.yaml': PETSTORE,
        'orders.yaml': PETSTORE,
      });

      const { error, stdout } = await run(dir, ['--no-interactive', '--json']);

      expect(exitCode(error)).toBe(0);
      const result = payload(stdout);
      expect([...(result.detectedSpecifications ?? [])].sort()).toEqual([
        'orders.yaml',
        'petstore.yaml',
      ]);
      expect(result.specifications).toEqual([
        { type: 'openapi', location: result.detectedSpecifications![0] },
      ]);
      expect(result.reports).toEqual([]);
    });

    it('prints the same payload with --no-guidance', async () => {
      const argv = ['--for-spec', 'openapi:./petstore.yaml', '--json'];

      const guided = await run(project('json-guided'), argv);
      const unguided = await run(project('json-guided'), [
        ...argv,
        '--overwrite',
        '--no-guidance',
      ]);

      expect(unguided.stdout).toBe(
        guided.stdout.replace('"wrote"', '"changed"'),
      );
    });

    it('ends in one Error Document naming every missing flag', async () => {
      const dir = project('json-missing', {
        'thymian.config.yaml': EXISTING,
        'petstore.yaml': PETSTORE,
      });

      const { error, stdout } = await run(dir, ['--json']);

      expect(exitCode(error)).toBe(2);
      expectNoPrompt();
      const { error: doc } = document<ErrorDocument>(stdout);
      expect(doc.name).toBe('MissingInputError');
      expect(doc.message).toContain('--output, --overwrite or --no-overwrite');
      expect(doc.message).toContain('--for-spec');
      const suggestions = doc.suggestions?.join('\n');
      expect(suggestions).toContain('--for-spec openapi:petstore.yaml');
      expect(suggestions).toContain('--no-interactive');
      expect(readFileSync(join(dir, 'thymian.config.yaml'), 'utf-8')).toBe(
        EXISTING,
      );
    });

    it('names only --for-spec when no file is in the way', async () => {
      const dir = project('json-missing-spec');

      const { error, stdout } = await run(dir, ['--json']);

      expect(exitCode(error)).toBe(2);
      expectNoPrompt();
      const { error: doc } = document<ErrorDocument>(stdout);
      expect(doc.name).toBe('MissingInputError');
      expect(doc.message).not.toContain('--overwrite');
      expect(doc.suggestions?.join('\n')).toContain(
        '--for-spec <type>:<location>',
      );
      expect(existsSync(join(dir, 'thymian.config.yaml'))).toBe(false);
    });

    it('names --overwrite or --no-overwrite for an existing --output file', async () => {
      const dir = project('json-missing-overwrite', {
        'my.config.yaml': EXISTING,
      });

      const { error, stdout } = await run(dir, [
        '--for-spec',
        'openapi:./petstore.yaml',
        '--output',
        'my.config.yaml',
        '--json',
      ]);

      expect(exitCode(error)).toBe(2);
      expectNoPrompt();
      const { error: doc } = document<ErrorDocument>(stdout);
      expect(doc.message).toContain('--overwrite or --no-overwrite');
      expect(doc.message).not.toContain('--for-spec');
    });
  });

  describe('--no-interactive mode', () => {
    it('generates a config file when a single OpenAPI spec is detected', async () => {
      const testDir = join(tmpDir, 'single-spec');
      mkdirSync(testDir, { recursive: true });

      // Create a minimal OpenAPI file that the regex can detect.
      // The searchForOpenApiFiles regex requires `openapi` at the start of a line.
      writeFileSync(
        join(testDir, 'petstore.yaml'),
        [
          'openapi: "3.0.0"',
          'info:',
          '  title: Petstore',
          '  version: 1.0.0',
          'paths: {}',
        ].join('\n'),
      );

      const { stderr } = await captureOutput(async () => {
        await GenerateConfig.run(
          ['--cwd', testDir, '--no-interactive'],
          oclifConfig,
        );
      });

      expect(stderr).toContain('Configuration written to');

      // Verify file was created
      const configPath = join(testDir, 'thymian.config.yaml');
      expect(existsSync(configPath)).toBe(true);

      // Round-trip: parse the generated YAML and verify its content
      const loadedConfig = await loadGeneratedConfig(configPath);
      expect(loadedConfig.specifications).toBeDefined();
      expect(loadedConfig.specifications).toHaveLength(1);
      expect(
        (
          loadedConfig.specifications as { type: string; location: string }[]
        )[0],
      ).toEqual(
        expect.objectContaining({
          type: 'openapi',
          location: 'petstore.yaml',
        }),
      );
      expect(loadedConfig.plugins).toBeDefined();
    });

    it('generates a config file at a custom --output path', async () => {
      const testDir = join(tmpDir, 'custom-output');
      mkdirSync(testDir, { recursive: true });

      writeFileSync(
        join(testDir, 'api.yaml'),
        [
          'openapi: "3.1.0"',
          'info:',
          '  title: My API',
          '  version: 2.0.0',
          'paths: {}',
        ].join('\n'),
      );

      const { stderr } = await captureOutput(async () => {
        await GenerateConfig.run(
          [
            '--cwd',
            testDir,
            '--no-interactive',
            '--output',
            'my-api.config.yaml',
          ],
          oclifConfig,
        );
      });

      expect(stderr).toContain('Configuration written to');

      const configPath = join(testDir, 'my-api.config.yaml');
      expect(existsSync(configPath)).toBe(true);

      // Round-trip: verify generated config has specifications
      const loadedConfig = await loadGeneratedConfig(configPath);
      expect(loadedConfig.specifications).toHaveLength(1);
    });

    it('returns error when no OpenAPI files detected in --no-interactive mode', async () => {
      const testDir = join(tmpDir, 'no-specs');
      mkdirSync(testDir, { recursive: true });

      // Create a non-OpenAPI file to ensure nothing is detected
      writeFileSync(join(testDir, 'readme.md'), '# Not an API spec');

      const { error } = await captureOutput(async () => {
        await GenerateConfig.run(
          ['--cwd', testDir, '--no-interactive'],
          oclifConfig,
        );
      });

      expect(error).toBeDefined();
      expect(error!.message).toMatch(/No OpenAPI\/Swagger files detected/);
    });

    it('returns error when config already exists without --output in --no-interactive mode', async () => {
      const testDir = join(tmpDir, 'existing-config');
      mkdirSync(testDir, { recursive: true });

      // Create an existing config
      writeFileSync(
        join(testDir, 'thymian.config.yaml'),
        'plugins:\n  "@thymian/plugin-openapi": {}\n',
      );

      // Create a spec so detection doesn't fail first
      writeFileSync(
        join(testDir, 'api.yaml'),
        'openapi: "3.0.0"\ninfo:\n  title: API\n  version: 1.0.0\npaths: {}\n',
      );

      const { error } = await captureOutput(async () => {
        await GenerateConfig.run(
          ['--cwd', testDir, '--no-interactive'],
          oclifConfig,
        );
      });

      expect(error).toBeDefined();
      expect(error!.message).toMatch(/Configuration file already exists/);
    });
  });

  describe('--for-spec flag', () => {
    it('generates config with the provided spec, skipping auto-detection', async () => {
      const testDir = join(tmpDir, 'for-spec');
      mkdirSync(testDir, { recursive: true });

      const { stderr } = await captureOutput(async () => {
        await GenerateConfig.run(
          [
            '--cwd',
            testDir,
            '--no-interactive',
            '--for-spec',
            'openapi:./petstore.yaml',
          ],
          oclifConfig,
        );
      });

      expect(stderr).toContain('Configuration written to');

      const configPath = join(testDir, 'thymian.config.yaml');
      expect(existsSync(configPath)).toBe(true);

      const loadedConfig = await loadGeneratedConfig(configPath);
      expect(loadedConfig.specifications).toHaveLength(1);
      expect(
        (
          loadedConfig.specifications as { type: string; location: string }[]
        )[0],
      ).toEqual({
        type: 'openapi',
        location: './petstore.yaml',
      });
    });

    it('generates config with all provided --for-spec values', async () => {
      const testDir = join(tmpDir, 'for-spec-multiple');
      mkdirSync(testDir, { recursive: true });

      await captureOutput(async () => {
        await GenerateConfig.run(
          [
            '--cwd',
            testDir,
            '--no-interactive',
            '--for-spec',
            'openapi:./petstore.yaml',
            '--for-spec',
            'openapi:./orders.yaml',
          ],
          oclifConfig,
        );
      });

      const configPath = join(testDir, 'thymian.config.yaml');
      expect(existsSync(configPath)).toBe(true);

      const loadedConfig = await loadGeneratedConfig(configPath);
      expect(loadedConfig.specifications).toEqual([
        { type: 'openapi', location: './petstore.yaml' },
        { type: 'openapi', location: './orders.yaml' },
      ]);

      const configContent = await readFile(configPath, 'utf-8');
      expect(configContent).toContain(
        '# Specification: openapi:./petstore.yaml',
      );
      expect(configContent).toContain('# Specification: openapi:./orders.yaml');
    });

    it('generates config with report inputs when --for-report is provided', async () => {
      const testDir = join(tmpDir, 'for-report');
      mkdirSync(testDir, { recursive: true });

      await captureOutput(async () => {
        await GenerateConfig.run(
          [
            '--cwd',
            testDir,
            '--no-interactive',
            '--for-spec',
            'openapi:./petstore.yaml',
            '--for-report',
            'spectral:./report.json',
          ],
          oclifConfig,
        );
      });

      const configPath = join(testDir, 'thymian.config.yaml');
      const loadedConfig = await loadGeneratedConfig(configPath);
      expect(loadedConfig.reports).toEqual([
        { type: 'spectral', location: './report.json' },
      ]);

      const configContent = await readFile(configPath, 'utf-8');
      expect(configContent).toContain('# Report input: spectral:./report.json');
    });

    it('collects all provided --for-report values and hints at report convert', async () => {
      const testDir = join(tmpDir, 'for-report-multiple');
      mkdirSync(testDir, { recursive: true });

      await captureOutput(async () => {
        await GenerateConfig.run(
          [
            '--cwd',
            testDir,
            '--no-interactive',
            '--for-spec',
            'openapi:./petstore.yaml',
            '--for-report',
            'spectral:./a.json',
            '--for-report',
            'spectral:./b.json',
          ],
          oclifConfig,
        );
      });

      const configPath = join(testDir, 'thymian.config.yaml');
      const loadedConfig = await loadGeneratedConfig(configPath);
      expect(loadedConfig.reports).toEqual([
        { type: 'spectral', location: './a.json' },
        { type: 'spectral', location: './b.json' },
      ]);

      const configContent = await readFile(configPath, 'utf-8');
      expect(configContent).toContain(
        'Run `thymian report convert` to import the configured external reports.',
      );
    });

    it('omits the reports key when --for-report is not provided', async () => {
      const testDir = join(tmpDir, 'no-for-report');
      mkdirSync(testDir, { recursive: true });

      await captureOutput(async () => {
        await GenerateConfig.run(
          [
            '--cwd',
            testDir,
            '--no-interactive',
            '--for-spec',
            'openapi:./petstore.yaml',
          ],
          oclifConfig,
        );
      });

      const loadedConfig = await loadGeneratedConfig(
        join(testDir, 'thymian.config.yaml'),
      );
      expect(loadedConfig.reports).toBeUndefined();
    });

    it('generates config with --for-spec even when no spec files exist in cwd', async () => {
      const testDir = join(tmpDir, 'for-spec-no-files');
      mkdirSync(testDir, { recursive: true });

      // No OpenAPI files in this directory

      const { stderr } = await captureOutput(async () => {
        await GenerateConfig.run(
          [
            '--cwd',
            testDir,
            '--no-interactive',
            '--for-spec',
            'openapi:./my-api.yaml',
          ],
          oclifConfig,
        );
      });

      expect(stderr).toContain('Configuration written to');

      const configPath = join(testDir, 'thymian.config.yaml');
      expect(existsSync(configPath)).toBe(true);

      const loadedConfig = await loadGeneratedConfig(configPath);
      expect(loadedConfig.specifications).toHaveLength(1);
      expect(
        (
          loadedConfig.specifications as { type: string; location: string }[]
        )[0],
      ).toEqual({
        type: 'openapi',
        location: './my-api.yaml',
      });
    });

    it('--for-spec with explicit type uses the provided type', async () => {
      const testDir = join(tmpDir, 'for-spec-no-type');
      mkdirSync(testDir, { recursive: true });

      const { stderr } = await captureOutput(async () => {
        await GenerateConfig.run(
          [
            '--cwd',
            testDir,
            '--no-interactive',
            '--for-spec',
            'openapi:./api.yaml',
          ],
          oclifConfig,
        );
      });

      expect(stderr).toContain('Configuration written to');

      const configPath = join(testDir, 'thymian.config.yaml');
      const loadedConfig = await loadGeneratedConfig(configPath);
      expect(
        (
          loadedConfig.specifications as { type: string; location: string }[]
        )[0],
      ).toEqual({
        type: 'openapi',
        location: './api.yaml',
      });
    });
  });

  describe('generated config content', () => {
    it('produces valid YAML with comment header', async () => {
      const testDir = join(tmpDir, 'yaml-content');
      mkdirSync(testDir, { recursive: true });

      writeFileSync(
        join(testDir, 'openapi.yaml'),
        'openapi: "3.0.0"\ninfo:\n  title: Test\n  version: 1.0.0\npaths: {}\n',
      );

      await captureOutput(async () => {
        await GenerateConfig.run(
          ['--cwd', testDir, '--no-interactive'],
          oclifConfig,
        );
      });

      const configContent = await readFile(
        join(testDir, 'thymian.config.yaml'),
        'utf-8',
      );

      // Verify comment header
      expect(configContent).toContain('# Thymian Configuration');
      expect(configContent).toContain(
        '# Generated by `thymian generate config`',
      );
      expect(configContent).toContain('thymian lint');

      // Verify YAML structure contains expected keys
      expect(configContent).toContain('specifications:');
      expect(configContent).toContain('plugins:');
      expect(configContent).toContain('ruleSets:');
    });

    it('produces a config that validates and whose ruleSets resolve to recommended', async () => {
      const testDir = join(tmpDir, 'recommended-resolving');
      mkdirSync(testDir, { recursive: true });

      writeFileSync(
        join(testDir, 'spec.yaml'),
        'openapi: "3.0.0"\ninfo:\n  title: Test\n  version: 1.0.0\npaths: {}\n',
      );

      await captureOutput(async () => {
        await GenerateConfig.run(
          ['--cwd', testDir, '--no-interactive'],
          oclifConfig,
        );
      });

      const loadedConfig = await loadGeneratedConfig(
        join(testDir, 'thymian.config.yaml'),
      );

      // The scaffolded config must satisfy the published schema.
      const validate = ajv.compile(thymianConfigSchema);
      expect(validate(loadedConfig)).toBe(true);

      // The emitted ruleSets are bare strings; every one must resolve to the
      // recommended profile through the normal merge/split path.
      const ruleSets = loadedConfig.ruleSets as RuleSetEntry[];
      expect(ruleSets.every((entry) => typeof entry === 'string')).toBe(true);

      const { ruleProfiles } = toRuleSetInputs(
        mergeRuleSets(ruleSets, undefined),
      );

      expect(Object.values(ruleProfiles)).toEqual(
        ruleSets.map(() => 'recommended'),
      );
    });

    it('includes default plugins in generated config', async () => {
      const testDir = join(tmpDir, 'default-plugins');
      mkdirSync(testDir, { recursive: true });

      writeFileSync(
        join(testDir, 'spec.yaml'),
        'openapi: "3.0.0"\ninfo:\n  title: Test\n  version: 1.0.0\npaths: {}\n',
      );

      await captureOutput(async () => {
        await GenerateConfig.run(
          ['--cwd', testDir, '--no-interactive'],
          oclifConfig,
        );
      });

      const loadedConfig = await loadGeneratedConfig(
        join(testDir, 'thymian.config.yaml'),
      );

      // defaultConfig plugins should be present
      const plugins = loadedConfig.plugins as Record<string, unknown>;
      expect(plugins).toHaveProperty('@thymian/plugin-http-linter');
      expect(plugins).toHaveProperty('@thymian/plugin-openapi');
      expect(plugins).toHaveProperty('@thymian/plugin-reporter');
      expect(plugins).toHaveProperty('@thymian/plugin-sampler');
    });
  });
});
