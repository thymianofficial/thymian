import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Command } from '@oclif/core';
import { captureOutput } from '@oclif/test';
import { ajv } from '@thymian/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.OCLIF_TEST_ROOT = join(import.meta.url, '../../..');

// The prompts of `request`, answered by the test where it drives the
// interactive flow, and asserted untouched where it passes flags.
vi.mock('@thymian/common-cli/prompts', () => ({
  search: vi.fn(),
  confirm: vi.fn(),
  editor: vi.fn(),
}));

import { confirm, editor, search } from '@thymian/common-cli/prompts';

import RunRequest from '../../src/commands/request.js';
import type { RequestPayload } from '../../src/payloads/request.js';
import { runNextStepsFromSource } from '../support/next-steps.js';
import { loadThymianOclifConfig } from '../support/oclif-config.js';

/**
 * `thymian request` driven by flags alone, and its `--json` payload
 * (ADR-0035): every input it prompts for has a flag, and under `--json` a
 * missing one ends the run in an Error Document instead of a prompt.
 */

const oclifConfig = await loadThymianOclifConfig();

const fixture = fileURLToPath(
  new URL('../../../../e2e-tests/fixtures/dynamic-test', import.meta.url),
);

const SELECTOR = 'GET /api/hello -> 200 (application/json)';

let cwd: string;
let server: Server;
let origin: string;
let received: { method?: string; url?: string; headers: object }[];

