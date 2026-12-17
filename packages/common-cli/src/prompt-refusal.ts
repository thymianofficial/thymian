import { ThymianBaseError } from '@thymian/core';

/** Why prompts are refused on this run. */
export type PromptRefusalReason = 'json' | 'no-tty';

/**
 * Whether prompts are refused on this run: under `--json` a command never
 * prompts (ADR-0035), and `thymian init` without a TTY never does either. Its
 * own module, apart from `prompts.ts`, so that the base classes set it without
 * loading the prompts, which tests replace.
 */
let refusingCommand:
  { id: string | undefined; reason: PromptRefusalReason } | undefined;

/**
 * Refuse every prompt for the rest of this run, or allow them again. Both
 * Thymian base classes call this once per run, with `refuse` set under
 * `--json`; a command that knows it runs without a TTY calls it again with
 * the reason `no-tty`.
 */
export function refusePrompts(
  refuse: boolean,
  commandId?: string,
  reason: PromptRefusalReason = 'json',
): void {
  refusingCommand = refuse ? { id: commandId, reason } : undefined;
}

/** Why prompts are refused on this run, or `undefined` when they are not. */
export function promptRefusalReason(): PromptRefusalReason | undefined {
  return refusingCommand?.reason;
}

/**
 * The error a prompt asking `message` fails with on this run, or `undefined`
 * when prompts are allowed.
 */
export function promptRefusal(message: unknown): ThymianBaseError | undefined {
  return refusingCommand
    ? promptRefusedError(refusingCommand, message)
    : undefined;
}

function promptRefusedError(
  { id, reason }: { id: string | undefined; reason: PromptRefusalReason },
  message: unknown,
): ThymianBaseError {
  const question =
    typeof message === 'string' && message.length > 0 ? ` "${message}"` : '';

  if (reason === 'no-tty') {
    return new ThymianBaseError(
      `Cannot ask${question}: stdin is not a TTY, so this run is non-interactive and never prompts.`,
      {
        name: 'PromptRefusedError',
        suggestions: ['Run the command in a terminal to answer the prompt.'],
      },
    );
  }

  const help = id ? `thymian ${id} --help` : 'thymian --help';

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
