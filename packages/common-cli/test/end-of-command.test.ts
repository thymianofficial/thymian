import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Args, Command, Config, Errors } from '@oclif/core';
import { ThymianBaseError } from '@thymian/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseCliRunCommand } from '../src/base-cli-run-command.js';
import { Feedback } from '../src/feedback.js';
import { ThymianBaseCommand } from '../src/thymian-base-command.js';

/**
 * The end of a command, as a user sees it on stderr: on a failed run the
 * error comes first, printed once, and the feedback tip follows it. oclif's
 * `handle()` runs after the command, as it does in `execute()`, and must not
 * print the error a second time.
 */

const fixtureRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'repro',
);

// Each run pays oclif's cold config load, which exceeds vitest's 5 s default
// on the Windows CI runner.
vi.setConfig({ testTimeout: 20_000 });

const TIP = 'FEEDBACK TIP';
const NEXT_STEPS = 'NEXT STEPS';

// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string) => s.replace(/\u001B\[[0-9;]*m/g, '');

let cacheDir: string;

beforeEach(() => {
  // A failed run writes an error record into the CLI's cache dir.
  cacheDir = mkdtempSync(join(tmpdir(), 'thymian-end-of-command-'));
  vi.stubEnv('REPRO_CACHE_DIR', cacheDir);
  // `Command.run()` reloads the config it is given, so the spy sits on the
  // prototype.
  vi.spyOn(Config.prototype, 'runHook').mockImplementation((async (
    event: string,
  ) => {
    if (event === 'thymian.feedback') {
      console.error(TIP);
    }
    if (event === 'thymian.next-steps') {
      console.error(NEXT_STEPS);
    }
    return { failures: [], successes: [] };
  }) as Config['runHook']);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(cacheDir, { recursive: true, force: true });
});

class FailingThymianCommand extends ThymianBaseCommand<
  typeof FailingThymianCommand
> {
  static override id = 'failing';

  override async run(): Promise<void> {
    throw new Errors.CLIError('boom', { exit: 3 });
  }
}

/**
 * `BaseCliRunCommand.init()` resolves a whole Thymian config; its `catch()`
 * and `finally()` do not depend on that, so this stand-in only wires up the
 * feedback tip.
 */
class FailingRunCommand extends BaseCliRunCommand<typeof FailingRunCommand> {
  static override id = 'failing';

  override async init(): Promise<void> {
    this.feedback = new Feedback(false, () =>
      this.config.runHook('thymian.feedback', {}),
    );
  }

  override async run(): Promise<void> {
    throw new ThymianBaseError('boom');
  }
}

class NeedsArg extends ThymianBaseCommand<typeof NeedsArg> {
  static override id = 'greet';
  static override args = {
    name: Args.string({ required: true, description: 'who to greet' }),
  };

  override async run(): Promise<void> {
    this.log(`Hello ${this.args.name}`);
  }
}

/** Run a command, then oclif's `handle()`, as `execute()` does. */
async function runToEnd(
  command: typeof Command,
): Promise<{ stderr: string; exitCode: number | undefined }> {
  const lines: string[] = [];
  for (const method of ['error', 'log'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
  }
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  });
  let exitCode: number | undefined;
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    exitCode = code;
    return undefined as never;
  }) as typeof process.exit);

  const previousExitCode = process.exitCode;
  try {
    await command.run([], fixtureRoot);
  } catch (error) {
    await Errors.handle(error as Error);
  } finally {
    process.exitCode = previousExitCode;
  }

  return { stderr: stripAnsi(lines.join('\n')), exitCode };
}

describe.each([
  ['ThymianBaseCommand', FailingThymianCommand, 'Error: boom', 3],
  ['BaseCliRunCommand', FailingRunCommand, 'ThymianError: boom', 2],
] as const)('%s on a failed run', (_, command, printed, exit) => {
  it('prints the error once, then the Next Steps, then the feedback tip', async () => {
    const { stderr } = await runToEnd(command);

    expect(stderr.split(printed)).toHaveLength(2);
    // oclif's own pretty-printing, not the stack it falls back to. Its marker
    // is `›`, or `»` where the terminal lacks Unicode, as on Windows.
    expect(stderr).toMatch(new RegExp(` [›»] {3}${printed}`));
    expect(stderr.indexOf(printed)).toBeLessThan(stderr.indexOf(NEXT_STEPS));
    expect(stderr.indexOf(NEXT_STEPS)).toBeLessThan(stderr.indexOf(TIP));
    expect(stderr.trimEnd().endsWith(TIP)).toBe(true);
  });

  it('keeps the exit code', async () => {
    const { exitCode } = await runToEnd(command);

    expect(exitCode).toBe(exit);
  });
});

describe('a parse error that shows help', () => {
  it('takes oclif’s path: the error once, then the help', async () => {
    const { stderr, exitCode } = await runToEnd(NeedsArg);

    expect(stderr.split('Missing 1 required arg')).toHaveLength(2);
    expect(stderr.indexOf('Missing 1 required arg')).toBeLessThan(
      stderr.indexOf('USAGE'),
    );
    expect(stderr).not.toContain(TIP);
    expect(stderr).not.toContain(NEXT_STEPS);
    expect(exitCode).toBe(2);
  });
});
