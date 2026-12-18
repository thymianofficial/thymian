import type {
  DiscoveryKind,
  InitSuggestion as HookSuggestion,
} from '@thymian/common-cli';
import { type Static, Type } from 'typebox';

/** A file or tool in the project that `init` found, as the payload lists it. */
export const InitDiscovery = Type.Object({
  plugin: Type.String({
    description: 'The package name of the plugin that can use it.',
  }),
  kind: Type.Enum(['openapi', 'har', 'spectral-ruleset'], {
    description: 'What was found.',
  }),
  location: Type.String({
    description: 'Relative to the working directory, `/`-separated.',
  }),
});

export type InitDiscovery = Static<typeof InitDiscovery>;

/**
 * Something left to do after `init`: a command to run and why, or a manual
 * step. The text output lists them first in the Next Steps.
 */
export const InitSuggestion = Type.Union([
  Type.Object({
    kind: Type.Literal('command'),
    command: Type.String({ description: 'The command line to run.' }),
    why: Type.String({ description: 'A few words on why.' }),
  }),
  Type.Object({
    kind: Type.Literal('manual'),
    text: Type.String({ description: 'The step, as one sentence.' }),
  }),
]);

export type InitSuggestion = Static<typeof InitSuggestion>;

/** The Command Document of `thymian init --json` (ADR-0035). */
export const InitPayload = Type.Object(
  {
    discoveries: Type.Array(InitDiscovery, {
      description:
        'What init found in the project, in the order the plugins were asked.',
    }),
    written: Type.Array(Type.String(), {
      description:
        'Every file init wrote, relative to the working directory: the configuration file.',
    }),
    suggestions: Type.Array(InitSuggestion, {
      description:
        "What is left to do, such as installing a tool init found no install of: init's own steps, which the text output puts first in the Next Steps. init never runs them.",
    }),
  },
  { title: 'thymian init --json' },
);

export type InitPayload = Static<typeof InitPayload>;

/** Whether `A` and `B` are the same type. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

// The payload restates the init hook's types as a schema. These fail to
// compile once the two drift apart, e.g. when a Discovery kind is added.
true satisfies Same<InitDiscovery['kind'], DiscoveryKind>;
true satisfies Same<InitSuggestion, HookSuggestion>;
