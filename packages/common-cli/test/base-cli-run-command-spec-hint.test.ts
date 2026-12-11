import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Config } from '@oclif/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseCliRunCommand } from '../src/base-cli-run-command.js';

/**
 * Regression for the "Rerun with --spec" hint printing a topic command in its
 * internal colon form (`thymian sampler:check …`), which the user cannot run.
 *
 * The fixture CLI (test/fixtures/repro) is configured with a space topic
 * separator, as the real `thymian` CLI is. A topic command is run through the
 * base run command's initialisation with spec discovery stubbed, so the hint
 * prints.
 */
const fixtureRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'repro',
);

class SamplerCheck extends BaseCliRunCommand<typeof SamplerCheck> {
  static override id = 'sampler:check';

  override async run(): Promise<void> {
    // Never reached: init exits after printing the hint.
  }
}

describe('BaseCliRunCommand spec hint', () => {
  let cwd: string;

  beforeEach(async () => {
    // A directory without thymian.config.yaml, so no specification is configured.
    cwd = await mkdtemp(join(tmpdir(), 'thymian-spec-hint-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(cwd, { recursive: true, force: true });
  });

  it('prints a topic command with the configured topic separator', async () => {
    const config = await Config.load(fixtureRoot);
    // Stub spec discovery; every other hook (e.g. oclif's preparse) runs for real.
    const specSearchResult = {
      successes: [
        {
          plugin: config.getPluginsList()[0]!,
          result: {
            pluginName: 'test',
            specifications: [{ type: 'openapi', location: 'openapi.yaml' }],
          },
        },
      ],
      failures: [],
    };
    const realRunHook = config.runHook.bind(config) as (
      event: string,
      ...rest: unknown[]
    ) => Promise<unknown>;
    vi.spyOn(config, 'runHook').mockImplementation(((
      event: string,
      ...rest: unknown[]
    ) =>
      event === 'thymian.spec-search'
        ? Promise.resolve(specSearchResult)
        : realRunHook(event, ...rest)) as Config['runHook']);

    const stderr: string[] = [];
    // oclif's ux.stderr writes through console.error.
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      stderr.push(args.map((a) => String(a)).join(' ') + '\n');
    });

    const command = new SamplerCheck(['--cwd', cwd, '--no-guidance'], config);

    await expect(command.init()).rejects.toMatchObject({
      oclif: { exit: 2 },
    });

    const output = stderr.join('');
    expect(output).toContain(
      '$ thymian sampler check --spec openapi:openapi.yaml',
    );
    expect(output).not.toContain('sampler:check');
  });
});