beforeEach(async () => {
  received = [];
  server = createServer((req, res) => {
    // No Date header, so two runs print the same response.
    res.sendDate = false;
    received.push({ method: req.method, url: req.url, headers: req.headers });
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ content: 'hello' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

  // Inside the package, so the fixture's plugins resolve from its node_modules.
  cwd = mkdtempSync(
    join(fileURLToPath(new URL('.', import.meta.url)), 'tmp-request-'),
  );
  cpSync(fixture, cwd, { recursive: true });
  const spec = join(cwd, 'test.openapi.yaml');
  writeFileSync(
    spec,
    readFileSync(spec, 'utf-8').replace('http://localhost:3000', origin),
  );
  runNextStepsFromSource();
});

afterEach(async () => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  rmSync(cwd, { recursive: true, force: true });
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

type Run = { stdout: string; stderr: string; exitCode: number };

/** Run the command in-process as the CLI does, with the exit code it ends with. */
async function run(command: typeof Command, argv: string[]): Promise<Run> {
  const previousExitCode = process.exitCode;
  process.exitCode = undefined;

  try {
    const { stdout, stderr, error } = await captureOutput(() =>
      command.run([...argv, '--cwd', cwd, '--suppress-feedback'], oclifConfig),
    );

    return {
      stdout,
      stderr,
      exitCode:
        (error as { oclif?: { exit?: number } } | undefined)?.oclif?.exit ??
        Number(process.exitCode ?? 0),
    };
  } finally {
    process.exitCode = previousExitCode;
  }
}

/** stdout as exactly one JSON document, printed the one way it is printed. */
function document<T>(stdout: string): T {
  const parsed: unknown = JSON.parse(stdout);

  expect(stdout).toBe(`${JSON.stringify(parsed, null, 2)}\n`);

  return parsed as T;
}

/** stdout as the payload, valid against the JSON Schema the package ships. */
function payload(stdout: string): RequestPayload {
  const parsed = document<RequestPayload>(stdout);
  const schema: unknown = JSON.parse(
    readFileSync(
      new URL('../../schemas/request.schema.json', import.meta.url),
      'utf-8',
    ),
  );

  expect(Array.isArray(parsed)).toBe(false);
  expect(
    ajv.validate(schema as object, parsed),
    ajv.errorsText(ajv.errors),
  ).toBe(true);

  return parsed;
}

type ErrorDocument = {
  error: { name: string; message: string; suggestions?: string[] };
};

/** A request template for the fixture's transaction, as `--sample` reads it. */
function writeSample(name: string): void {
  const sample = {
    origin,
    path: '/api/hello',
    pathParameters: {},
    method: 'get',
    query: { name },
    authorize: false,
    headers: { 'x-sample': 'file' },
    cookies: {},
  };
  writeFileSync(join(cwd, 'sample.json'), JSON.stringify(sample));
}

function expectNoPrompt(): void {
  expect(search).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  expect(editor).not.toHaveBeenCalled();
}

describe('thymian request, driven by flags', () => {
  it('sends the request for --transaction without a prompt', async () => {
    const { stdout, stderr, exitCode } = await run(RunRequest, [
      '--transaction',
      SELECTOR,
      '--no-edit',
    ]);

    expect(exitCode).toBe(0);
    expectNoPrompt();
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ method: 'GET' });
    expect(received[0]?.url).toMatch(/^\/api\/hello\?name=/);
    expect(stdout).toContain('GET /api/hello?name=');
    expect(stdout).toContain('200 OK');
    expect(stderr).toContain(`Sent GET ${origin}/api/hello?name=`);
  }, 60_000);

  it('sends the sample of a --sample file instead of the generated one', async () => {
    writeSample('from-file');

    const { exitCode } = await run(RunRequest, [
      '--transaction',
      SELECTOR,
      '--no-edit',
      '--sample',
      'sample.json',
    ]);

    expect(exitCode).toBe(0);
    expectNoPrompt();
    expect(received).toHaveLength(1);
    expect(received[0]?.url).toBe('/api/hello?name=from-file');
    expect(received[0]?.headers).toMatchObject({ 'x-sample': 'file' });
  }, 60_000);

  it('ends with an error naming the transactions when --transaction matches none', async () => {
    const { stderr, exitCode } = await run(RunRequest, [
      '--transaction',
      'GET /api/nowhere -> 200',
      '--no-edit',
    ]);

    expect(exitCode).toBe(2);
    expect(received).toHaveLength(0);
    expect(stderr).toContain('TransactionNotFoundError');
    expect(stderr).toContain(`--transaction "${SELECTOR}"`);
  }, 60_000);
});

describe('thymian request without flags', () => {
  it('asks for the transaction and whether to edit the sample, as before', async () => {
    vi.mocked(search).mockResolvedValue(SELECTOR);
    vi.mocked(confirm).mockResolvedValue(false);

    const { stdout, exitCode } = await run(RunRequest, []);

    expect(exitCode).toBe(0);
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'For which transaction do you want to run a request?',
      }),
    );
    expect(confirm).toHaveBeenCalledWith({
      message: 'Do you want to modify the sample?',
      default: false,
    });
    expect(editor).not.toHaveBeenCalled();
    expect(received).toHaveLength(1);
    expect(stdout).toContain('200 OK');
  }, 60_000);

  it('sends the sample as edited in the editor', async () => {
    vi.mocked(search).mockResolvedValue(SELECTOR);
    vi.mocked(confirm).mockResolvedValue(true);
    vi.mocked(editor).mockImplementation(async ({ default: template }) => {
      const parsed = JSON.parse(template ?? '{}');
      return JSON.stringify({ ...parsed, query: { name: 'edited' } });
    });

    const { exitCode } = await run(RunRequest, []);

    expect(exitCode).toBe(0);
    expect(received[0]?.url).toBe('/api/hello?name=edited');
  }, 60_000);
});

