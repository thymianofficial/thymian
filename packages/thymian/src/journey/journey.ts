import type { CommandOutcome, EvaluationOutcome } from '@thymian/common-cli';

/**
 * The Journey: the graph of Steps a user takes with the CLI, in five fixed,
 * ordered Phases, and the Next Steps that can follow each Step, or Start,
 * under a condition.
 *
 * This module is the single source for the Next Steps printed after a
 * command, for `thymian next`, for help's links to tutorials, and for the
 * docs' diagram and Tutorials order. It is plain, typed data and holds no
 * function, so the docs build can serialise it as it stands. Plugins do not
 * contribute to it: a change to the path through the CLI is a change here.
 * See ADR-0032.
 */

/** A docs page, relative to the docs base URL, without a trailing slash. */
export type DocsPath = string;

/** The Phases, in order. Every Step belongs to exactly one. */
export const PHASES = [
  { id: 'set-up', title: 'Set up' },
  { id: 'evaluate', title: 'Evaluate' },
  { id: 'understand', title: 'Understand' },
  { id: 'tailor', title: 'Tailor' },
  { id: 'report', title: 'Report' },
] as const;

export type PhaseId = (typeof PHASES)[number]['id'];

/**
 * The closed set of Facts: what Thymian can check in a fresh process without
 * evaluating the API. Each name maps to the label a diagram draws on an edge.
 * Every Fact has exactly one evaluator, in `facts.ts`.
 */
export const FACTS = {
  'config-present': 'config present',
  'specification-found': 'specification found',
  'traffic-source-configured': 'traffic source configured',
  'target-api-configured': 'target API configured',
  'sampler-hooks-present': 'sampler hooks present',
  'recent-error': 'recent error',
} as const;

export type FactName = keyof typeof FACTS;

/**
 * A Step the user runs as a Thymian command. Its id is the command's oclif
 * id (`explain:rule`). An evaluation ends in `clean-run`, `findings` or
 * `tool-error`; any other Command Step in `succeeded` or `failed`.
 */
export type CommandStep = {
  kind: 'command';
  id: string;
  phase: PhaseId;
  evaluation: boolean;
  /** The tutorial that teaches this step, if there is one. */
  tutorial?: DocsPath;
};

/**
 * A Step taken outside Thymian, by a person or an agent. It is never a
 * command, and it stays in the Journey whatever is loaded.
 */
export type ManualStep = {
  kind: 'manual';
  id: string;
  phase: PhaseId;
  /** One imperative sentence. */
  instruction: string;
  docs: DocsPath;
};

export type Step = CommandStep | ManualStep;

/** Every Step, grouped by Phase, in Step order within its Phase. */
export const STEPS = [
  // Set up
  // `init` lands with #761. Until then it is not loaded, and drops out.
  { kind: 'command', id: 'init', phase: 'set-up', evaluation: false },
  {
    kind: 'command',
    id: 'generate:config',
    phase: 'set-up',
    evaluation: false,
  },
  { kind: 'command', id: 'validate', phase: 'set-up', evaluation: false },
  {
    kind: 'manual',
    id: 'start-api',
    phase: 'set-up',
    instruction: 'Start the API you want to test.',
    docs: 'tutorials/thymian-test-workflow',
  },
  {
    kind: 'manual',
    id: 'record-traffic',
    phase: 'set-up',
    instruction: 'Record traffic of your API, for example as a HAR file.',
    docs: 'tutorials/thymian-analyze-workflow',
  },

  // Evaluate
  {
    kind: 'command',
    id: 'lint',
    phase: 'evaluate',
    evaluation: true,
    tutorial: 'tutorials/thymian-lint-workflow',
  },
  {
    kind: 'command',
    id: 'test',
    phase: 'evaluate',
    evaluation: true,
    tutorial: 'tutorials/thymian-test-workflow',
  },
  {
    kind: 'command',
    id: 'analyze',
    phase: 'evaluate',
    evaluation: true,
    tutorial: 'tutorials/thymian-analyze-workflow',
  },

  // Understand
  {
    kind: 'command',
    id: 'explain:rule',
    phase: 'understand',
    evaluation: false,
  },
  {
    kind: 'manual',
    id: 'fix-specification-or-api',
    phase: 'understand',
    instruction: 'Fix the API description or the API where a rule fired.',
    docs: 'concepts/what-is-an-http-rule',
  },

  // Tailor
  { kind: 'command', id: 'generate:rule', phase: 'tailor', evaluation: false },
  {
    kind: 'command',
    id: 'sampler:init',
    phase: 'tailor',
    evaluation: false,
    tutorial: 'tutorials/sampler-getting-started',
  },
  { kind: 'command', id: 'sampler:check', phase: 'tailor', evaluation: false },
  {
    kind: 'command',
    id: 'sampler:validate',
    phase: 'tailor',
    evaluation: false,
  },
  { kind: 'command', id: 'sampler:sync', phase: 'tailor', evaluation: false },

  // Report
  {
    kind: 'command',
    id: 'report:convert',
    phase: 'report',
    evaluation: true,
    tutorial: 'tutorials/spectral-integration',
  },
  {
    kind: 'command',
    id: 'report:merge',
    phase: 'report',
    evaluation: true,
    tutorial: 'tutorials/report-merge',
  },
] as const satisfies readonly Step[];

