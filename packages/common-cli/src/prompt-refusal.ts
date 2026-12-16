import { ThymianBaseError } from '@thymian/core';

/**
 * Whether prompts are refused on this run: under `--json` a command never
 * prompts (ADR-0035). Its own module, apart from `prompts.ts`, so that the base
 * classes set it without loading the prompts, which tests replace.
 */
let refusingCommand: { id: string | undefined } | undefined;

/**
 * Refuse every prompt for the rest of this run, or allow them again. Both
 * Thymian base classes call this once per run, with `refuse` set under
 * `--json`.
 */
export function refusePrompts(refuse: boolean, commandId?: string): void {
  refusingCommand = refuse ? { id: commandId } : undefined;
}

/**
 * The error a prompt asking `message` fails with on this run, or `undefined`
 * when prompts are allowed.
 */
export function promptRefusal(message: unknown): ThymianBaseError | undefined {
  return refusingCommand
    ? promptRefusedError(refusingCommand.id, message)
    : undefined;
}

function promptRefusedError(
  commandId: string | undefined,
  message: unknown,
): ThymianBaseError {
  const question =
    typeof message === 'string' && message.length > 0 ? ` "${message}"` : '';
  const help = commandId ? `thymian ${commandId} --help` : 'thymian --help';

  return new ThymianBaseError(
    `Cannot ask${question} under --json: a command that prints a JSON document never prompts.`,
    {
      name: 'PromptRefusedError',
      suggestions: [
        `Pass the input as a flag instead; "${help}" lists the flags.`,
        'Or run the command without --json to answer the prompt.',
      ],
    },
  );
}
