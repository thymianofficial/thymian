import type { PassedFlags } from '@thymian/common-cli';
import { THYMIAN_DOCS_BASE_URL } from '@thymian/core';

import type {
  NextCommandStep,
  NextManualStep,
  NextPayload,
} from '../payloads/next.js';
import {
  type ManualStep,
  type NextStep,
  type PhaseId,
  PHASES,
  STEPS,
} from './journey.js';

/** At most this many Next Steps are printed after a command. */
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

export type RenderContext = {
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

/** What `thymian next` prints when no Next Step applies. */
const NOTHING_TO_SUGGEST = 'Nothing to suggest for this project.';

const manualSteps = new Map<string, ManualStep>(
  STEPS.flatMap((step) => (step.kind === 'manual' ? [[step.id, step]] : [])),
);
const phaseByStep = new Map<string, PhaseId>(
  STEPS.map((step) => [step.id, step.phase]),
);

/** A Next Step to a command as the user sees it: the line to run, and why. */
type CommandLine = Omit<NextCommandStep, 'phase'>;

/** A Next Step as the user sees it: a command line, or a Manual Step. */
type Resolved = CommandLine | Omit<NextManualStep, 'phase'>;

/**
 * The Next Steps block printed on stderr after a command: a blank line, the
 * heading, then one line per Next Step, indented two spaces. Empty when no
 * Next Step applies. `nextSteps` is the query's answer, already in order.
 */
export function renderNextSteps(
  nextSteps: readonly NextStep[],
  context: RenderContext,
): string {
  if (nextSteps.length === 0) {
    return '';
  }

  const lines = nextSteps
    .slice(0, NEXT_STEPS_CAP)
    .map((nextStep) => lineOf(resolve(nextStep, context)));

  if (nextSteps.length > NEXT_STEPS_CAP && context.flagsOf('next')) {
    lines.push(lineOf(commandLine('next', SEE_ALL_NEXT_STEPS, context)));
  }

  return ['', 'Next steps:', ...lines.map((line) => `  ${line}`)].join('\n');
}

/**
 * The answer of `thymian next`: every Next Step from Start, resolved into
 * what the user runs or does, each with its Phase, and the Next Step to
 * `feedback` apart from them. `nextSteps` is the query's answer, already in
 * order. `failedCommand` is the id of the command the error record names, to
 * say whose error `feedback` reports.
 */
export function resolveNextList(
  nextSteps: readonly NextStep[],
  context: RenderContext & { failedCommand?: string },
): NextPayload {
  const payload: NextPayload = { steps: [] };

  for (const nextStep of nextSteps) {
    const resolved = resolve(nextStep, context);
    const phase = phaseByStep.get(nextStep.to);

    if (phase !== undefined) {
      payload.steps.push({ phase, ...resolved });
    } else if (resolved.kind === 'command') {
      // The one phaseless target is `feedback`: the types allow no other.
      payload.feedback = {
        command: resolved.command,
        why:
          context.failedCommand === undefined
            ? resolved.why
            : `report the error of thymian ${context.failedCommand.replaceAll(':', ' ')}`,
      };
    }
  }

  return payload;
}

/**
 * `thymian next`'s answer as text for stdout: one section per Phase that has
 * a Next Step, headed by its title, with its lines indented two spaces; the
 * Next Step to `feedback` last, after a blank line and under no heading.
 */
export function renderNextList({ steps, feedback }: NextPayload): string {
  const sections = PHASES.flatMap(({ id, title }) => {
    const lines = steps.filter(({ phase }) => phase === id).map(lineOf);

    return lines.length === 0
      ? []
      : [[title, ...lines.map((line) => `  ${line}`)].join('\n')];
  });

  if (feedback) {
    sections.push(lineOf({ kind: 'command', ...feedback }));
  }

  return sections.length === 0 ? NOTHING_TO_SUGGEST : sections.join('\n\n');
}

function resolve(nextStep: NextStep, context: RenderContext): Resolved {
  if ('command' in nextStep) {
    return commandLine(nextStep.to, nextStep, context);
  }

  // A NextStep without a command line leads to a Manual Step: the types allow
  // no other.
  const { instruction, docs } = manualSteps.get(nextStep.to)!;

  return {
    kind: 'manual',
    text: instruction,
    url: `${THYMIAN_DOCS_BASE_URL}/${docs}/`,
  };
}

/** One printed line: `thymian … — why`, or a Manual Step and its docs URL. */
function lineOf(resolved: Resolved): string {
  return resolved.kind === 'command'
    ? `${resolved.command} — ${resolved.why}`
    : `${resolved.text.replace(/\.$/, '')}: ${resolved.url}`;
}

function commandLine(
  target: string,
  { command, why }: { command: string; why: string },
  { flags, flagsOf }: RenderContext,
): CommandLine {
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

  return { kind: 'command', command: line, why };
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