/**
 * Commands that are not Steps but that a Next Step can still point to. Such
 * a target has no Phase, gets no Next Steps of its own, and comes after every
 * Step. Only `feedback`, which Start suggests after a recent error.
 */
export const PHASELESS_COMMANDS = [
  { kind: 'command', id: 'feedback' },
] as const;

/** Where the Journey begins when no Step has just ended. Not a Step. */
export const START = 'start';

type AnyStep = (typeof STEPS)[number];
export type StepId = AnyStep['id'];
export type CommandStepId = Extract<AnyStep, { kind: 'command' }>['id'];
export type ManualStepId = Extract<AnyStep, { kind: 'manual' }>['id'];
export type PhaselessCommandId = (typeof PHASELESS_COMMANDS)[number]['id'];

/** What a Next Step can follow: a Step, or Start. */
export type SourceId = StepId | typeof START;

/** What a Next Step can lead to. */
export type TargetId = StepId | PhaselessCommandId;

/** The Outcomes a source can end in: none for Start or a Manual Step. */
export type OutcomeOf<S extends SourceId> = S extends StepId
  ? Extract<AnyStep, { id: S }> extends { evaluation: true }
    ? EvaluationOutcome
    : Extract<AnyStep, { id: S }> extends { kind: 'command' }
      ? CommandOutcome
      : never
  : never;

/** A Fact that must hold, or with `is: false`, must not. */
export type FactAtom = { fact: FactName; is?: boolean };

/** The Outcome the source must have ended in. */
export type OutcomeAtom<O extends string> = { outcome: O };

/** One part of a condition. A source without Outcomes allows Fact atoms only. */
export type Atom<S extends SourceId> = [OutcomeOf<S>] extends [never]
  ? FactAtom
  : FactAtom | OutcomeAtom<OutcomeOf<S>>;

/**
 * A Next Step to a command carries its command line, with placeholders such
 * as `<rule-id>` for what Thymian cannot know, and a few words on why. A Next
 * Step to a Manual Step carries neither: the Manual Step has its sentence.
 */
type TargetFields<T extends TargetId> = T extends ManualStepId
  ? { to: T }
  : { to: T; command: string; why: string };

type NextStepFrom<S extends SourceId> = {
  [T in TargetId]: {
    from: S;
    /** Atoms that must all hold. Empty always holds. There is no "or". */
    when: readonly Atom<S>[];
  } & TargetFields<T>;
}[TargetId];

/** A step that can follow a source, under a condition. */
export type NextStep = { [S in SourceId]: NextStepFrom<S> }[SourceId];

const specFound = { fact: 'specification-found' } as const;
const targetConfigured = { fact: 'target-api-configured' } as const;
const targetNotConfigured = {
  fact: 'target-api-configured',
  is: false,
} as const;
const trafficConfigured = { fact: 'traffic-source-configured' } as const;
const trafficNotConfigured = {
  fact: 'traffic-source-configured',
  is: false,
} as const;
const samplerHooks = { fact: 'sampler-hooks-present' } as const;
const noSamplerHooks = { fact: 'sampler-hooks-present', is: false } as const;

