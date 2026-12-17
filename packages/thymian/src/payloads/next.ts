import { type Static, Type } from 'typebox';

import { type PhaseId, PHASES } from '../journey/journey.js';

// Built from the Journey's Phases; a mapped union loses its literal types.
const Phase = Type.Unsafe<PhaseId>(
  Type.Union(
    PHASES.map(({ id }) => Type.Literal(id)),
    { description: 'The Phase of the Journey the step belongs to.' },
  ),
);

const CommandLine = Type.String({
  description:
    'The command line as printed: passed flags carried over, placeholders such as <url> kept.',
});

const Why = Type.String({ description: 'A few words on why.' });

export const NextCommandStep = Type.Object({
  phase: Phase,
  kind: Type.Literal('command'),
  command: CommandLine,
  why: Why,
});

export const NextManualStep = Type.Object({
  phase: Phase,
  kind: Type.Literal('manual'),
  text: Type.String({
    description: 'The step to take outside Thymian, as one sentence.',
  }),
  url: Type.String({ description: 'The docs page that explains it.' }),
});

/** The Command Document of `thymian next --json` (ADR-0035). */
export const NextPayload = Type.Object(
  {
    steps: Type.Array(Type.Union([NextCommandStep, NextManualStep]), {
      description:
        'Every Next Step from Start that applies, in Phase order, then Step order.',
    }),
    feedback: Type.Optional(
      Type.Object(
        { command: CommandLine, why: Why },
        {
          description:
            'Reporting a recent error. Only present when the last command failed recently.',
        },
      ),
    ),
  },
  { title: 'thymian next --json' },
);

export type NextCommandStep = Static<typeof NextCommandStep>;
export type NextManualStep = Static<typeof NextManualStep>;
export type NextPayload = Static<typeof NextPayload>;
