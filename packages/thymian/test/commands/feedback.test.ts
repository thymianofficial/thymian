import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

import { captureOutput } from '@oclif/test';
import { prompts } from '@thymian/common-cli';
import { ajv } from '@thymian/core';
import open from 'open';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.OCLIF_TEST_ROOT = join(import.meta.url, '../../..');

vi.mock('open', () => ({ default: vi.fn(async () => undefined) }));

vi.mock('@thymian/common-cli', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@thymian/common-cli')>();

  return {
    ...actual,
    prompts: { confirm: vi.fn(), select: vi.fn() },
  };
});

import { Feedback } from '../../src/commands/feedback.js';
import type { FeedbackPayload } from '../../src/payloads/feedback.js';
import { aCachedError } from '../support/cached-error.js';
import { loadOclifConfig } from '../support/oclif-config.js';

const oclifConfig = await loadOclifConfig();
const cacheDirKey = oclifConfig.scopedEnvVarKey('CACHE_DIR');

const REFUSAL =
  'thymian feedback needs an interactive terminal, so you can review what it would send. Run it again from a terminal.';

const STACK = 'Error: boom\n    at /home/testuser/project/src/lint.ts:10:5';

const record = aCachedError({
  message: 'boom',
  stack: STACK,
  commandName: 'lint',
  timestamp: 1_700_000_000_000,
  argv: ['lint'],
  version: {
    architecture: 'arm64',
    cliVersion: '1.2.3',
    nodeVersion: 'v22.0.0',
    osVersion: 'Darwin',
  },
  pluginVersions: [{ name: '@thymian/plugin-openapi', version: '1.2.3' }],
});

const confirm = vi.mocked(prompts.confirm);
const select = vi.mocked(prompts.select);
const openMock = vi.mocked(open);

function exitPromptError(): Error {
  const error = new Error('User force closed the prompt with SIGINT');
  error.name = 'ExitPromptError';
  return error;
}

/** Answer the prompts in order: the confirm, then each select. */
function answer(confirmed: boolean | Error, ...selections: string[]): void {
  if (confirmed instanceof Error) {
    confirm.mockRejectedValueOnce(confirmed);
  } else {
    confirm.mockResolvedValueOnce(confirmed);
  }
  for (const selection of selections) {
    select.mockResolvedValueOnce(selection as never);
  }
}