const LINT = {
  to: 'lint',
  command: 'thymian lint',
  why: 'check the API description',
} as const;
const TEST = {
  to: 'test',
  command: 'thymian test',
  why: 'evaluate the running API',
} as const;
const TEST_WITH_TARGET = {
  to: 'test',
  command: 'thymian test --target-url <url>',
  why: 'evaluate the running API',
} as const;
const ANALYZE = {
  to: 'analyze',
  command: 'thymian analyze',
  why: 'evaluate recorded traffic',
} as const;
const ANALYZE_WITH_TRAFFIC = {
  to: 'analyze',
  command: 'thymian analyze --traffic <type>:<location>',
  why: 'evaluate recorded traffic',
} as const;
const VALIDATE = {
  to: 'validate',
  command: 'thymian validate',
  why: 'check that the API description is valid',
} as const;
const EXPLAIN_RULE = {
  to: 'explain:rule',
  command: 'thymian explain rule <rule-id>',
  why: 'see why a rule fired',
} as const;
const FIX = { to: 'fix-specification-or-api' } as const;
const SAMPLER_INIT = {
  to: 'sampler:init',
  command: 'thymian sampler init',
  why: 'shape the requests that test sends',
} as const;
const SAMPLER_CHECK = {
  to: 'sampler:check',
  command: 'thymian sampler check',
  why: 'try your sampler hooks against the API',
} as const;

/** The evaluations that can follow a clean evaluation, as their own edges. */
const EVALUATE_FURTHER = [
  { when: [targetConfigured], ...TEST },
  { when: [targetNotConfigured], ...TEST_WITH_TARGET },
  { when: [trafficConfigured], ...ANALYZE },
] as const;

