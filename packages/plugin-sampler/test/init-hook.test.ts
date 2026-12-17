import { join } from 'node:path';

import type {
  ThymianInitAfterWriteOptions,
  ThymianInitAfterWriteResult,
} from '@thymian/common-cli';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** The answer the stubbed confirm gives, and the messages it was asked. */
const stub = vi.hoisted(() => ({
  answer: true as boolean,
  asked: [] as Array<{ message: string; default?: boolean }>,
}));

vi.mock('@thymian/common-cli/prompts', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@thymian/common-cli/prompts')>();

  return {
    ...actual,
    confirm: async (config: { message: string; default?: boolean }) => {
      stub.asked.push(config);
      return stub.answer;
    },
  };
});

import hook from '../src/cli/init-hook.js';

/** The running CLI's oclif config, as the hook is given it. */
type Config = Parameters<typeof hook>[0]['config'];

const CWD = join('/', 'projects', 'petstore');

const SUGGESTION = {
  kind: 'command',
  command: 'thymian sampler init',
  why: 'shape the requests thymian test sends',
};

/**
 * The CLI's config, with `sampler init` canned: the command itself is
 * exercised in `test/init-command.test.ts`, and `thymian init` runs it for
 * real in its own integration test.
 */
function cliConfig(tsconfig: 'written' | 'kept' = 'written') {
  const runCommand = vi.fn(async () => ({
    root: join(CWD, '.thymian', 'sampler'),
    generated: ['hooks-api.d.ts', 'request-types.d.ts'],
    tsconfig,
    rootExclude: '.thymian/sampler',
  }));

  return { config: { runCommand } as unknown as Config, runCommand };
}

async function afterWrite(
  config: Config,
  options: Partial<ThymianInitAfterWriteOptions> = {},
): Promise<ThymianInitAfterWriteResult> {
  const phases = await hook({ config });
  return phases.afterWrite!({
    cwd: CWD,
    interactive: true,
    configPaths: ['thymian.config.yaml'],
    ...options,
  });
}

describe('init-hook', () => {
  afterEach(() => {
    stub.answer = true;
    stub.asked = [];
  });

  describe('afterWrite with a TTY', () => {
    it('offers thymian sampler init, with yes as the default', async () => {
      await afterWrite(cliConfig().config);

      expect(stub.asked).toEqual([
        {
          message:
            'Run thymian sampler init now, to shape the requests thymian test sends?',
          default: true,
        },
      ]);
    });

    it('runs it against the written config when accepted, and reports the files it wrote', async () => {
      const { config, runCommand } = cliConfig();

      const result = await afterWrite(config, {
        configPaths: ['configs/api.config.yaml'],
      });

      expect(runCommand).toHaveBeenCalledWith(
        'sampler:init',
        expect.arrayContaining([
          '--cwd',
          CWD,
          '--config',
          join(CWD, 'configs', 'api.config.yaml'),
        ]),
      );
      expect(result).toEqual({
        suggestions: [],
        filesWritten: [
          join('.thymian', 'sampler', 'generated', 'hooks-api.d.ts'),
          join('.thymian', 'sampler', 'generated', 'request-types.d.ts'),
          join('.thymian', 'sampler', 'tsconfig.json'),
        ],
      });
    });

    it('leaves a tsconfig the sampler kept out of the files written', async () => {
      const result = await afterWrite(cliConfig('kept').config);

      expect(result.filesWritten).not.toContain(
        join('.thymian', 'sampler', 'tsconfig.json'),
      );
    });

    it('runs nothing when declined, and suggests the command instead', async () => {
      stub.answer = false;
      const { config, runCommand } = cliConfig();

      const result = await afterWrite(config);

      expect(runCommand).not.toHaveBeenCalled();
      expect(result).toEqual({ suggestions: [SUGGESTION], filesWritten: [] });
    });
  });

  describe('afterWrite without a TTY', () => {
    it('asks nothing, runs nothing, and suggests thymian sampler init', async () => {
      const { config, runCommand } = cliConfig();

      const result = await afterWrite(config, { interactive: false });

      expect(stub.asked).toEqual([]);
      expect(runCommand).not.toHaveBeenCalled();
      expect(result).toEqual({ suggestions: [SUGGESTION], filesWritten: [] });
    });

    it('names a config Thymian does not find on its own with --config', async () => {
      const result = await afterWrite(cliConfig().config, {
        interactive: false,
        configPaths: ['my.config.yaml'],
      });

      expect(result.suggestions).toEqual([
        {
          ...SUGGESTION,
          command: 'thymian sampler init --config my.config.yaml',
        },
      ]);
    });
  });

  it('has no discover or configure phase', async () => {
    const phases = await hook({ config: cliConfig().config });

    expect(phases.discover).toBeUndefined();
    expect(phases.configure).toBeUndefined();
  });
});
