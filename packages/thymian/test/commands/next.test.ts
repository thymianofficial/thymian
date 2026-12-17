import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Config } from '@oclif/core';
import { captureOutput } from '@oclif/test';
import { ERROR_RECORD_VERSION } from '@thymian/common-cli';
import { ajv, RECENT_ERROR_WINDOW_MS } from '@thymian/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Next from '../../src/commands/next.js';
import { runNextStepsFromSource } from '../support/next-steps.js';
import { loadThymianOclifConfig } from '../support/oclif-config.js';

/**
 * `thymian next`, run in-process the way a user runs it, against a project
 * laid out on disk, with the real query and the real Facts. It asserts on
 * stdout and the exit code only.
 */

const root = fileURLToPath(new URL('../../', import.meta.url));
// As the CLI loads it with the default config's plugins: the sampler's
// commands are loaded, `init` is not (yet).
const oclifConfig = await Config.load({
  root,
  pluginAdditions: { core: ['@thymian/plugin-sampler'], path: root },
});
// The package alone: the sampler's commands are not loaded.
const withoutSampler = await loadThymianOclifConfig();
const cacheDirKey = oclifConfig.scopedEnvVarKey('CACHE_DIR');

Next.id = 'next';

const schema = JSON.parse(
  readFileSync(
    new URL('../../schemas/next.schema.json', import.meta.url),
    'utf-8',
  ),
);
const validatePayload = ajv.compile(schema);

const DOCS = 'https://thymian.dev';
const START_API = `Start the API you want to test: ${DOCS}/tutorials/thymian-test-workflow/`;
const RECORD_TRAFFIC = `Record traffic of your API, for example as a HAR file: ${DOCS}/tutorials/thymian-analyze-workflow/`;

let project: string;
let cacheDir: string;

beforeEach(() => {
  project = mkdtempSync(join(os.tmpdir(), 'thymian-next-project-'));
  cacheDir = mkdtempSync(join(os.tmpdir(), 'thymian-next-cache-'));
  process.env[cacheDirKey] = cacheDir;
  vi.spyOn(process, 'cwd').mockReturnValue(project);

  // The spec search a plugin answers: here, it finds `openapi.yaml` in cwd.
  // Every other hook as `runNextStepsFromSource` runs it.
  const hooks = runNextStepsFromSource();
  const runHook = hooks.getMockImplementation()!;
  hooks.mockImplementation(async function (
    this: Config,
    event,
    options,
    ...rest
  ) {
    if (event !== 'thymian.spec-search') {
      return runHook.call(this, event, options, ...rest);
    }

    const { cwd } = options as { cwd: string };
    const specifications = existsSync(join(cwd, 'openapi.yaml'))
      ? [{ type: 'openapi', location: 'openapi.yaml' }]
      : [];

    return {
      successes: [{ result: { specifications }, plugin: this.pjson }],
      failures: [],
    };
  } as Config['runHook']);
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env[cacheDirKey];
  rmSync(project, { recursive: true, force: true });
  rmSync(cacheDir, { recursive: true, force: true });
  process.exitCode = undefined;
});

type Run = { stdout: string; stderr: string; exitCode: number };

async function next(argv: string[] = [], config = oclifConfig): Promise<Run> {
  process.exitCode = undefined;

  const { stdout, stderr, error } = await captureOutput(() =>
    Next.run(argv, config),
  );

  return {
    stdout,
    stderr,
    exitCode:
      (error as { oclif?: { exit?: number } } | undefined)?.oclif?.exit ??
      Number(process.exitCode ?? 0),
  };
}

/** `next`'s text output, as lines, without the final newline. */
async function lines(argv: string[] = []): Promise<string[]> {
  const { stdout, exitCode } = await next(argv);

  expect(exitCode).toBe(0);

  return stdout.replace(/\n$/, '').split('\n');
}

