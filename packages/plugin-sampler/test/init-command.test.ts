import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { captureOutput } from '@oclif/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Init from '../src/cli/commands/sampler/init.js';

process.env.OCLIF_TEST_ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * `sampler init`'s output, with the `sampler.init` action's reply canned: the
 * action itself is exercised against the real plugin in
 * `test/sampler-init.test.ts`.
 */
const initResult = {
  root: '',
  generated: ['hooks-api.d.ts', 'request-types.d.ts'],
  tsconfig: 'written' as const,
  rootExclude: '.thymian/sampler',
};

vi.mock('@thymian/core', async () => {
  const actual =
    await vi.importActual<typeof import('@thymian/core')>('@thymian/core');

  class MockThymian {
    static DEFAULT_TIMEOUT = 30_000;
    static DEFAULT_IDLE_TIMEOUT = 5_000;

    public loadFormat = vi.fn(async () => undefined);
    public run = vi.fn(async (fn: (emitter: unknown) => Promise<unknown>) =>
      fn({
        emitAction: vi.fn(async (name: string) => {
          if (name === 'sampler.init') {
            return initResult;
          }
          throw new Error(`Unexpected action "${name}" in this test.`);
        }),
      }),
    );
  }

  return { ...actual, Thymian: MockThymian };
});

describe('sampler init', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'thymian-sampler-init-'));
    initResult.root = join(tempDir, '.thymian', 'sampler');
    writeFileSync(
      join(tempDir, 'thymian.config.yaml'),
      [
        'specifications:',
        '  - type: openapi',
        '    location: api.yaml',
        'plugins: {}',
      ].join('\n'),
      'utf-8',
    );
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    process.exitCode = undefined;
  });

  it('carries the root exclude entry as data under --json, and its note on stderr', async () => {
    const { stdout, stderr, error } = await captureOutput(() =>
      Init.run(['--json', '--cwd', tempDir, '--no-autoload']),
    );

    expect(error).toBeUndefined();
    expect(JSON.parse(stdout)).toEqual(initResult);
    expect(stdout).not.toContain('"exclude"');
    expect(stderr).toContain(
      'Add ".thymian/sampler" to the "exclude" list of your project\'s own tsconfig.json.',
    );
  });

  it('lists what it created on stdout, and the note on stderr', async () => {
    const { stdout, stderr, error } = await captureOutput(() =>
      Init.run(['--cwd', tempDir, '--no-autoload']),
    );

    expect(error).toBeUndefined();
    expect(stdout).toContain(
      join('.thymian', 'sampler', 'generated', 'request-types.d.ts'),
    );
    expect(stdout).not.toContain('"exclude"');
    expect(stderr).toContain('One thing left, which only you can do:');
    expect(stderr).toContain('".thymian/sampler"');
  });
});
