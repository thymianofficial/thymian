import { ThymianBaseError } from '@thymian/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { refusePrompts } from '../src/prompt-refusal.js';
import { runPrompts } from '../src/prompts.js';

describe('runPrompts', () => {
  afterEach(() => {
    refusePrompts(false);
  });

  it('runs the prompts when interactive', async () => {
    const ask = vi.fn(async () => 'answer');

    await expect(
      runPrompts(ask, {
        interactive: true,
        plugin: '@thymian/plugin-example',
      }),
    ).resolves.toBe('answer');
    expect(ask).toHaveBeenCalledOnce();
  });

  it('runs the prompts when no interactive flag is given', async () => {
    await expect(runPrompts(async () => 42)).resolves.toBe(42);
  });

  it('throws an error naming the plugin instead of prompting when not interactive', async () => {
    const ask = vi.fn(async () => 'answer');

    const run = runPrompts(ask, {
      interactive: false,
      plugin: '@thymian/plugin-example',
    });

    await expect(run).rejects.toBeInstanceOf(ThymianBaseError);
    await expect(run).rejects.toThrow(
      /@thymian\/plugin-example .*non-interactive/,
    );
    expect(ask).not.toHaveBeenCalled();
  });

  it('says the run is non-interactive because of --json, under --json', async () => {
    refusePrompts(true, 'init', 'json');

    const run = runPrompts(async () => 'answer', {
      interactive: false,
      plugin: '@thymian/plugin-example',
    });

    await expect(run).rejects.toThrow(/non-interactive: it runs under --json/);
    await expect(run).rejects.not.toThrow(/TTY/);
  });
});
