import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { captureOutput } from '@oclif/test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

process.env.OCLIF_TEST_ROOT = join(import.meta.url, '../../..');

import Test from '../../src/commands/test.js';
import { loadOclifConfig } from '../support/oclif-config.js';

const oclifConfig = await loadOclifConfig();

const fixture = fileURLToPath(
  new URL('../../../../e2e-tests/fixtures/dynamic-test', import.meta.url),
);

/** A port nothing is listening on, gotten by binding then immediately closing. */
async function getClosedPort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();

    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;

      server.close((err) => (err ? reject(err) : resolve(port)));
    });

    server.on('error', reject);
  });
}

describe('thymian test against an API that is not running', () => {
  let cwd: string;

  beforeEach(() => {
    // Inside the package, so the fixture's plugins resolve from its node_modules.
    cwd = mkdtempSync(
      join(fileURLToPath(new URL('.', import.meta.url)), 'tmp-unreachable-'),
    );
    cpSync(fixture, cwd, { recursive: true });
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it('ends with one error naming the URL and --target-url, and no report', async () => {
    const url = `http://127.0.0.1:${await getClosedPort()}`;

    const { error, stdout, stderr } = await captureOutput(async () => {
      await Test.run(
        ['--cwd', cwd, '--target-url', url, '--suppress-feedback'],
        oclifConfig,
      );
    });

    expect(error).toMatchObject({
      name: 'ServerUnavailableError',
      message: `API at ${url} is not reachable.`,
      oclif: { exit: 2 },
    });
    expect(stderr.match(/is not reachable/g)).toHaveLength(1);
    expect(stderr).toContain('--target-url');
    expect(stderr).toContain(
      'https://thymian.dev/references/errors/server-unavailable-error/',
    );
    expect(stderr).not.toContain('TestLinterError');
    expect(stderr).not.toContain('is unavailable');
    expect(stdout).not.toContain('Summary:');
  }, 60_000);

  it('ends with the same one error when the API goes down partway through the run', async () => {
    // Answers the first request, then goes down: later requests are refused.
    // A refused request fails its rule, which ends the run without a report
    // either way, so the error is the one that says how to fix it.
    const server = createHttpServer((_, res) => {
      res.writeHead(200).end();
      server.close();
      server.closeAllConnections();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

    try {
      const { error, stderr } = await captureOutput(async () => {
        await Test.run(
          ['--cwd', cwd, '--target-url', url, '--suppress-feedback'],
          oclifConfig,
        );
      });

      expect(error).toMatchObject({
        name: 'ServerUnavailableError',
        message: `API at ${url} is not reachable.`,
        oclif: { exit: 2 },
      });
      expect(stderr).not.toContain('TestLinterError');
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }, 60_000);
});
