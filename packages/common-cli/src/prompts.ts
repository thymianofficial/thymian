import * as inquirer from '@inquirer/prompts';
import { ThymianBaseError } from '@thymian/core';

import { PromiseQueue } from './promise-queue.js';
import { promptRefusal, promptRefusalReason } from './prompt-refusal.js';

export const promptQueue = new PromiseQueue();

export type RunPromptsOptions = {
  /** When false, the prompts are not run and an error is thrown instead. */
  interactive: boolean;
  /** The package name of the plugin asking, named in that error. */
  plugin: string;
};

/**
 * Run `fn`'s prompts, one caller after the other. Given `interactive: false`,
 * as `thymian init` passes it without a TTY or under `--json`, it throws an
 * error naming the plugin instead, so a plugin that prompts fails loudly
 * rather than hanging.
 */
export function runPrompts<T>(
  fn: () => Promise<T>,
  options?: RunPromptsOptions,
): Promise<T> {
  if (options?.interactive === false) {
    return Promise.reject(nonInteractiveError(options.plugin));
  }

  return promptQueue.add(fn);
}

function nonInteractiveError(plugin: string): ThymianBaseError {
  const json = promptRefusalReason() === 'json';
  const why = json ? 'it runs under --json' : 'stdin is not a TTY';

  return new ThymianBaseError(
    `${plugin} tried to ask a question, but this run is non-interactive: ${why}.`,
    {
      name: 'NonInteractivePromptError',
      suggestions: [
        json
          ? 'Run the command without --json to answer the question.'
          : 'Run the command in a terminal to answer the question.',
        `Or report it to the maintainers of ${plugin}: a plugin must not prompt when it is told the run is not interactive.`,
      ],
    },
  );
}

export * from '@inquirer/prompts';

/**
 * A prompt that, under `--json`, fails with a `ThymianBaseError` instead of
 * waiting for input, so the run ends in an Error Document.
 */
function refusable<Prompt extends (...args: never[]) => unknown>(
  prompt: Prompt,
): Prompt {
  const guarded = (...args: Parameters<Prompt>) => {
    const config = args[0] as { message?: unknown } | undefined;
    const refusal = promptRefusal(config?.message);
    if (refusal) {
      throw refusal;
    }

    return prompt(...args);
  };

  return guarded as unknown as Prompt;
}

export const checkbox = refusable(inquirer.checkbox);
export const confirm = refusable(inquirer.confirm);
export const editor = refusable(inquirer.editor);
export const expand = refusable(inquirer.expand);
export const input = refusable(inquirer.input);
export const number = refusable(inquirer.number);
export const password = refusable(inquirer.password);
export const rawlist = refusable(inquirer.rawlist);
export const search = refusable(inquirer.search);
export const select = refusable(inquirer.select);