/** Every Next Step, from Start and from every Step. */
export const NEXT_STEPS: readonly NextStep[] = [
  // From Start: `thymian next`, when no Step has just ended.
  {
    from: START,
    when: [{ fact: 'config-present', is: false }],
    to: 'init',
    command: 'thymian init',
    why: 'set this project up',
  },
  // Until #761 replaces this edge with the one to `init` above.
  {
    from: START,
    when: [{ fact: 'config-present', is: false }],
    to: 'generate:config',
    command: 'thymian generate config',
    why: 'write a configuration',
  },
  { from: START, when: [{ fact: 'config-present' }], ...VALIDATE },
  { from: START, when: [targetNotConfigured], to: 'start-api' },
  { from: START, when: [trafficNotConfigured], to: 'record-traffic' },
  { from: START, when: [specFound], ...LINT },
  { from: START, when: [specFound, targetConfigured], ...TEST },
  { from: START, when: [specFound, targetNotConfigured], ...TEST_WITH_TARGET },
  { from: START, when: [specFound, trafficConfigured], ...ANALYZE },
  { from: START, when: [specFound, noSamplerHooks], ...SAMPLER_INIT },
  { from: START, when: [samplerHooks], ...SAMPLER_CHECK },
  {
    from: START,
    when: [{ fact: 'recent-error' }],
    to: 'feedback',
    command: 'thymian feedback',
    why: 'report the error of your last command',
  },

  // Set up
  { from: 'init', when: [{ outcome: 'succeeded' }], ...VALIDATE },
  { from: 'init', when: [{ outcome: 'succeeded' }, specFound], ...LINT },
  {
    from: 'generate:config',
    when: [{ outcome: 'succeeded' }],
    ...VALIDATE,
    why: 'check what you generated',
  },
  {
    from: 'generate:config',
    when: [{ outcome: 'succeeded' }, specFound],
    ...LINT,
  },
  { from: 'validate', when: [{ outcome: 'succeeded' }], ...LINT },
  ...EVALUATE_FURTHER.map((edge) => ({
    from: 'validate' as const,
    ...edge,
    when: [{ outcome: 'succeeded' as const }, ...edge.when],
  })),
  { from: 'validate', when: [{ outcome: 'failed' }], ...FIX },
  { from: 'start-api', when: [targetConfigured], ...TEST },
  { from: 'start-api', when: [targetNotConfigured], ...TEST_WITH_TARGET },
  { from: 'record-traffic', when: [trafficConfigured], ...ANALYZE },
  {
    from: 'record-traffic',
    when: [trafficNotConfigured],
    ...ANALYZE_WITH_TRAFFIC,
  },

  // Evaluate
  { from: 'lint', when: [{ outcome: 'findings' }], ...EXPLAIN_RULE },
  { from: 'lint', when: [{ outcome: 'findings' }], ...FIX },
  ...EVALUATE_FURTHER.map((edge) => ({
    from: 'lint' as const,
    ...edge,
    when: [{ outcome: 'clean-run' as const }, ...edge.when],
  })),
  {
    from: 'lint',
    when: [{ outcome: 'tool-error' }],
    ...VALIDATE,
    why: 'check that the API description loads',
  },

  // Whatever the outcome, a test run can be tailored with sampler hooks.
  { from: 'test', when: [noSamplerHooks], ...SAMPLER_INIT },
  { from: 'test', when: [samplerHooks], ...SAMPLER_CHECK },
  { from: 'test', when: [{ outcome: 'findings' }], ...EXPLAIN_RULE },
  { from: 'test', when: [{ outcome: 'findings' }], ...FIX },
  { from: 'test', when: [{ outcome: 'clean-run' }], ...LINT },
  {
    from: 'test',
    when: [{ outcome: 'clean-run' }, trafficConfigured],
    ...ANALYZE,
  },
  { from: 'test', when: [{ outcome: 'tool-error' }], to: 'start-api' },
  {
    from: 'test',
    when: [{ outcome: 'tool-error' }],
    ...TEST_WITH_TARGET,
    why: 'point test at the running API',
  },

  { from: 'analyze', when: [{ outcome: 'findings' }], ...EXPLAIN_RULE },
  { from: 'analyze', when: [{ outcome: 'findings' }], ...FIX },
  { from: 'analyze', when: [{ outcome: 'clean-run' }], ...LINT },
  {
    from: 'analyze',
    when: [{ outcome: 'clean-run' }, targetConfigured],
    ...TEST,
  },
  {
    from: 'analyze',
    when: [{ outcome: 'clean-run' }, targetNotConfigured],
    ...TEST_WITH_TARGET,
  },
  { from: 'analyze', when: [{ outcome: 'tool-error' }], to: 'record-traffic' },

  // Understand
  { from: 'explain:rule', when: [{ outcome: 'succeeded' }], ...FIX },
  {
    from: 'fix-specification-or-api',
    when: [],
    ...LINT,
    why: 'check your fix',
  },
  {
    from: 'fix-specification-or-api',
    when: [targetConfigured],
    ...TEST,
    why: 'check your fix against the API',
  },

  // Tailor
  {
    from: 'generate:rule',
    when: [{ outcome: 'succeeded' }],
    ...LINT,
    why: 'run your new rule',
  },
  { from: 'sampler:init', when: [{ outcome: 'succeeded' }], ...SAMPLER_CHECK },
  {
    from: 'sampler:init',
    when: [{ outcome: 'failed' }],
    ...VALIDATE,
    why: 'check that the API description loads',
  },
  {
    from: 'sampler:check',
    when: [{ outcome: 'succeeded' }, targetConfigured],
    ...TEST,
    why: 'run the rules with your hooks',
  },
  {
    from: 'sampler:check',
    when: [{ outcome: 'failed' }],
    to: 'sampler:validate',
    command: 'thymian sampler validate',
    why: 'check your hooks against the API description',
  },
  {
    from: 'sampler:validate',
    when: [{ outcome: 'succeeded' }],
    ...SAMPLER_CHECK,
  },
  {
    from: 'sampler:sync',
    when: [{ outcome: 'failed' }],
    to: 'sampler:sync',
    command: 'thymian sampler sync',
    why: 'regenerate the types',
  },
  {
    from: 'sampler:sync',
    when: [{ outcome: 'succeeded' }],
    to: 'sampler:validate',
    command: 'thymian sampler validate',
    why: 'check your hooks against the new types',
  },

  // Report
  { from: 'report:convert', when: [{ outcome: 'findings' }], ...FIX },
  {
    from: 'report:convert',
    when: [{ outcome: 'clean-run' }],
    to: 'report:merge',
    command: 'thymian report merge --report <type>:<location>',
    why: 'combine it with other reports',
  },
  { from: 'report:merge', when: [{ outcome: 'findings' }], ...EXPLAIN_RULE },
  { from: 'report:merge', when: [{ outcome: 'findings' }], ...FIX },
];

/** The whole Journey, as the docs build serialises it. */
export const JOURNEY = {
  phases: PHASES,
  facts: FACTS,
  steps: STEPS,
  phaselessCommands: PHASELESS_COMMANDS,
  start: START,
  nextSteps: NEXT_STEPS,
} as const;
