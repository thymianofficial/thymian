import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { type Command, Config } from '@oclif/core';
import { captureOutput } from '@oclif/test';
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

// The prompts of `generate rule`, answered by the test.
vi.mock('@thymian/common-cli/prompts', () => ({
  input: vi.fn(),
  select: vi.fn(),
  checkbox: vi.fn(),
}));

// The real query, which a test can make answer what it needs.
vi.mock('../../src/journey/query.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/journey/query.js')>();

  return { queryNextSteps: vi.fn(actual.queryNextSteps) };
});

import { checkbox, input, select } from '@thymian/common-cli/prompts';
import {
  createLintExecution,
  createReport,
  createToolRun,
} from '@thymian/core';
import { mockState, resetMockState } from '@thymian/core-testing/mocks/thymian';

import GenerateConfig from '../../src/commands/generate/config.js';
import GenerateRule from '../../src/commands/generate/rule.js';
import ReportMerge from '../../src/commands/report/merge.js';
import type { NextStep } from '../../src/journey/journey.js';
import { queryNextSteps } from '../../src/journey/query.js';
import { runNextStepsFromSource } from '../support/next-steps.js';
import { loadThymianOclifConfig } from '../support/oclif-config.js';

const oclifConfig = await loadThymianOclifConfig();
const cacheDirKey = oclifConfig.scopedEnvVarKey('CACHE_DIR');

// `Command.run` names a class it did not load by its lowercased class name.
// Give the classes the ids oclif's command loading would.
ReportMerge.id = 'report:merge';
GenerateConfig.id = 'generate:config';
GenerateRule.id = 'generate:rule';

let hookSpy: MockInstance<Config['runHook']>;
let tmpDir: string;