describe('thymian request --json', () => {
  const allInputs = ['--transaction', SELECTOR, '--no-edit', '--json'];

  it('prints what it sent and got as the payload, and notes the request on stderr', async () => {
    const { stdout, stderr, exitCode } = await run(RunRequest, allInputs);

    expect(exitCode).toBe(0);
    expectNoPrompt();
    expect(received).toHaveLength(1);

    const result = payload(stdout);
    expect(result.transaction).toBe(SELECTOR);
    expect(result.sample).toEqual({ source: 'generated' });
    expect(result.cases).toHaveLength(1);
    const [sent] = result.cases[0]?.sent ?? [];
    expect(sent?.request.method.toUpperCase()).toBe('GET');
    expect(sent?.request.url).toMatch(
      new RegExp(`^${origin}/api/hello\\?name=`),
    );
    expect(sent?.response?.statusCode).toBe(200);
    expect(JSON.parse(sent?.response?.body ?? '')).toEqual({
      content: 'hello',
    });

    expect(stderr).toContain(`Sent GET ${sent?.request.url} → 200`);
  }, 60_000);

  it('prints the same payload with --no-guidance', async () => {
    const guided = await run(RunRequest, allInputs);
    const unguided = await run(RunRequest, [...allInputs, '--no-guidance']);

    expect(unguided.stdout).toBe(guided.stdout);
  }, 60_000);

  it('names the --sample file it sent in the payload', async () => {
    writeSample('from-file');

    const { stdout, exitCode } = await run(RunRequest, [
      '--transaction',
      SELECTOR,
      '--sample',
      'sample.json',
      '--json',
    ]);

    expect(exitCode).toBe(0);
    expect(payload(stdout).sample).toEqual({
      source: 'file',
      file: join(cwd, 'sample.json'),
    });
    expect(received[0]?.url).toBe('/api/hello?name=from-file');
  }, 60_000);

  it('lists the failed assertions under --validate', async () => {
    server.removeAllListeners('request');
    server.on('request', (_req, res) => {
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ unexpected: true }));
    });

    const { stdout, exitCode } = await run(RunRequest, [
      ...allInputs,
      '--validate',
    ]);

    expect(exitCode).toBe(0);
    const [testCase] = payload(stdout).cases;
    expect(testCase?.assertionFailures?.length).toBeGreaterThan(0);
  }, 60_000);

  it('ends in one Error Document naming every missing flag, with the transactions to pick from', async () => {
    const { stdout, exitCode } = await run(RunRequest, ['--json']);

    expect(exitCode).toBe(2);
    expectNoPrompt();
    expect(received).toHaveLength(0);

    const { error } = document<ErrorDocument>(stdout);
    expect(error.name).toBe('MissingInputError');
    expect(error.message).toContain('--transaction');
    expect(error.message).toContain('--no-edit or --sample');
    expect(error.suggestions).toContain(`--transaction "${SELECTOR}"`);
    expect(error.suggestions?.join('\n')).toContain('--sample <file>');
  }, 60_000);

  it('ends in an Error Document when only whether to edit the sample is missing', async () => {
    const { stdout, exitCode } = await run(RunRequest, [
      '--transaction',
      SELECTOR,
      '--json',
    ]);

    expect(exitCode).toBe(2);
    expectNoPrompt();
    expect(received).toHaveLength(0);

    const { error } = document<ErrorDocument>(stdout);
    expect(error.name).toBe('MissingInputError');
    expect(error.message).not.toContain('--transaction');
    expect(error.suggestions?.join('\n')).toContain('--no-edit');
    expect(error.suggestions?.join('\n')).not.toContain(SELECTOR);
  }, 60_000);

  it('ends in an Error Document naming --sample when --edit asks for the editor', async () => {
    const { stdout, exitCode } = await run(RunRequest, [
      '--transaction',
      SELECTOR,
      '--edit',
      '--json',
    ]);

    expect(exitCode).toBe(2);
    expectNoPrompt();
    expect(received).toHaveLength(0);

    const { error } = document<ErrorDocument>(stdout);
    expect(error.message).toContain('--edit');
    expect(error.suggestions?.join('\n')).toContain('--sample');
  }, 60_000);

  it('ends in an Error Document when --transaction matches none', async () => {
    const { stdout, exitCode } = await run(RunRequest, [
      '--transaction',
      'GET /api/nowhere -> 200',
      '--no-edit',
      '--json',
    ]);

    expect(exitCode).toBe(2);
    const { error } = document<ErrorDocument>(stdout);
    expect(error.name).toBe('TransactionNotFoundError');
    expect(error.suggestions).toContain(`--transaction "${SELECTOR}"`);
  }, 60_000);

  it('ends in an Error Document when the --sample file is not JSON', async () => {
    writeFileSync(join(cwd, 'sample.json'), '{ not json');

    const { stdout, exitCode } = await run(RunRequest, [
      '--transaction',
      SELECTOR,
      '--sample',
      'sample.json',
      '--json',
    ]);

    expect(exitCode).toBe(2);
    expect(received).toHaveLength(0);
    expect(document<ErrorDocument>(stdout).error.name).toBe(
      'InvalidSampleError',
    );
  }, 60_000);
});