async function json(argv: string[] = []): Promise<unknown> {
  const { stdout, exitCode } = await next([...argv, '--json']);

  expect(exitCode).toBe(0);
  const payload: unknown = JSON.parse(stdout);
  expect(validatePayload(payload), JSON.stringify(validatePayload.errors)).toBe(
    true,
  );

  return payload;
}

function write(path: string, content: string, dir = project): void {
  mkdirSync(join(dir, path, '..'), { recursive: true });
  writeFileSync(join(dir, path), content);
}

function config(
  lines: string[] = [],
  dir = project,
  name = 'thymian.config.yaml',
): void {
  write(name, `${['plugins: {}', ...lines].join('\n')}\n`, dir);
}

function errorRecord(commandName: string, age: number): void {
  writeFileSync(
    join(cacheDir, 'last_error.json'),
    JSON.stringify({
      recordVersion: ERROR_RECORD_VERSION,
      name: 'Error',
      message: 'boom',
      commandName,
      timestamp: Date.now() - age,
      argv: [],
      version: { architecture: 'x64', cliVersion: '0', nodeVersion: '22' },
      pluginVersions: [],
    }),
  );
}

describe('the config', () => {
  it('without one, points at the command that sets the project up', async () => {
    expect(await lines()).toEqual([
      'Set up',
      '  thymian generate config — write a configuration',
      `  ${START_API}`,
      `  ${RECORD_TRAFFIC}`,
    ]);
  });

  it('with one, points at validate', async () => {
    config();

    expect(await lines()).toEqual([
      'Set up',
      '  thymian validate — check that the API description is valid',
      `  ${START_API}`,
      `  ${RECORD_TRAFFIC}`,
    ]);
  });

  it('that does not load, still answers with validate, and exits 0', async () => {
    write('thymian.config.yaml', 'autoload: 42\ntargetUrl: http://x\n');
    write('openapi.yaml', 'openapi: 3.1.0\n');

    expect(await lines()).toEqual([
      'Set up',
      '  thymian validate — check that the API description is valid',
      `  ${START_API}`,
      `  ${RECORD_TRAFFIC}`,
    ]);
  });
});

describe('the specification', () => {
  const evaluateWithoutTarget = [
    'Evaluate',
    '  thymian lint — check the API description',
    '  thymian test --target-url <url> — evaluate the running API',
  ];

  it('found by the config suggests lint and test', async () => {
    config(['specifications:', '  - type: openapi', '    location: api.yaml']);

    expect(await lines()).toEqual(
      expect.arrayContaining(evaluateWithoutTarget),
    );
  });

  it('found by --spec suggests lint and test, with --spec carried over', async () => {
    expect(await lines(['--spec', 'openapi:api.yaml'])).toEqual(
      expect.arrayContaining([
        'Evaluate',
        '  thymian lint --spec openapi:api.yaml — check the API description',
        '  thymian test --target-url <url> --spec openapi:api.yaml — evaluate the running API',
      ]),
    );
  });

  it('found by spec search suggests lint and test', async () => {
    write('openapi.yaml', 'openapi: 3.1.0\n');

    expect(await lines()).toEqual(
      expect.arrayContaining(evaluateWithoutTarget),
    );
  });

  it('not found suggests no evaluation', async () => {
    config();

    expect(await lines()).not.toContain('Evaluate');
  });
});

describe('the target, the traffic and the sampler hooks', () => {
  const spec = ['specifications:', '  - type: openapi', '    location: a.yaml'];

  it('a configured target drops the manual step and its placeholder', async () => {
    config([...spec, 'targetUrl: http://localhost:8080']);

    const output = await lines();

    expect(output).toContain('  thymian test — evaluate the running API');
    expect(output).not.toContain(`  ${START_API}`);
  });

  it('configured traffic drops the manual step and suggests analyze', async () => {
    config([...spec, 'traffic:', '  - type: har', '    location: t.har']);

    const output = await lines();

    expect(output).toContain('  thymian analyze — evaluate recorded traffic');
    expect(output).not.toContain(`  ${RECORD_TRAFFIC}`);
  });

  it('without sampler hooks, suggests sampler init under Tailor', async () => {
    config(spec);

    expect((await lines()).slice(-2)).toEqual([
      'Tailor',
      '  thymian sampler init — shape the requests that test sends',
    ]);
  });

  it('with sampler hooks, suggests sampler check', async () => {
    config(spec);
    mkdirSync(join(project, '.thymian', 'sampler', 'hooks'), {
      recursive: true,
    });

    expect((await lines()).slice(-2)).toEqual([
      'Tailor',
      '  thymian sampler check — try your sampler hooks against the API',
    ]);
  });
});

