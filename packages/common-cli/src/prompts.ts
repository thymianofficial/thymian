import * as inquirer from '@inquirer/prompts';

import { PromiseQueue } from './promise-queue.js';
import { promptRefusal } from './prompt-refusal.js';

export const promptQueue = new PromiseQueue();

export function runPrompts<T>(fn: () => Promise<T>): Promise<T> {
  return promptQueue.add(fn);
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
