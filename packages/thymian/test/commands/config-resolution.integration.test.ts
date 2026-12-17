import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ux } from '@oclif/core';
import { captureOutput } from '@oclif/test';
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

vi.mock('@oclif/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@oclif/core')>();
  return {
    ...actual,
    ux: {
      ...actual.ux,
      stdout: vi.fn(),
      stderr: vi.fn(),
    },
  };
});

process.env.OCLIF_TEST_ROOT = join(import.meta.url, '../../..');

// --- Shared mock state ---
const mockState: {
  lintInput?: unknown;
  validateInput?: unknown;
  validateResult?: unknown;
  runCalled?: boolean;
} = {};

vi.mock('@thymian/core', async () => {
  const actual = await vi.importActual('@thymian/core');

  class MockThymian {
    emitter = new EventEmitter();
    static DEFAULT_TIMEOUT = 30_000;
    static DEFAULT_IDLE_TIMEOUT = 5_000;

    public ready = vi.fn(async () => undefined);
    public close = vi.fn(async () => undefined);
    public register = vi.fn();
    public plugins = [{ plugin: { name: '@thymian/plugin-openapi' } }];
    public run = vi.fn(async (fn: () => Promise<unknown>) => fn());
    public lint = vi.fn(async (input: unknown) => {
      mockState.lintInput = input;
      mockState.runCalled = true;
      return { outcome: 'pass', results: [] };
    });
    public validate = vi.fn(async (input: unknown) => {
      mockState.validateInput = input;
      mockState.runCalled = true;
      return (
        mockState.validateResult ?? { classification: 'clean-run', results: [] }
      );
    });
  }

  return {
    ...actual,
    Thymian: MockThymian,
  };
});

import Analyze from '../../src/commands/analyze.js';
import ShowConfig from '../../src/commands/config/show.js';
import Lint from '../../src/commands/lint.js';
import ListPlugins from '../../src/commands/plugins/list.js';
import Validate from '../../src/commands/validate.js';
import {
  loadOclifConfig,
  loadOclifConfigWithPlugins,
} from '../support/oclif-config.js';

const __dirname = fileURLToPath(new URL('.', import.meta.url));

const oclifConfig = await loadOclifConfig();

/** Everything written through `ux.stderr`, in order. */
function stderrText(): string {
  return vi
    .mocked(ux.stderr)
    .mock.calls.map((args) => args.join(' '))
    .join('\n');
}

