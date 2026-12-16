import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Command, Config, Errors, Flags } from '@oclif/core';
import { ThymianBaseError } from '@thymian/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseCliRunCommand } from '../src/base-cli-run-command.js';
import { input } from '../src/prompts.js';
import { ThymianBaseCommand } from '../src/thymian-base-command.js';

/**
 * `--json` on both base classes, as a caller of the CLI sees it (ADR-0035):
 * stdout holds exactly one JSON document, pretty with a trailing newline, and
 * the exit code tells its shape — `0`/`1` a payload, `2` the Error Document.
 */

const fixtureRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'repro',
);

// Each run pays oclif's cold config load, which exceeds vitest's 5 s default
// on the Windows CI runner.
vi.setConfig({ testTimeout: 20_000 });

const NEXT_STEPS = 'NEXT STEPS';

// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string) => s.replace(/\u001B\[[0-9;]*m/g, '');

let workDir: string;
let detectedSpecs: { type: string; location: string }[];

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'thymian-command-document-'));
  // A failed run writes an error record into the CLI's cache dir.
  vi.stubEnv('REPRO_CACHE_DIR', workDir);
  detectedSpecs = [];
  vi.spyOn(Config.prototype, 'runHook').mockImplementation((async (
    event: string,
  ) => {
    if (event === 'thymian.next-steps') {
      console.error(NEXT_STEPS);
    }
    if (event === 'thymian.spec-search' && detectedSpecs.length > 0) {
      return {
        failures: [],
        successes: [{ result: { specifications: detectedSpecs } }],
      };
    }
    return { failures: [], successes: [] };
  }) as Config['runHook']);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(workDir, { recursive: true, force: true });
});

/** Run a command, then oclif's `handle()`, as `execute()` does. */
async function runToEnd(
  command: typeof Command,
  argv: string[],
): Promise<{
  stdout: string;
  stderr: string;
  /** stdout and stderr as a terminal shows them, interleaved. */
  terminal: string;
  exitCode: number | undefined;
}> {
  const out: string[] = [];
  const err: string[] = [];
  const terminal: string[] = [];
  const to = (stream: string[]) => (text: string) => {
    stream.push(text);
    terminal.push(text);
  };
  const toOut = to(out);
  const toErr = to(err);
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    toOut(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    toErr(String(chunk));
    return true;
  });
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    toOut(`${args.map(String).join(' ')}\n`);
  });
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    toErr(`${args.map(String).join(' ')}\n`);
  });
  let exitCode: number | undefined;
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    exitCode = code;
    return undefined as never;
  }) as typeof process.exit);

  const previousExitCode = process.exitCode;
  process.exitCode = undefined;
  try {
    await command.run(argv, fixtureRoot);
    exitCode ??= process.exitCode === undefined ? 0 : Number(process.exitCode);
  } catch (error) {
    await Errors.handle(error as Error);
  } finally {
    process.exitCode = previousExitCode;
  }

  return {
    stdout: out.join(''),
    stderr: stripAnsi(err.join('')),
    terminal: stripAnsi(terminal.join('')),
    exitCode,
  };
}

/** stdout as exactly one Command Document, printed the one way it is printed. */
function oneDocument(stdout: string): Record<string, unknown> {
  const document = JSON.parse(stdout);
  expect(stdout).toBe(`${JSON.stringify(document, null, 2)}\n`);
  return document;
}

class Returning extends ThymianBaseCommand<typeof Returning> {
  static override id = 'returning';
  static override flags = {
    color: Flags.string({ options: ['red', 'green'] }),
  };

  override async run(): Promise<{ rules: string[] }> {
    this.log('HUMAN OUTPUT');
    this.guidance('GUIDANCE');
    return { rules: ['a', 'b'] };
  }
}

const failWith = (error: unknown) =>
  class Failing extends ThymianBaseCommand<typeof Failing> {
    static override id = 'failing';

    override async run(): Promise<void> {
      throw error;
    }
  };

class Prompting extends ThymianBaseCommand<typeof Prompting> {
  static override id = 'prompting';

  override async run(): Promise<string> {
    return input({ message: 'Which rule?' });
  }
}

const withCause = new ThymianBaseError('Cannot load plugin "x".', {
  name: 'PluginLoadError',
  code: 'E_PLUGIN',
  ref: 'https://thymian.dev/references/errors/plugin-load-error/',
  suggestions: ['Check that it is installed.'],
  cause: new Error('DEEP CAUSE'),
});

/**
 * `BaseCliRunCommand.init()` resolves a Thymian config in `--cwd`; with no
 * specification needed and nothing autoloaded, it starts on an empty folder.
 */
class RunFailing extends BaseCliRunCommand<typeof RunFailing> {
  static override id = 'run-failing';
  static override requiresSpecifications = false;

  override async run(): Promise<void> {
    throw withCause;
  }
}

class RunReturning extends BaseCliRunCommand<typeof RunReturning> {
  static override id = 'run-returning';
  static override requiresSpecifications = false;

  override async run(): Promise<{ rules: string[] }> {
    return { rules: ['a', 'b'] };
  }
}