describe('a recent error', () => {
  it('suggests feedback last, set apart, naming the failed command', async () => {
    config();
    errorRecord('sampler:check', 60_000);

    expect((await lines()).slice(-2)).toEqual([
      '',
      'thymian feedback — report the error of thymian sampler check',
    ]);
  });

  it('outside the window, suggests no feedback', async () => {
    config();
    errorRecord('test', RECENT_ERROR_WINDOW_MS + 60_000);

    expect((await lines()).join('\n')).not.toContain('feedback');
  });

  it('naming no command, keeps the generic why', async () => {
    config();
    errorRecord('unknown command', 60_000);

    expect((await lines()).at(-1)).toBe(
      'thymian feedback — report the error of your last command',
    );
  });

  it('is left as it was', async () => {
    errorRecord('test', 60_000);
    const before = readFileSync(join(cacheDir, 'last_error.json'), 'utf-8');

    await next(['--no-such-flag']);

    expect(readFileSync(join(cacheDir, 'last_error.json'), 'utf-8')).toBe(
      before,
    );
  });
});

describe('the flags', () => {
  it('--cwd checks the Facts there, and carries over', async () => {
    const other = mkdtempSync(join(os.tmpdir(), 'thymian-next-other-'));

    try {
      config([], other);

      expect((await lines(['--cwd', other])).slice(0, 2)).toEqual([
        'Set up',
        `  thymian validate --cwd ${other} — check that the API description is valid`,
      ]);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('--config checks the Facts against that file, and carries over', async () => {
    config(['targetUrl: http://localhost:8080'], project, 'ci.yaml');

    expect(await lines(['--config', 'ci.yaml'])).toEqual([
      'Set up',
      '  thymian validate --config ci.yaml — check that the API description is valid',
      `  ${RECORD_TRAFFIC}`,
    ]);
  });

  it('--no-guidance leaves stdout unchanged', async () => {
    config();

    const { stdout } = await next();
    const { stdout: quiet, exitCode } = await next(['--no-guidance']);

    expect(quiet).toBe(stdout);
    expect(exitCode).toBe(0);
  });
});

describe('the list', () => {
  it('drops a command that is not loaded, and keeps the Manual Steps', async () => {
    config(['specifications:', '  - type: openapi', '    location: a.yaml']);

    const { stdout } = await next([], withoutSampler);

    expect(stdout).not.toContain('sampler');
    expect(stdout).toContain(START_API);
  });

  it('puts the Phases in order, a blank line between them', async () => {
    config([
      'specifications:',
      '  - type: openapi',
      '    location: a.yaml',
      'targetUrl: http://localhost:8080',
      'traffic:',
      '  - type: har',
      '    location: t.har',
    ]);
    errorRecord('lint', 60_000);

    expect(await lines()).toEqual([
      'Set up',
      '  thymian validate — check that the API description is valid',
      '',
      'Evaluate',
      '  thymian lint — check the API description',
      '  thymian test — evaluate the running API',
      '  thymian analyze — evaluate recorded traffic',
      '',
      'Tailor',
      '  thymian sampler init — shape the requests that test sends',
      '',
      'thymian feedback — report the error of thymian lint',
    ]);
  });

  it('says so when nothing applies', async () => {
    nothingApplies();

    const { stdout, exitCode } = await next();

    expect(stdout).toBe('Nothing to suggest for this project.\n');
    expect(exitCode).toBe(0);
  });
});

describe('--json', () => {
  it('prints the same steps, in the same order, as one Command Document', async () => {
    config(['specifications:', '  - type: openapi', '    location: a.yaml']);
    errorRecord('test', 60_000);

    expect(await json(['--config', 'thymian.config.yaml'])).toEqual({
      steps: [
        {
          phase: 'set-up',
          kind: 'command',
          command: 'thymian validate --config thymian.config.yaml',
          why: 'check that the API description is valid',
        },
        {
          phase: 'set-up',
          kind: 'manual',
          text: 'Start the API you want to test.',
          url: `${DOCS}/tutorials/thymian-test-workflow/`,
        },
        {
          phase: 'set-up',
          kind: 'manual',
          text: 'Record traffic of your API, for example as a HAR file.',
          url: `${DOCS}/tutorials/thymian-analyze-workflow/`,
        },
        {
          phase: 'evaluate',
          kind: 'command',
          command: 'thymian lint --config thymian.config.yaml',
          why: 'check the API description',
        },
        {
          phase: 'evaluate',
          kind: 'command',
          command:
            'thymian test --target-url <url> --config thymian.config.yaml',
          why: 'evaluate the running API',
        },
        {
          phase: 'tailor',
          kind: 'command',
          command: 'thymian sampler init --config thymian.config.yaml',
          why: 'shape the requests that test sends',
        },
      ],
      feedback: {
        command: 'thymian feedback',
        why: 'report the error of thymian test',
      },
    });
  });

  // The text line of each JSON step, as `next` prints it.
  function lineOf(step: Record<string, string>): string {
    return step.kind === 'command'
      ? `  ${step.command} — ${step.why}`
      : `  ${step.text.replace(/\.$/, '')}: ${step.url}`;
  }

  it.each<[string, () => void, string[]]>([
    ['no config', () => undefined, []],
    ['a config', () => config(), []],
    [
      'a config that does not load',
      () => write('thymian.config.yaml', 'autoload: 42\n'),
      [],
    ],
    ['--spec', () => config(), ['--spec', 'openapi:api.yaml']],
    ['--cwd', () => config(), ['--cwd', '.']],
    ['spec search', () => write('openapi.yaml', 'openapi: 3.1.0\n'), []],
  ])(
    'with %s, carries the same steps in the same order as the text',
    async (_, setUp, argv) => {
      setUp();

      const payload = (await json(argv)) as {
        steps: Record<string, string>[];
      };
      const text = (await lines(argv)).filter(
        (line) =>
          line.startsWith('  ') && !line.startsWith('  thymian feedback'),
      );

      expect(payload.steps.map(lineOf)).toEqual(text);
    },
  );

  it('has no feedback without a recent error', async () => {
    config();

    expect(await json()).not.toHaveProperty('feedback');
  });

  it('is {"steps": []} when nothing applies', async () => {
    nothingApplies();

    const { stdout, exitCode } = await next(['--json']);

    expect(exitCode).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ steps: [] });
  });

  it('holds exactly one JSON document on stdout, unchanged by --no-guidance', async () => {
    config();

    const { stdout } = await next(['--json']);
    const { stdout: quiet } = await next(['--json', '--no-guidance']);

    expect(() => JSON.parse(stdout)).not.toThrow();
    expect(quiet).toBe(stdout);
  });

  it('ends a bad flag in the Error Document, exit 2', async () => {
    const { stdout, exitCode } = await next(['--json', '--spec', 'no-colon']);

    expect(exitCode).toBe(2);
    expect(JSON.parse(stdout)).toEqual({
      error: expect.objectContaining({ message: expect.any(String) }),
    });
  });
});

/**
 * A project where nothing from Start applies: a config with a target and
 * traffic but no specification, no recent error, and no command loaded but
 * `next`, so `validate` drops out.
 */
function nothingApplies(): void {
  config([
    'targetUrl: http://localhost:8080',
    'traffic:',
    '  - type: har',
    '    location: t.har',
  ]);
  vi.spyOn(Config.prototype, 'commandIDs', 'get').mockReturnValue(['next']);
}