describe('config resolution chain (integration)', () => {
  let exitSpy: MockInstance<typeof vi.spyOn>;
  let tmpDir: string;

  beforeAll(() => {
    tmpDir = join(__dirname, '__tmp_config_resolution__');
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
    mockState.lintInput = undefined;
    mockState.validateInput = undefined;
    mockState.validateResult = undefined;
    mockState.runCalled = false;
  });

  afterEach(() => {
    exitSpy.mockRestore();
    vi.clearAllMocks();
  });

  // -------------------------------------------------------
  // Step A: Explicit --config flag
  // -------------------------------------------------------
  describe('Step A: explicit --config flag', () => {
    it('loads config from explicit --config path', async () => {
      const configPath = join(tmpDir, 'explicit.config.yaml');
      writeFileSync(
        configPath,
        [
          'specifications:',
          '  - type: openapi',
          '    location: ./my-api.yaml',
          'plugins:',
          "  '@thymian/plugin-openapi': {}",
        ].join('\n'),
      );

      await captureOutput(async () => {
        await Lint.run(['--config', configPath, '--no-autoload'], oclifConfig);
      });

      expect(mockState.runCalled).toBe(true);
      expect(mockState.lintInput).toEqual(
        expect.objectContaining({
          specification: [{ type: 'openapi', location: './my-api.yaml' }],
        }),
      );
    });

    it('exits with code 2 when --config path does not exist', async () => {
      const consoleSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      await captureOutput(async () => {
        await Lint.run(
          [
            '--config',
            join(tmpDir, 'nonexistent.config.yaml'),
            '--no-autoload',
          ],
          oclifConfig,
        );
      });

      expect(exitSpy).toHaveBeenCalledWith(2);
      consoleSpy.mockRestore();
    });
  });

  // -------------------------------------------------------
  // Step B: Auto-probe well-known config in cwd
  // -------------------------------------------------------
  describe('Step B: auto-probe well-known config', () => {
    let cwdDir: string;

    beforeEach(() => {
      cwdDir = join(tmpDir, 'auto-probe');
      if (existsSync(cwdDir)) {
        rmSync(cwdDir, { recursive: true });
      }
      mkdirSync(cwdDir, { recursive: true });
    });

    it('auto-discovers thymian.config.yaml in cwd', async () => {
      writeFileSync(
        join(cwdDir, 'thymian.config.yaml'),
        [
          'specifications:',
          '  - type: openapi',
          '    location: ./auto-discovered.yaml',
          'plugins:',
          "  '@thymian/plugin-openapi': {}",
        ].join('\n'),
      );

      await captureOutput(async () => {
        await Lint.run(['--cwd', cwdDir, '--no-autoload'], oclifConfig);
      });

      expect(mockState.runCalled).toBe(true);
      expect(mockState.lintInput).toEqual(
        expect.objectContaining({
          specification: [
            { type: 'openapi', location: './auto-discovered.yaml' },
          ],
        }),
      );
    });

    it('falls back to defaultConfig when no config file exists (triggers spec-search exit)', async () => {
      // No config file in cwdDir, no --spec
      // defaultConfig has empty specifications, so Step D/E/F should trigger
      const { error } = await captureOutput(async () => {
        await Lint.run(['--cwd', cwdDir, '--no-autoload'], oclifConfig);
      });

      // this.exit(2) throws an ExitError during init() after logging guidance.
      expect(error).toBeDefined();
      expect(ux.stderr).toHaveBeenCalledWith(
        expect.stringContaining('No specification found'),
      );
    });
  });

  // -------------------------------------------------------
  // Step C: --spec flag overrides config specifications
  // -------------------------------------------------------
  describe('Step C: --spec overrides config specifications', () => {
    it('--spec replaces config specifications', async () => {
      const configPath = join(tmpDir, 'override.config.yaml');
      writeFileSync(
        configPath,
        [
          'specifications:',
          '  - type: openapi',
          '    location: ./original.yaml',
          'plugins:',
          "  '@thymian/plugin-openapi': {}",
        ].join('\n'),
      );

      await captureOutput(async () => {
        await Lint.run(
          [
            '--config',
            configPath,
            '--spec',
            'openapi:./overridden.yaml',
            '--no-autoload',
          ],
          oclifConfig,
        );
      });

      expect(mockState.runCalled).toBe(true);
      expect(mockState.lintInput).toEqual(
        expect.objectContaining({
          specification: [{ type: 'openapi', location: './overridden.yaml' }],
        }),
      );
    });

    it('--spec without type prefix rejects with a parse error', async () => {
      const configPath = join(tmpDir, 'spec-parse-error.config.yaml');
      writeFileSync(
        configPath,
        [
          'specifications:',
          '  - type: openapi',
          '    location: ./original.yaml',
          'plugins:',
          "  '@thymian/plugin-openapi': {}",
        ].join('\n'),
      );

      const { error } = await captureOutput(async () => {
        await Lint.run(
          [
            '--config',
            configPath,
            '--spec',
            './just-a-path.yaml',
            '--no-autoload',
          ],
          oclifConfig,
        );
      });

      expect(error).toBeDefined();
      expect(mockState.runCalled).toBe(false);
    });

    it('--spec with no config file uses default config + spec override', async () => {
      const emptyDir = join(tmpDir, 'spec-no-config');
      mkdirSync(emptyDir, { recursive: true });

      await captureOutput(async () => {
        await Lint.run(
          [
            '--cwd',
            emptyDir,
            '--spec',
            'openapi:./my-spec.yaml',
            '--no-autoload',
          ],
          oclifConfig,
        );
      });

      expect(mockState.runCalled).toBe(true);
      expect(mockState.lintInput).toEqual(
        expect.objectContaining({
          specification: [{ type: 'openapi', location: './my-spec.yaml' }],
        }),
      );
    });
  });

  describe('validate command config resolution', () => {
    it('uses --spec over config specifications for validate', async () => {
      const configPath = join(tmpDir, 'validate-override.config.yaml');
      writeFileSync(
        configPath,
        [
          'specifications:',
          '  - type: openapi',
          '    location: ./original.yaml',
          'plugins:',
          "  '@thymian/plugin-openapi': {}",
        ].join('\n'),
      );

      await captureOutput(async () => {
        await Validate.run(
          [
            '--config',
            configPath,
            '--spec',
            'openapi:./overridden.yaml',
            '--no-autoload',
          ],
          oclifConfig,
        );
      });

      expect(mockState.validateInput).toEqual(
        expect.objectContaining({
          specification: [{ type: 'openapi', location: './overridden.yaml' }],
        }),
      );
    });

    it('renders a validation summary from the thymian package', async () => {
      const configPath = join(tmpDir, 'validate-render.config.yaml');
      writeFileSync(
        configPath,
        [
          'specifications:',
          '  - type: openapi',
          '    location: ./render.yaml',
          'plugins:',
          "  '@thymian/plugin-openapi': {}",
        ].join('\n'),
      );

      mockState.validateResult = {
        classification: 'findings',
        results: [
          {
            type: 'openapi',
            location: './render.yaml',
            source: 'render.yaml',
            status: 'failed',
            issues: [{ message: 'missing info.title', path: '$.info' }],
          },
        ],
      };

      await captureOutput(async () => {
        await Validate.run(
          ['--config', configPath, '--no-autoload'],
          oclifConfig,
        );
      });

      expect(mockState.validateInput).toEqual(
        expect.objectContaining({
          specification: [{ type: 'openapi', location: './render.yaml' }],
        }),
      );
      expect(ux.stdout).toHaveBeenCalledWith(expect.stringContaining('1 of 1'));
    });

    it('does not report all specs valid for unsupported specifications', async () => {
      const configPath = join(tmpDir, 'validate-unsupported.config.yaml');
      writeFileSync(
        configPath,
        [
          'specifications:',
          '  - type: asyncapi',
          '    location: ./render.yaml',
          'plugins:',
          "  '@thymian/plugin-openapi': {}",
        ].join('\n'),
      );

      mockState.validateResult = {
        classification: 'tool-error',
        results: [
          {
            type: 'asyncapi',
            location: './render.yaml',
            source: 'render.yaml',
            status: 'unsupported',
            issues: [
              {
                message:
                  'No validator registered for specification type "asyncapi".',
              },
            ],
          },
        ],
      };

      await captureOutput(async () => {
        await Validate.run(
          ['--config', configPath, '--no-autoload'],
          oclifConfig,
        );
      });

      expect(ux.stdout).not.toHaveBeenCalledWith(
        'All specifications are valid.',
      );
      expect(ux.stdout).toHaveBeenCalledWith(
        expect.stringContaining('could not be validated'),
      );
    });

    it('does not call validate when no specifications are resolved', async () => {
      const emptyDir = join(tmpDir, 'validate-no-specs');
      mkdirSync(emptyDir, { recursive: true });

      const { error } = await captureOutput(async () => {
        await Validate.run(['--cwd', emptyDir, '--no-autoload'], oclifConfig);
      });

      expect(error).toBeDefined();
      expect(mockState.validateInput).toBeUndefined();
    });
  });

  // -------------------------------------------------------
  // Steps D+E+F: Spec search hook and guidance messages
  // -------------------------------------------------------
  describe('Steps D+E+F: spec search hook and guidance', () => {
    it('exits 2 with guidance when no specs found anywhere', async () => {
      const emptyDir = join(tmpDir, 'no-specs');
      mkdirSync(emptyDir, { recursive: true });

      const { error } = await captureOutput(async () => {
        await Lint.run(['--cwd', emptyDir, '--no-autoload'], oclifConfig);
      });

      // this.exit(2) throws an ExitError during init() after logging guidance.
      expect(error).toBeDefined();
      expect(ux.stderr).toHaveBeenCalledWith(
        expect.stringContaining('No specification found'),
      );
      expect(ux.stderr).toHaveBeenCalledWith(
        expect.stringContaining('thymian generate config'),
      );
      expect(mockState.runCalled).toBe(false);
    });

    it('says where it searched, and names --spec and generate config', async () => {
      const emptyDir = join(tmpDir, 'no-specs-searched');
      mkdirSync(emptyDir, { recursive: true });

      const { error } = await captureOutput(async () => {
        await Lint.run(['--cwd', emptyDir, '--no-autoload'], oclifConfig);
      });

      expect(error).toMatchObject({ oclif: { exit: 2 } });

      const text = stderrText();

      expect(text).toContain(
        `No config file at ${join(emptyDir, 'thymian.config.yaml')}`,
      );
      expect(text).toContain(`No specification files in ${emptyDir}`);
      expect(text).toContain('thymian lint --spec');
      expect(text).toContain('thymian generate config');
    });

    it('names the config file it read when that file lists no specification', async () => {
      const dir = join(tmpDir, 'config-without-specs');
      mkdirSync(dir, { recursive: true });
      const configPath = join(dir, 'empty.config.yaml');
      writeFileSync(configPath, 'plugins: {}\n');

      const { error } = await captureOutput(async () => {
        await Lint.run(
          ['--cwd', dir, '--config', configPath, '--no-autoload'],
          oclifConfig,
        );
      });

      expect(error).toMatchObject({ oclif: { exit: 2 } });
      expect(stderrText()).toContain(
        `The config file ${configPath} lists no specification`,
      );
    });
  });

  // -------------------------------------------------------
  // Traffic resolution: nothing configured, nothing detected
  // -------------------------------------------------------
  describe('traffic resolution: no traffic', () => {
    it('names --traffic, says how to record a HAR file and links the docs', async () => {
      const emptyDir = join(tmpDir, 'no-traffic');
      mkdirSync(emptyDir, { recursive: true });

      const { error } = await captureOutput(async () => {
        await Analyze.run(['--cwd', emptyDir, '--no-autoload'], oclifConfig);
      });

      expect(error).toMatchObject({ oclif: { exit: 2 } });

      const text = stderrText();

      expect(text).toContain('No traffic found');
      expect(text).toContain('thymian analyze --traffic har:');
      expect(text).toContain('Save all as HAR');
      expect(text).toContain(
        'https://thymian.dev/tutorials/thymian-analyze-workflow/#record-a-har-file-in-your-browser',
      );
      expect(mockState.runCalled).toBe(false);
    });
  });

  // -------------------------------------------------------
  // Traffic resolution: nothing configured, plugin-har detects HAR files
  // -------------------------------------------------------
  describe('traffic resolution: detected through plugin-har', () => {
    it("offers the project's own .har files, found by the traffic-search hook", async () => {
      const dir = join(tmpDir, 'har-detected');
      mkdirSync(join(dir, 'recordings'), { recursive: true });
      mkdirSync(join(dir, 'node_modules', 'some-dep'), { recursive: true });
      mkdirSync(join(dir, 'tmp'), { recursive: true });
      writeFileSync(join(dir, 'recordings', 'session.har'), '{}');
      writeFileSync(join(dir, 'node_modules', 'some-dep', 'fixture.har'), '{}');
      writeFileSync(join(dir, '.gitignore'), 'tmp/\n');
      writeFileSync(join(dir, 'tmp', 'scratch.har'), '{}');

      const withHar = await loadOclifConfigWithPlugins(['@thymian/plugin-har']);

      const { error } = await captureOutput(async () => {
        await Analyze.run(['--cwd', dir, '--no-autoload'], withHar);
      });

      expect(error).toMatchObject({ oclif: { exit: 2 } });

      const text = stderrText();

      expect(text).toContain('traffic files were detected');
      expect(text).toContain('* har:recordings/session.har');
      expect(text).toContain(
        'thymian analyze --traffic har:recordings/session.har',
      );
      expect(text).not.toContain('fixture.har');
      expect(text).not.toContain('scratch.har');
      expect(mockState.runCalled).toBe(false);
    });
  });

  // -------------------------------------------------------
  // Commands that do not need a specification
  // -------------------------------------------------------
  describe('commands without a specification', () => {
    let emptyDir: string;

    beforeEach(() => {
      emptyDir = join(tmpDir, 'no-spec-needed');
      if (existsSync(emptyDir)) {
        rmSync(emptyDir, { recursive: true });
      }
      mkdirSync(emptyDir, { recursive: true });
    });

    it('plugins list runs in a folder with no config and no spec', async () => {
      const { error, stdout } = await captureOutput(async () => {
        await ListPlugins.run(
          ['--cwd', emptyDir, '--no-autoload'],
          oclifConfig,
        );
      });

      expect(error).toBeUndefined();
      expect(exitSpy).not.toHaveBeenCalled();
      expect(ux.stderr).not.toHaveBeenCalledWith(
        expect.stringContaining('No specification found'),
      );
      expect(stdout).toContain('@thymian/plugin-openapi');
    });

    it('config show prints an empty specifications list in a folder with no config and no spec', async () => {
      const { error, stdout } = await captureOutput(async () => {
        await ShowConfig.run(
          ['--cwd', emptyDir, '--yaml', '--no-autoload'],
          oclifConfig,
        );
      });

      expect(error).toBeUndefined();
      expect(exitSpy).not.toHaveBeenCalled();
      expect(ux.stderr).not.toHaveBeenCalledWith(
        expect.stringContaining('No specification found'),
      );
      expect(stdout).toContain('specifications: []');
    });

    it('config show shows the specification passed with --spec', async () => {
      const { error, stdout } = await captureOutput(async () => {
        await ShowConfig.run(
          [
            '--cwd',
            emptyDir,
            '--spec',
            'openapi:./from-flag.yaml',
            '--yaml',
            '--no-autoload',
          ],
          oclifConfig,
        );
      });

      expect(error).toBeUndefined();
      expect(stdout).toContain('./from-flag.yaml');
    });

    it('config show does not mention an unconfigured spec file in the folder', async () => {
      writeFileSync(
        join(emptyDir, 'openapi.yaml'),
        [
          'openapi: 3.1.0',
          'info:',
          '  title: Found',
          "  version: '1'",
          'paths: {}',
        ].join('\n'),
      );

      const { error, stdout, stderr } = await captureOutput(async () => {
        await ShowConfig.run(
          ['--cwd', emptyDir, '--yaml', '--no-autoload'],
          oclifConfig,
        );
      });

      expect(error).toBeUndefined();
      expect(exitSpy).not.toHaveBeenCalled();
      expect(stdout).toContain('specifications: []');
      expect(stdout).not.toContain('openapi.yaml');
      expect(stderr).not.toContain('openapi.yaml');
      expect(ux.stderr).not.toHaveBeenCalledWith(
        expect.stringContaining('openapi.yaml'),
      );
    });
  });
});