class NeedsSpec extends BaseCliRunCommand<typeof NeedsSpec> {
  static override id = 'lint';

  override async run(): Promise<string> {
    return 'ran';
  }
}

class NeedsTraffic extends BaseCliRunCommand<typeof NeedsTraffic> {
  static override id = 'analyze';
  static override requiresSpecifications = false;
  static override requiresTraffic = true;

  override async run(): Promise<string> {
    return 'ran';
  }
}

describe('--json on a run that succeeds', () => {
  it('prints the return value once, pretty, and nothing else', async () => {
    const { stdout, stderr, exitCode } = await runToEnd(Returning, [
      '--json',
      '--suppress-feedback',
    ]);

    expect(oneDocument(stdout)).toEqual({ rules: ['a', 'b'] });
    expect(stdout).not.toContain('HUMAN OUTPUT');
    expect(stderr).toContain('GUIDANCE');
    expect(stderr).toContain(NEXT_STEPS);
    expect(exitCode).toBe(0);
  });

  it.each([
    ['ThymianBaseCommand', Returning, []],
    ['BaseCliRunCommand', RunReturning, ['--no-autoload', '--cwd']],
  ] as const)(
    'prints the Next Steps after the Command Document on %s, as without --json',
    async (_, command, argv) => {
      const { stdout, terminal } = await runToEnd(command, [
        '--json',
        '--suppress-feedback',
        ...argv,
        ...(argv.length > 0 ? [workDir] : []),
      ]);

      expect(oneDocument(stdout)).toEqual({ rules: ['a', 'b'] });
      expect(terminal.indexOf(NEXT_STEPS)).toBeGreaterThan(
        terminal.indexOf(stdout),
      );
    },
  );

  it('prints the same stdout with --no-guidance', async () => {
    const withGuidance = await runToEnd(Returning, ['--json']);
    const without = await runToEnd(Returning, ['--json', '--no-guidance']);

    expect(without.stdout).toBe(withGuidance.stdout);
    expect(without.stderr).not.toContain('GUIDANCE');
  });

  it('leaves a run without --json as it was', async () => {
    const { stdout, exitCode } = await runToEnd(Returning, [
      '--suppress-feedback',
    ]);

    expect(stdout).toBe('HUMAN OUTPUT\n');
    expect(exitCode).toBe(0);
  });

  it('says in the help that --json prints one JSON document to stdout', () => {
    for (const base of [ThymianBaseCommand, BaseCliRunCommand]) {
      expect(base.enableJsonFlag).toBe(true);
      expect(base.baseFlags.json.description).toContain(
        'one JSON document to stdout',
      );
    }
  });
});

describe('--json on a run that fails', () => {
  it.each([
    [
      'an unknown flag',
      Returning,
      ['--nope'],
      { name: 'NonExistentFlagsError' },
    ],
    [
      'a bad option value',
      Returning,
      ['--color', 'purple'],
      { name: 'FlagInvalidOptionError' },
    ],
    [
      'an oclif CLIError',
      failWith(
        new Errors.CLIError('boom', {
          exit: 3,
          code: 'E_BOOM',
          suggestions: ['Try again.'],
        }),
      ),
      [],
      {
        name: 'CLIError',
        message: 'boom',
        code: 'E_BOOM',
        suggestions: ['Try again.'],
      },
    ],
    [
      'a plain Error',
      failWith(new TypeError('plain boom')),
      [],
      { name: 'TypeError', message: 'plain boom' },
    ],
    [
      'a ThymianBaseError',
      failWith(withCause),
      [],
      {
        name: 'PluginLoadError',
        message: 'Cannot load plugin "x".',
        code: 'E_PLUGIN',
        ref: 'https://thymian.dev/references/errors/plugin-load-error/',
        suggestions: ['Check that it is installed.'],
      },
    ],
    [
      'a prompt',
      Prompting,
      [],
      {
        name: 'PromptRefusedError',
        message: expect.stringContaining('--json'),
      },
    ],
  ] as const)(
    'prints the Error Document for %s and exits 2',
    async (_, command, argv, expected) => {
      const { stdout, stderr, exitCode } = await runToEnd(command, [
        ...argv,
        '--json',
      ]);

      const document = oneDocument(stdout);
      expect(document).toEqual({ error: expect.objectContaining(expected) });
      for (const key of ['oclif', 'exit', 'cause', 'severity', 'stack']) {
        expect(document.error).not.toHaveProperty(key);
      }
      expect(exitCode).toBe(2);
      // The error is not printed a second time, to stderr.
      expect(stderr).not.toContain('Error:');
    },
  );

  it('suggests the flags when a prompt is refused', async () => {
    const { stdout } = await runToEnd(Prompting, ['--json']);

    expect(oneDocument(stdout)).toMatchObject({
      error: {
        message: expect.stringContaining('Which rule?'),
        suggestions: expect.arrayContaining([
          expect.stringContaining('thymian prompting --help'),
        ]),
      },
    });
  });

  it('sends causes and stack traces to stderr only, with --debug', async () => {
    const { stdout, stderr, exitCode } = await runToEnd(RunFailing, [
      '--json',
      '--debug',
      '--no-autoload',
      '--cwd',
      workDir,
    ]);

    expect(oneDocument(stdout)).toMatchObject({
      error: { name: 'PluginLoadError', code: 'E_PLUGIN' },
    });
    expect(stdout).not.toContain('DEEP CAUSE');
    expect(stderr).toContain('DEEP CAUSE');
    expect(stderr).toContain('at ');
    expect(exitCode).toBe(2);
  });

  it('keeps the human error on stderr without --json', async () => {
    const { stdout, stderr, exitCode } = await runToEnd(RunFailing, [
      '--no-autoload',
      '--cwd',
      workDir,
    ]);

    expect(stdout).toBe('');
    expect(stderr).toContain('PluginLoadError: Cannot load plugin "x".');
    expect(exitCode).toBe(2);
  });
});