beforeEach(() => {
  resetMockState();
  tmpDir = mkdtempSync(join(os.tmpdir(), 'thymian-next-steps-render-'));
  process.env[cacheDirKey] = tmpDir;
  process.exitCode = undefined;
  hookSpy = runNextStepsFromSource();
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

/** The Next Steps block on stderr: the heading and its lines. */
function nextStepsOf(stderr: string): string[] {
  const start = stderr.indexOf('\nNext steps:\n');

  if (start === -1) {
    return [];
  }

  const lines = stderr.slice(start + 1).split('\n');
  const end = lines.findIndex((line, i) => i > 0 && !line.startsWith('  '));

  return lines.slice(0, end === -1 ? undefined : end);
}

function answer(...nextSteps: NextStep[]): void {
  vi.mocked(queryNextSteps).mockResolvedValueOnce(nextSteps);
}

function command(to: string, line = `thymian ${to}`): NextStep {
  return {
    from: 'report:merge',
    when: [],
    to,
    command: line,
    why: `why ${to}`,
  };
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

describe('the format', () => {
  it('prints a blank line, the heading, and one indented line per Next Step, without $ or colour', async () => {
    mockState.reportConvertResult = { report: findingsReport(), unclaimed: [] };

    const { stderr, stdout, exitCode } = await run(ReportMerge, [
      ...MERGE_ARGV,
      '--suppress-feedback',
    ]);

    expect(exitCode).toBe(1);
    expect(stderr).toContain(
      [
        '',
        'Next steps:',
        '  thymian explain rule <rule-id> — see why a rule fired',
        '  Fix the API description or the API where a rule fired: https://thymian.dev/concepts/what-is-an-http-rule/',
      ].join('\n'),
    );
    expect(stderr).not.toContain('$ ');
    // eslint-disable-next-line no-control-regex
    expect(nextStepsOf(stderr).join('\n')).not.toMatch(/\u001b\[/);
    expect(stdout).not.toContain('Next steps:');
  });

  it('prints nothing, not even the heading, when no Next Step applies', async () => {
    const { stderr, exitCode } = await run(ReportMerge, [
      ...MERGE_ARGV,
      '--suppress-feedback',
    ]);

    expect(exitCode).toBeUndefined();
    expect(stderr).not.toContain('Next steps:');
  });

  it('renders a Manual Step as its sentence and an absolute docs URL, never as a command', async () => {
    answer({ from: 'report:merge', when: [], to: 'start-api' });

    const { stderr } = await run(ReportMerge, MERGE_ARGV);

    expect(nextStepsOf(stderr)).toEqual([
      'Next steps:',
      '  Start the API you want to test: https://thymian.dev/tutorials/thymian-test-workflow/',
    ]);
  });
});

describe('the cap', () => {
  const five = ['lint', 'test', 'analyze', 'validate', 'explain:rule'].map(
    (id) => command(id),
  );

  it('cuts the list at 3, without a pointer, when next is not loaded', async () => {
    answer(...five);

    const { stderr } = await run(ReportMerge, MERGE_ARGV);

    expect(nextStepsOf(stderr)).toEqual([
      'Next steps:',
      '  thymian lint — why lint',
      '  thymian test — why test',
      '  thymian analyze — why analyze',
    ]);
  });

  it('points to thymian next on a 4th line when more apply and next is loaded', async () => {
    const findCommand = Config.prototype.findCommand;
    // On the prototype, because `Command.run` loads a fresh Config.
    const spy = vi
      .spyOn(Config.prototype, 'findCommand')
      .mockImplementation(function (this: Config, id, opts) {
        return id === 'next'
          ? ({ id: 'next', flags: {} } as unknown as ReturnType<
              Config['findCommand']
            >)
          : findCommand.call(this, id, opts);
      });
    answer(...five);

    try {
      const { stderr } = await run(ReportMerge, MERGE_ARGV);

      expect(nextStepsOf(stderr)).toEqual([
        'Next steps:',
        '  thymian lint — why lint',
        '  thymian test — why test',
        '  thymian analyze — why analyze',
        '  thymian next — see every Next Step',
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it('prints exactly 3 without a pointer when exactly 3 apply', async () => {
    answer(...five.slice(0, 3));

    const { stderr } = await run(ReportMerge, MERGE_ARGV);

    expect(nextStepsOf(stderr)).toHaveLength(4);
  });
});

describe('the order', () => {
  it('follows the Phases, then the Steps', async () => {
    mockState.reportConvertResult = { report: findingsReport(), unclaimed: [] };

    const { stderr } = await run(ReportMerge, MERGE_ARGV);

    // Both in Understand: explain rule is the earlier Step.
    expect(nextStepsOf(stderr).slice(1)).toEqual([
      expect.stringMatching(/^ {2}thymian explain rule/),
      expect.stringMatching(/^ {2}Fix the API description/),
    ]);
  });
});

describe('carrying flags over', () => {
  let configPath: string;

  beforeEach(() => {
    configPath = join(tmpDir, 'thymian.config.yaml');
    writeFileSync(
      configPath,
      [
        'targetUrl: http://from-config.example',
        'specifications:',
        '  - type: openapi',
        '    location: ./from-config.yaml',
        'plugins: {}',
        '',
      ].join('\n'),
    );
  });

  it('carries --config, --spec, --traffic and --cwd, and a repeated --spec with all its values', async () => {
    answer(command('validate'));

    const { stderr } = await run(ReportMerge, [
      ...MERGE_ARGV,
      '--config',
      configPath,
      '--spec',
      'openapi:./a.yaml',
      '--spec',
      'openapi:./b.yaml',
      '--traffic',
      'har:./t.har',
      '--cwd',
      tmpDir,
    ]);

    expect(nextStepsOf(stderr)[1]).toBe(
      `  thymian validate --config ${configPath} --spec openapi:./a.yaml --spec openapi:./b.yaml --traffic har:./t.har --cwd ${tmpDir} — why validate`,
    );
  });

  it('takes nothing from the config file', async () => {
    answer(command('test', 'thymian test --target-url <url>'));

    const { stderr } = await run(ReportMerge, [
      ...MERGE_ARGV,
      '--config',
      configPath,
    ]);

    expect(nextStepsOf(stderr)[1]).toBe(
      `  thymian test --target-url <url> --config ${configPath} — why test`,
    );
  });

  it('never carries --option or --rule-severity', async () => {
    answer(command('lint'));

    const { stderr } = await run(ReportMerge, [
      ...MERGE_ARGV,
      '--option',
      'reporter.summaryOnly=true',
      '--rule-severity',
      'error',
    ]);

    expect(nextStepsOf(stderr)[1]).toBe('  thymian lint — why lint');
  });

  it('carries a flag only to a command that defines it', async () => {
    // `generate rule` defines --cwd, but neither --spec nor --config.
    answer(command('generate:rule', 'thymian generate rule'));

    const { stderr } = await run(ReportMerge, [
      ...MERGE_ARGV,
      '--config',
      configPath,
      '--spec',
      'openapi:./a.yaml',
      '--cwd',
      tmpDir,
    ]);

    expect(nextStepsOf(stderr)[1]).toBe(
      `  thymian generate rule --cwd ${tmpDir} — why generate:rule`,
    );
  });

  it('replaces a placeholder for a carried flag with the passed value', async () => {
    answer(command('analyze', 'thymian analyze --traffic <type>:<location>'));

    const { stderr } = await run(ReportMerge, [
      ...MERGE_ARGV,
      '--traffic',
      'har:./t.har',
    ]);

    expect(nextStepsOf(stderr)[1]).toBe(
      '  thymian analyze --traffic har:./t.har — why analyze',
    );
  });

  it('prints a value as it was passed, unquoted', async () => {
    answer(command('lint'));
    const spaced = join(tmpDir, 'my project');

    const { stderr } = await run(ReportMerge, [...MERGE_ARGV, '--cwd', spaced]);

    expect(nextStepsOf(stderr)[1]).toBe(
      `  thymian lint --cwd ${spaced} — why lint`,
    );
  });
});

describe('a throwing listener', () => {
  it('changes neither the exit code nor stdout', async () => {
    mockState.reportConvertResult = { report: findingsReport(), unclaimed: [] };
    const quiet = await run(ReportMerge, [...MERGE_ARGV, '--no-guidance']);

    vi.mocked(queryNextSteps).mockRejectedValueOnce(new Error('query failed'));
    const failing = await run(ReportMerge, MERGE_ARGV);

    expect(failing.exitCode).toBe(quiet.exitCode);
    expect(failing.stdout).toBe(quiet.stdout);
    expect(failing.stderr).not.toContain('Next steps:');
  });
});

describe('the commands on ThymianBaseCommand', () => {
  it('generate config prints its Next Steps', async () => {
    const { stderr, error } = await run(GenerateConfig, [
      '--no-interactive',
      '--cwd',
      tmpDir,
      '--for-spec',
      'openapi:./api.yaml',
    ]);

    expect(error).toBeUndefined();
    expect(nextStepsOf(stderr)).toEqual([
      'Next steps:',
      `  thymian validate --cwd ${tmpDir} — check what you generated`,
      `  thymian lint --cwd ${tmpDir} — check the API description`,
    ]);
  });

  it('generate rule prints its Next Steps', async () => {
    vi.mocked(input).mockResolvedValueOnce('my-rule').mockResolvedValue('');
    vi.mocked(select).mockResolvedValue('error');
    vi.mocked(checkbox).mockResolvedValueOnce(['static']).mockResolvedValue([]);

    const { stderr, error } = await run(GenerateRule, [
      '--cwd',
      tmpDir,
      '--url',
      '',
      '--output',
      'my-rule',
    ]);

    expect(error).toBeUndefined();
    expect(nextStepsOf(stderr)).toEqual([
      'Next steps:',
      `  thymian lint --cwd ${tmpDir} — run your new rule`,
    ]);
  });
});
