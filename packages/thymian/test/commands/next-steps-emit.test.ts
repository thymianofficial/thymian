import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { type Command, Config } from '@oclif/core';
import { captureOutput } from '@oclif/test';
import type { ThymianNextStepsOptions } from '@thymian/common-cli';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';

process.env.OCLIF_TEST_ROOT = fileURLToPath(new URL('../../', import.meta.url));

vi.mock('@thymian/core', async () =>
  (await import('@thymian/core-testing/mocks/thymian')).mockThymianCore(),
);

import {
  createLintExecution,
  createReport,
  createToolRun,
} from '@thymian/core';
import { mockState, resetMockState } from '@thymian/core-testing/mocks/thymian';

import GenerateConfig from '../../src/commands/generate/config.js';
import ReportMerge from '../../src/commands/report/merge.js';
import { loadOclifConfig } from '../support/oclif-config.js';

const oclifConfig = await loadOclifConfig();
const cacheDirKey = oclifConfig.scopedEnvVarKey('CACHE_DIR');
const runHook = Config.prototype.runHook;

// `Command.run` names a class it did not load by its lowercased class name.
// Give the classes the ids oclif's command loading would.
ReportMerge.id = 'report:merge';
GenerateConfig.id = 'generate:config';

type Listener = (options: ThymianNextStepsOptions) => Promise<unknown>;

let listener: Listener;
let emitted: ThymianNextStepsOptions[];
let hookSpy: MockInstance<Config['runHook']>;
let tmpDir: string;

beforeEach(() => {
  resetMockState();
  emitted = [];
  listener = async () => [];
  tmpDir = mkdtempSync(join(os.tmpdir(), 'thymian-next-steps-'));
  process.env[cacheDirKey] = tmpDir;
  process.exitCode = undefined;

  // Stands in for the listeners: records what reaches them, and runs every
  // other hook as it is. On the prototype, because `Command.run` loads a
  // fresh Config from the one it is given.
  hookSpy = vi
    .spyOn(Config.prototype, 'runHook')
    .mockImplementation(async function (this: Config, event, options, ...rest) {
      if (event !== 'thymian.next-steps') {
        return runHook.call(this, event, options, ...rest);
      }

      emitted.push(options as ThymianNextStepsOptions);
      await listener(options as ThymianNextStepsOptions);

      return { successes: [], failures: [] };
    });
});

afterEach(() => {
  hookSpy.mockRestore();
  delete process.env[cacheDirKey];
  rmSync(tmpDir, { recursive: true, force: true });
  process.exitCode = undefined;
  vi.clearAllMocks();
});

type Run = Awaited<ReturnType<typeof captureOutput>> & { exitCode?: number };

async function run(command: typeof Command, argv: string[]): Promise<Run> {
  const result = await captureOutput(() => command.run(argv, oclifConfig));
  const exitCode = (result.error as { oclif?: { exit?: number } } | undefined)
    ?.oclif?.exit;

  return { ...result, exitCode };
}

function findingsReport() {
  return createReport([
    createToolRun({
      tool: { name: 'fixture' },
      runType: 'lint',
      executions: [
        createLintExecution({
          location: { type: 'custom', value: './a.json' },
          ruleId: 'example/rule',
          status: { kind: 'failed', reason: 'finding' },
        }),
      ],
    }),
  ]);
}

const MERGE_ARGV = ['--report', 'thymian:./a.json', '--no-autoload'];
const MERGE_FLAGS = {
  report: [{ type: 'thymian', location: './a.json' }],
  autoload: false,
};

describe('an evaluation, on BaseCliRunCommand', () => {
  it('emits clean-run, with only the flags the user passed', async () => {
    const result = await run(ReportMerge, MERGE_ARGV);

    expect(result.error).toBeUndefined();
    expect(emitted).toEqual([
      { commandId: 'report:merge', outcome: 'clean-run', flags: MERGE_FLAGS },
    ]);
  });

  it('emits nothing with --no-guidance', async () => {
    const result = await run(ReportMerge, [...MERGE_ARGV, '--no-guidance']);

    expect(result.error).toBeUndefined();
    expect(emitted).toEqual([]);
  });

  it('emits findings when the run exits 1', async () => {
    mockState.reportConvertResult = {
      report: findingsReport(),
      unclaimed: [],
    };

    const result = await run(ReportMerge, MERGE_ARGV);

    expect(result.exitCode).toBe(1);
    expect(emitted).toEqual([
      { commandId: 'report:merge', outcome: 'findings', flags: MERGE_FLAGS },
    ]);
  });

  it('emits tool-error when the run fails', async () => {
    const result = await run(ReportMerge, ['--no-autoload']);

    expect(result.exitCode).toBe(2);
    expect(emitted).toEqual([
      {
        commandId: 'report:merge',
        outcome: 'tool-error',
        flags: { autoload: false },
      },
    ]);
  });

  it('keeps exit code and output when the listener throws', async () => {
    mockState.reportConvertResult = {
      report: findingsReport(),
      unclaimed: [],
    };
    const quiet = await run(ReportMerge, MERGE_ARGV);

    listener = async () => {
      throw new Error('listener failed');
    };
    const failing = await run(ReportMerge, MERGE_ARGV);

    expect(failing.exitCode).toBe(quiet.exitCode);
    expect(failing.stdout).toBe(quiet.stdout);
    expect(failing.error?.message).toBe(quiet.error?.message);
  });
});

describe('any other command, on ThymianBaseCommand', () => {
  it('emits succeeded when the run ends without error', async () => {
    const argv = [
      '--no-interactive',
      '--cwd',
      tmpDir,
      '--for-spec',
      'openapi:./api.yaml',
    ];

    const result = await run(GenerateConfig, argv);

    expect(result.error).toBeUndefined();
    expect(emitted).toEqual([
      {
        commandId: 'generate:config',
        outcome: 'succeeded',
        flags: {
          interactive: false,
          cwd: tmpDir,
          'for-spec': [{ type: 'openapi', location: './api.yaml' }],
        },
      },
    ]);
  });

  it('emits nothing with --no-guidance', async () => {
    const result = await run(GenerateConfig, [
      '--no-interactive',
      '--no-guidance',
      '--cwd',
      tmpDir,
      '--for-spec',
      'openapi:./api.yaml',
    ]);

    expect(result.error).toBeUndefined();
    expect(emitted).toEqual([]);
  });

  it('emits failed when the run fails', async () => {
    writeFileSync(join(tmpDir, 'taken.yaml'), 'plugins: {}\n');

    const result = await run(GenerateConfig, [
      '--no-interactive',
      '--cwd',
      tmpDir,
      '--output',
      'taken.yaml',
    ]);

    expect(result.exitCode).toBe(1);
    expect(emitted).toEqual([
      expect.objectContaining({
        commandId: 'generate:config',
        outcome: 'failed',
      }),
    ]);
  });

  it('keeps exit code and output when the listener throws', async () => {
    writeFileSync(join(tmpDir, 'taken.yaml'), 'plugins: {}\n');
    const argv = [
      '--no-interactive',
      '--cwd',
      tmpDir,
      '--output',
      'taken.yaml',
    ];
    const quiet = await run(GenerateConfig, argv);

    listener = async () => {
      throw new Error('listener failed');
    };
    const failing = await run(GenerateConfig, argv);

    expect(failing.exitCode).toBe(quiet.exitCode);
    expect(failing.stdout).toBe(quiet.stdout);
    expect(failing.error?.message).toBe(quiet.error?.message);
  });
});
