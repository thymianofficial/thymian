import type { OwnStep, PassedFlags } from '@thymian/common-cli';
import { THYMIAN_DOCS_BASE_URL } from '@thymian/core';

import { type ManualStep, type NextStep, STEPS } from './journey.js';

/**
 * At most this many of the Journey's Next Steps are printed after a command.
 * A command's own steps do not count.
 */
const NEXT_STEPS_CAP = 3;

/**
 * The flags carried over from the command that ended into the command lines
 * it suggests, in the order they are appended. Only these: one-off tuning
 * such as `--option` or `--rule-severity` must not leak into the next command.
 */
const CARRIED_FLAGS = [
  'config',
  'spec',
  'target-url',
  'traffic',
  'cwd',
] as const;

type RenderContext = {
  /** The flags the user passed to the command that ended. */
  flags: PassedFlags;
  /** The names of the flags a loaded command defines; undefined if not loaded. */
  flagsOf: (commandId: string) => ReadonlySet<string> | undefined;
};

/** The line after the cap that points to every Next Step. */
const SEE_ALL_NEXT_STEPS = {
  command: 'thymian next',
  why: 'see every Next Step',
};

const manualSteps = new Map<string, ManualStep>(
  STEPS.flatMap((step) => (step.kind === 'manual' ? [[step.id, step]] : [])),
);

/**
 * The Next Steps block printed on stderr after a command: a blank line, the
 * heading, then one line per step, indented two spaces: the command's own
 * steps first, all of them, then the Journey's, capped. Empty when there are
 * neither. `nextSteps` is the query's answer, already in order.
 */
export function renderNextSteps(
  nextSteps: readonly NextStep[],
  context: RenderContext,
  ownSteps: readonly OwnStep[] = [],
): string {
  if (ownSteps.length === 0 && nextSteps.length === 0) {
    return '';
  }

  const lines = [
    ...ownSteps.map((step) =>
      step.kind === 'command' ? `${step.command} — ${step.why}` : step.text,
    ),
    ...nextSteps
      .slice(0, NEXT_STEPS_CAP)
      .map((nextStep) => renderLine(nextStep, context)),
  ];

  if (nextSteps.length > NEXT_STEPS_CAP && context.flagsOf('next')) {
    lines.push(commandLine('next', SEE_ALL_NEXT_STEPS, context));
  }

  return ['', 'Next steps:', ...lines.map((line) => `  ${line}`)].join('\n');
}

function renderLine(nextStep: NextStep, context: RenderContext): string {
  if ('command' in nextStep) {
    return commandLine(nextStep.to, nextStep, context);
  }

  // A NextStep without a command line leads to a Manual Step: the types allow
  // no other.
  const { instruction, docs } = manualSteps.get(nextStep.to)!;

  return `${instruction.replace(/\.$/, '')}: ${THYMIAN_DOCS_BASE_URL}/${docs}/`;
}

function commandLine(
  target: string,
  { command, why }: { command: string; why: string },
  { flags, flagsOf }: RenderContext,
): string {
  const defined = flagsOf(target);
  let line = command;

  for (const name of CARRIED_FLAGS) {
    const values = valuesOf(flags[name]);

    if (values.length === 0 || !defined?.has(name)) {
      continue;
    }

    // As passed, unquoted: no one quoting fits both POSIX shells and Windows.
    const rendered = values.map((value) => `--${name} ${value}`).join(' ');
    // A placeholder for the flag (`--target-url <url>`) takes the value.
    const placeholder = new RegExp(`--${name} \\S*<[^>]+>\\S*`);

    line = placeholder.test(line)
      ? line.replace(placeholder, () => rendered)
      : `${line} ${rendered}`;
  }

  return `${line} — ${why}`;
}

/** A flag's values as typed: `--spec` and `--traffic` parse to objects. */
function valuesOf(value: unknown): string[] {
  if (value === undefined) {
    return [];
  }

  return (Array.isArray(value) ? value : [value]).map((item) =>
    typeof item === 'object' && item !== null && 'location' in item
      ? `${(item as { type: string }).type}:${(item as { location: string }).location}`
      : String(item),
  );
}
