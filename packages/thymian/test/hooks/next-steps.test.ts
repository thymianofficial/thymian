import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Config } from '@oclif/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import hook from '../../src/hooks/next-steps.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'thymian-next-steps-hook-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function config(commandIDs: string[], specFound = false): Config {
  return {
    commandIDs,
    cacheDir: dir,
    findCommand: () => undefined,
    runHook: vi.fn(async () => ({
      successes: [
        {
          result: {
            pluginName: 'p',
            specifications: specFound
              ? [{ type: 'openapi', location: './api.yaml' }]
              : [],
          },
        },
      ],
      failures: [],
    })),
  } as unknown as Config;
}

describe('the thymian.next-steps listener', () => {
  it('answers with the Next Steps of the command that ended', async () => {
    const answer = await hook({
      commandId: 'lint',
      outcome: 'findings',
      flags: { cwd: dir },
      config: config(['lint', 'explain:rule']),
    });

    expect(answer.map(({ to }) => to)).toEqual([
      'explain:rule',
      'fix-specification-or-api',
    ]);
  });

  it('drops the commands that are not loaded', async () => {
    const answer = await hook({
      commandId: 'lint',
      outcome: 'findings',
      flags: { cwd: dir },
      config: config(['lint']),
    });

    expect(answer.map(({ to }) => to)).toEqual(['fix-specification-or-api']);
  });

  it('asks the spec search for a specification', async () => {
    const answer = await hook({
      commandId: 'generate:config',
      outcome: 'succeeded',
      flags: { cwd: dir },
      config: config(['generate:config', 'validate', 'lint'], true),
    });

    expect(answer.map(({ to }) => to)).toEqual(['validate', 'lint']);
  });
});
