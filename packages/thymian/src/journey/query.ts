import type { Outcome } from '@thymian/common-cli';

import {
  createFactSession,
  FACT_EVALUATORS,
  type FactContext,
  type FactEvaluator,
} from './facts.js';
import {
  type FactName,
  NEXT_STEPS,
  type NextStep,
  PHASELESS_COMMANDS,
  PHASES,
  START,
  STEPS,
} from './journey.js';

export type NextStepsQuery = {
  /** A command id, or Start. A command that is not a Step has none. */
  source: string;
  /** How the source ended. Start has none. */
  outcome?: Outcome;
  /** The ids of the commands that are loaded. */
  loadedCommandIds: Iterable<string>;
  facts: FactContext;
};

type Rank = { phase: number; step: number };

const stepsById = new Map<string, (typeof STEPS)[number]>(
  STEPS.map((step) => [step.id, step]),
);
const phaselessIds = new Set<string>(PHASELESS_COMMANDS.map(({ id }) => id));

// Phases, then Steps, in declaration order. A phaseless command comes after
// every Step.
const rankByTarget = new Map<string, Rank>([
  ...STEPS.map((step, index): [string, Rank] => [
    step.id,
    { phase: PHASES.findIndex(({ id }) => id === step.phase), step: index },
  ]),
  ...PHASELESS_COMMANDS.map(({ id }, index): [string, Rank] => [
    id,
    { phase: PHASES.length, step: index },
  ]),
]);

// Every target has a rank: the types allow no other.
const UNRANKED: Rank = { phase: Number.MAX_SAFE_INTEGER, step: 0 };

function rank(nextStep: NextStep): Rank {
  return rankByTarget.get(nextStep.to) ?? UNRANKED;
}

function isCommandTarget(target: string): boolean {
  return phaselessIds.has(target) || stepsById.get(target)?.kind === 'command';
}

/**
 * The Next Steps that apply after `source` ended in `outcome`, in Phase
 * order, then Step order. Next Steps to a command that is not loaded drop
 * out; those to a Manual Step always stay. A Fact is evaluated only if a
 * remaining candidate needs it, and at most once per query.
 */
export async function queryNextSteps(
  query: NextStepsQuery,
  evaluators: { [F in FactName]: FactEvaluator } = FACT_EVALUATORS,
): Promise<NextStep[]> {
  if (query.source !== START && !stepsById.has(query.source)) {
    return [];
  }

  const loaded = new Set(query.loadedCommandIds);
  const candidates = NEXT_STEPS.filter(
    (nextStep) =>
      nextStep.from === query.source &&
      (!isCommandTarget(nextStep.to) || loaded.has(nextStep.to)),
  );

  const session = createFactSession(query.facts);
  const facts = new Map<FactName, Promise<boolean>>();
  const fact = (name: FactName) => {
    let value = facts.get(name);

    if (value === undefined) {
      value = evaluators[name](session).catch(() => false);
      facts.set(name, value);
    }

    return value;
  };

  const applicable: NextStep[] = [];

  for (const nextStep of candidates) {
    if (await holds(nextStep, query.outcome, fact)) {
      applicable.push(nextStep);
    }
  }

  return applicable.sort((a, b) => {
    const left = rank(a);
    const right = rank(b);

    return left.phase - right.phase || left.step - right.step;
  });
}

async function holds(
  nextStep: NextStep,
  outcome: Outcome | undefined,
  fact: (name: FactName) => Promise<boolean>,
): Promise<boolean> {
  // Outcome atoms first: they cost nothing, and a candidate they rule out
  // needs none of its Facts.
  for (const atom of nextStep.when) {
    if ('outcome' in atom && atom.outcome !== outcome) {
      return false;
    }
  }

  for (const atom of nextStep.when) {
    if ('fact' in atom && (await fact(atom.fact)) !== (atom.is ?? true)) {
      return false;
    }
  }

  return true;
}