const payloadSchema: unknown = JSON.parse(
  readFileSync(
    new URL('../../schemas/feedback.schema.json', import.meta.url),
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
function payload(stdout: string): FeedbackPayload {
  const parsed = document<FeedbackPayload>(stdout);

  expect(
    ajv.validate(payloadSchema as object, parsed),
    ajv.errorsText(ajv.errors),
  ).toBe(true);

  return parsed;
}

type ErrorDocument = {
  error: { name: string; message: string; suggestions?: string[] };
};

function exitCodeOf(error: Error | undefined): number | undefined {
  return (error as { oclif?: { exit?: number } } | undefined)?.oclif?.exit;
}

describe('feedback command', () => {
  let cacheDir: string;
  let recordFile: string;
  const tty = {
    stdin: Object.getOwnPropertyDescriptor(process.stdin, 'isTTY'),
    stdout: Object.getOwnPropertyDescriptor(process.stdout, 'isTTY'),
  };

  function setTTY(stdin: boolean, stdout: boolean): void {
    Object.defineProperty(process.stdin, 'isTTY', {
      value: stdin,
      configurable: true,
    });
    Object.defineProperty(process.stdout, 'isTTY', {
      value: stdout,
      configurable: true,
    });
  }

  function writeRecord(): string {
    const content = JSON.stringify(record);
    writeFileSync(recordFile, content);
    return content;
  }

  function run(argv: string[] = []) {
    return captureOutput(() => Feedback.run(argv, oclifConfig), {
      stripAnsi: true,
    });
  }

  beforeEach(() => {
    // Never the user's real cache: the command reads, keeps and deletes the
    // record in the config's cache directory. `Command.run` reloads the config
    // it is given, so the directory is set through the scoped env variable the
    // reload reads (oclif ignores XDG_CACHE_HOME on macOS).
    cacheDir = mkdtempSync(join(os.tmpdir(), 'thymian-feedback-'));
    recordFile = join(cacheDir, 'last_error.json');
    process.env[cacheDirKey] = cacheDir;
    vi.spyOn(os, 'homedir').mockReturnValue('/home/testuser');
    setTTY(true, true);
  });

  afterEach(() => {
    for (const [stream, descriptor] of [
      [process.stdin, tty.stdin],
      [process.stdout, tty.stdout],
    ] as const) {
      if (descriptor) {
        Object.defineProperty(stream, 'isTTY', descriptor);
      } else {
        delete (stream as { isTTY?: boolean }).isTTY;
      }
    }
    delete process.env[cacheDirKey];
    rmSync(cacheDir, { recursive: true, force: true });
    process.exitCode = undefined;
    vi.restoreAllMocks();
    confirm.mockReset();
    select.mockReset();
    openMock.mockReset();
  });

  describe('without an interactive terminal', () => {
    it.each([
      ['stdin', false, true],
      ['stdout', true, false],
    ])(
      'refuses when %s is not a TTY, showing nothing from the record',
      async (_, stdin, stdout) => {
        const content = writeRecord();
        setTTY(stdin, stdout);

        const { error, stdout: out, stderr } = await run();

        expect(exitCodeOf(error)).toBe(2);
        expect(stderr.trim()).toBe(REFUSAL);
        expect(out).toBe('');
        expect(out + stderr).not.toContain('boom');
        expect(openMock).not.toHaveBeenCalled();
        expect(readFileSync(recordFile, 'utf-8')).toBe(content);
      },
    );

    it('refuses the same way when there is no record', async () => {
      setTTY(false, false);

      const { error, stdout, stderr } = await run();

      expect(exitCodeOf(error)).toBe(2);
      expect(stderr.trim()).toBe(REFUSAL);
      expect(stdout).toBe('');
      expect(openMock).not.toHaveBeenCalled();
      expect(existsSync(recordFile)).toBe(false);
    });
  });

  describe('reviewing the draft', () => {
    it('shows the exact issue draft, opens it on send, then deletes the record', async () => {
      writeRecord();
      answer(true, 'github', 'send');

      const { error, stdout } = await run();

      expect(error).toBeUndefined();
      expect(openMock).toHaveBeenCalledTimes(1);
      const opened = new URL(openMock.mock.calls[0]![0]);
      const title = opened.searchParams.get('title')!;
      const body = opened.searchParams.get('body')!;
      expect(stdout).toContain(`Title: ${title}`);
      expect(stdout).toContain(body);
      expect(body).toContain('at ~/project/src/lint.ts:10:5');
      expect(existsSync(recordFile)).toBe(false);
    });

    it('shows the exact email draft, opens it on send, then deletes the record', async () => {
      writeRecord();
      answer(true, 'email', 'send');

      const { error, stdout } = await run();

      expect(error).toBeUndefined();
      expect(openMock).toHaveBeenCalledTimes(1);
      const mailto = openMock.mock.calls[0]![0];
      expect(mailto).toMatch(/^mailto:/);
      const params = new URLSearchParams(mailto.slice(mailto.indexOf('?') + 1));
      expect(stdout).toContain(`Subject: ${params.get('subject')}`);
      expect(stdout).toContain(params.get('body')!);
      expect(params.get('body')).toContain('at ~/project/src/lint.ts:10:5');
      expect(existsSync(recordFile)).toBe(false);
    });

    it('shows the draft again without the stack, and sends that draft', async () => {
      writeRecord();
      answer(true, 'github', 'without-stack', 'send');

      const { error, stdout } = await run();

      expect(error).toBeUndefined();
      const body = new URL(openMock.mock.calls[0]![0]).searchParams.get(
        'body',
      )!;
      expect(body).toContain('_Stack trace left out._');
      expect(body).not.toContain('lint.ts:10:5');
      // The reduced draft is shown after the full one, before it is sent.
      expect(stdout.lastIndexOf(body)).toBeGreaterThan(
        stdout.indexOf('lint.ts:10:5'),
      );
    });

    it('offers to leave the stack out only when there is a stack', async () => {
      writeFileSync(
        recordFile,
        JSON.stringify({ ...record, stack: undefined }),
      );
      answer(true, 'github', 'send');

      await run();

      const review = select.mock.calls[1]![0] as {
        choices: { value: string }[];
      };
      expect(review.choices.map((choice) => choice.value)).toEqual([
        'send',
        'cancel',
      ]);
    });

    it('opens nothing and keeps the record on cancel', async () => {
      const content = writeRecord();
      answer(true, 'email', 'cancel');

      const { error } = await run();

      expect(error).toBeUndefined();
      expect(process.exitCode ?? 0).toBe(0);
      expect(openMock).not.toHaveBeenCalled();
      expect(readFileSync(recordFile, 'utf-8')).toBe(content);
    });

    it('keeps the record when the user picks not to send it at all', async () => {
      const content = writeRecord();
      answer(true, 'none');

      const { error } = await run();

      expect(error).toBeUndefined();
      expect(openMock).not.toHaveBeenCalled();
      expect(readFileSync(recordFile, 'utf-8')).toBe(content);
    });
  });

  describe('Ctrl+C', () => {
    it('at the confirm exits 130, opens nothing and keeps the record', async () => {
      const content = writeRecord();
      answer(exitPromptError());

      const { error } = await run();

      expect(exitCodeOf(error)).toBe(130);
      expect(openMock).not.toHaveBeenCalled();
      expect(readFileSync(recordFile, 'utf-8')).toBe(content);
    });

    it('at the channel choice exits 130, opens nothing and keeps the record', async () => {
      const content = writeRecord();
      answer(true);
      select.mockRejectedValueOnce(exitPromptError());

      const { error } = await run();

      expect(exitCodeOf(error)).toBe(130);
      expect(openMock).not.toHaveBeenCalled();
      expect(readFileSync(recordFile, 'utf-8')).toBe(content);
    });

    it('at the review exits 130, opens nothing and keeps the record', async () => {
      const content = writeRecord();
      answer(true, 'github');
      select.mockRejectedValueOnce(exitPromptError());

      const { error } = await run();

      expect(exitCodeOf(error)).toBe(130);
      expect(openMock).not.toHaveBeenCalled();
      expect(readFileSync(recordFile, 'utf-8')).toBe(content);
    });
  });

  it('never writes a record of its own when opening fails', async () => {
    const content = writeRecord();
    answer(true, 'github', 'send');
    openMock.mockRejectedValueOnce(new Error('no browser'));

    const { error } = await run();

    expect(error?.message).toBe('no browser');
    expect(readFileSync(recordFile, 'utf-8')).toBe(content);
  });

  /** The exit code a run ends with: thrown, or set under --json. */
  function exitCode(error: Error | undefined): number {
    return exitCodeOf(error) ?? Number(process.exitCode ?? 0);
  }

  function expectNoPrompt(): void {
    expect(confirm).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  }

  describe('driven by flags', () => {
    it('reports the recorded error without a terminal or a prompt', async () => {
      writeRecord();
      setTTY(false, false);

      const { error, stdout, stderr } = await run([
        '--report-error',
        '--channel',
        'github',
        '--send',
      ]);

      expect(error).toBeUndefined();
      expectNoPrompt();
      expect(openMock).toHaveBeenCalledTimes(1);
      const opened = new URL(openMock.mock.calls[0]![0]);
      expect(stdout).toContain(`Title: ${opened.searchParams.get('title')}`);
      expect(opened.searchParams.get('body')).toContain(
        'at ~/project/src/lint.ts:10:5',
      );
      expect(stderr).toContain('Opened the issue draft in the browser.');
      expect(stderr).toContain('Deleted the record of the reported error.');
      expect(existsSync(recordFile)).toBe(false);
    });

    it('leaves the stack out from the start with --without-stack', async () => {
      writeRecord();

      const { error, stdout } = await run([
        '--report-error',
        '--channel',
        'email',
        '--without-stack',
        '--send',
      ]);

      expect(error).toBeUndefined();
      expectNoPrompt();
      const mailto = openMock.mock.calls[0]![0];
      const params = new URLSearchParams(mailto.slice(mailto.indexOf('?') + 1));
      expect(params.get('body')).toContain('[Stack trace left out]');
      expect(stdout).not.toContain('lint.ts:10:5');
    });

    it('shows the draft, opens nothing and keeps the record with --no-send', async () => {
      const content = writeRecord();

      const { error, stdout, stderr } = await run([
        '--report-error',
        '--channel',
        'github',
        '--no-send',
      ]);

      expect(error).toBeUndefined();
      expectNoPrompt();
      expect(stdout).toContain('This issue draft is what would be sent:');
      expect(openMock).not.toHaveBeenCalled();
      expect(stderr).not.toContain('Opened');
      expect(readFileSync(recordFile, 'utf-8')).toBe(content);
    });

    it('gives feedback with --no-report-error, keeping the record', async () => {
      const content = writeRecord();
      setTTY(false, false);

      const { error } = await run(['--no-report-error', '--channel', 'github']);

      expect(error).toBeUndefined();
      expectNoPrompt();
      expect(openMock).toHaveBeenCalledWith(
        'https://github.com/thymianofficial/thymian/issues/new',
      );
      expect(readFileSync(recordFile, 'utf-8')).toBe(content);
    });

    it('gives feedback with --channel alone when no error is recorded', async () => {
      setTTY(false, false);

      const { error } = await run(['--channel', 'email']);

      expect(error).toBeUndefined();
      expectNoPrompt();
      expect(openMock.mock.calls[0]![0]).toMatch(/^mailto:/);
    });

    it('shows the feedback draft it did not open with --no-send', async () => {
      const { error, stdout } = await run(['--channel', 'github', '--no-send']);

      expect(error).toBeUndefined();
      expect(openMock).not.toHaveBeenCalled();
      expect(stdout).toContain(
        'This issue draft was not opened: https://github.com/thymianofficial/thymian/issues/new',
      );
    });

    it('asks only for what no flag answers, at a terminal', async () => {
      writeRecord();
      answer(true);

      const { error } = await run(['--channel', 'github', '--send']);

      expect(error).toBeUndefined();
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(select).not.toHaveBeenCalled();
      expect(openMock).toHaveBeenCalledTimes(1);
    });

    it('still refuses without a terminal when a flag is missing', async () => {
      const content = writeRecord();
      setTTY(false, false);

      const { error, stderr } = await run(['--channel', 'github']);

      expect(exitCodeOf(error)).toBe(2);
      expect(stderr.trim()).toBe(REFUSAL);
      expectNoPrompt();
      expect(openMock).not.toHaveBeenCalled();
      expect(readFileSync(recordFile, 'utf-8')).toBe(content);
    });
  });

  describe('--json', () => {
    const report = ['--report-error', '--channel', 'github', '--json'];

    it('prints the error report it drafted and opened as the payload', async () => {
      writeRecord();
      setTTY(false, false);

      const { error, stdout, stderr } = await run([...report, '--send']);

      expect(exitCode(error)).toBe(0);
      expectNoPrompt();
      const result = payload(stdout);
      const opened = new URL(openMock.mock.calls[0]![0]);
      expect(result).toEqual({
        recordedError: { commandName: 'lint' },
        about: 'error',
        channel: 'github',
        draft: {
          kind: 'issue',
          heading: opened.searchParams.get('title'),
          body: opened.searchParams.get('body'),
          stackTrace: 'included',
          url: opened.href,
        },
        opened: true,
        recordDeleted: true,
      });
      expect(stderr).toContain('Opened the issue draft in the browser.');
      expect(stderr).toContain('Deleted the record of the reported error.');
      expect(existsSync(recordFile)).toBe(false);
    });

    it('lists the draft as not opened with --no-send, keeping the record', async () => {
      const content = writeRecord();

      const { error, stdout } = await run([
        ...report,
        '--without-stack',
        '--no-send',
      ]);

      expect(exitCode(error)).toBe(0);
      const result = payload(stdout);
      expect(result.draft?.stackTrace).toBe('left-out');
      expect(result.draft?.body).toContain('_Stack trace left out._');
      expect(result.opened).toBe(false);
      expect(result.recordDeleted).toBe(false);
      expect(openMock).not.toHaveBeenCalled();
      expect(readFileSync(recordFile, 'utf-8')).toBe(content);
    });

    it('prints the same payload with --no-guidance', async () => {
      writeRecord();

      const guided = await run([...report, '--no-send']);
      const unguided = await run([...report, '--no-send', '--no-guidance']);

      expect(unguided.stdout).toBe(guided.stdout);
    });

    it('prints the feedback draft it opened when no error is recorded', async () => {
      const { error, stdout } = await run(['--channel', 'email', '--json']);

      expect(exitCode(error)).toBe(0);
      expect(payload(stdout)).toEqual({
        about: 'feedback',
        channel: 'email',
        draft: { kind: 'email', url: openMock.mock.calls[0]![0] },
        opened: true,
        recordDeleted: false,
      });
    });

    it('names the recorded error but drafts nothing on --channel none', async () => {
      writeRecord();

      const { error, stdout } = await run([
        '--no-report-error',
        '--channel',
        'none',
        '--json',
      ]);

      expect(exitCode(error)).toBe(0);
      expect(payload(stdout)).toEqual({
        recordedError: { commandName: 'lint' },
        about: 'feedback',
        channel: 'none',
        opened: false,
        recordDeleted: false,
      });
      expect(openMock).not.toHaveBeenCalled();
    });

    it('ends in one Error Document naming every missing flag, even at a terminal', async () => {
      const content = writeRecord();

      const { error, stdout } = await run(['--json']);

      expect(exitCode(error)).toBe(2);
      expectNoPrompt();
      const { error: doc } = document<ErrorDocument>(stdout);
      expect(doc.name).toBe('MissingInputError');
      expect(doc.message).toContain('--report-error or --no-report-error');
      expect(doc.message).toContain('--channel');
      expect(doc.message).toContain('--send or --no-send');
      expect(doc.suggestions?.join('\n')).toContain(
        '--channel github|email|none',
      );
      expect(openMock).not.toHaveBeenCalled();
      expect(readFileSync(recordFile, 'utf-8')).toBe(content);
    });

    it('names only --channel when no error is recorded', async () => {
      const { error, stdout } = await run(['--json']);

      expect(exitCode(error)).toBe(2);
      expectNoPrompt();
      const { error: doc } = document<ErrorDocument>(stdout);
      expect(doc.name).toBe('MissingInputError');
      expect(doc.message).toContain('--channel');
      expect(doc.message).not.toContain('--report-error');
      expect(doc.message).not.toContain('--send');
    });

    it('ends in an Error Document on --report-error when no error is recorded', async () => {
      const { error, stdout } = await run([...report, '--send']);

      expect(exitCode(error)).toBe(2);
      expect(document<ErrorDocument>(stdout).error.name).toBe(
        'NoRecordedErrorError',
      );
      expect(openMock).not.toHaveBeenCalled();
    });
  });
});