describe('--json on a BaseCliRunCommand that fails', () => {
  class RunFailingWith extends BaseCliRunCommand<typeof RunFailingWith> {
    static override id = 'run-failing-with';
    static override requiresSpecifications = false;
    static error: unknown;

    override async run(): Promise<void> {
      throw RunFailingWith.error;
    }
  }

  it.each([
    ['an unknown flag', ['--nope'], undefined, 'NonExistentFlagsError'],
    [
      'a bad option value',
      ['--log-level', 'loud'],
      undefined,
      'FlagInvalidOptionError',
    ],
    ['a CLIError', [], new Errors.CLIError('boom', { exit: 3 }), 'CLIError'],
    ['a plain Error', [], new TypeError('plain boom'), 'TypeError'],
  ] as const)(
    'prints the Error Document for %s and exits 2',
    async (_, argv, error, name) => {
      RunFailingWith.error = error;

      const { stdout, exitCode } = await runToEnd(RunFailingWith, [
        ...argv,
        '--json',
        '--no-autoload',
        '--cwd',
        workDir,
      ]);

      expect(oneDocument(stdout)).toEqual({
        error: expect.objectContaining({ name }),
      });
      expect(exitCode).toBe(2);
    },
  );

  it('sends the trace to stderr for --debug even when parsing fails', async () => {
    const { stdout, stderr } = await runToEnd(RunFailingWith, [
      '--nope',
      '--json',
      '--debug',
    ]);

    expect(oneDocument(stdout)).toMatchObject({
      error: { name: 'NonExistentFlagsError' },
    });
    expect(stderr).toContain('at ');
  });
});

describe('--json when no specification or traffic is found', () => {
  it('names --spec and generate config when nothing is found', async () => {
    const { stdout, exitCode } = await runToEnd(NeedsSpec, [
      '--json',
      '--cwd',
      workDir,
    ]);

    expect(oneDocument(stdout)).toMatchObject({
      error: {
        name: 'SpecificationNotFoundError',
        message: expect.stringContaining('No specification found.'),
        suggestions: [
          expect.stringContaining('thymian lint --spec openapi:./openapi.yaml'),
          expect.stringContaining('thymian generate config'),
        ],
      },
    });
    expect(exitCode).toBe(2);
  });

  it('names every detected specification', async () => {
    detectedSpecs = [
      { type: 'openapi', location: 'a.yaml' },
      { type: 'openapi', location: 'b.yaml' },
    ];

    const { stdout, exitCode } = await runToEnd(NeedsSpec, [
      '--json',
      '--cwd',
      workDir,
    ]);

    expect(oneDocument(stdout)).toMatchObject({
      error: {
        name: 'SpecificationNotFoundError',
        suggestions: [
          'Rerun with --spec to use a detected file: thymian lint --spec openapi:a.yaml',
          'Rerun with --spec to use a detected file: thymian lint --spec openapi:b.yaml',
          'Or generate a reusable config: thymian generate config --for-spec openapi:a.yaml',
        ],
      },
    });
    expect(exitCode).toBe(2);
  });

  it('names --traffic when no traffic is found', async () => {
    const { stdout, exitCode } = await runToEnd(NeedsTraffic, [
      '--json',
      '--cwd',
      workDir,
    ]);

    expect(oneDocument(stdout)).toMatchObject({
      error: {
        name: 'TrafficNotFoundError',
        suggestions: expect.arrayContaining([
          expect.stringContaining(
            'thymian analyze --traffic har:./traffic.har',
          ),
          expect.stringContaining('generate config'),
        ]),
      },
    });
    expect(exitCode).toBe(2);
  });

  it('keeps the stderr text without --json', async () => {
    const { stdout, stderr, exitCode } = await runToEnd(NeedsSpec, [
      '--cwd',
      workDir,
    ]);

    expect(stdout).toBe('');
    expect(stderr).toContain('No specification found.\n');
    expect(stderr).toContain(`  - No config file at ${workDir}`);
    expect(stderr).toContain('  $ thymian lint --spec openapi:./openapi.yaml');
    expect(stderr).toContain('  $ thymian generate config');
    expect(exitCode).toBe(2);
  });
});
