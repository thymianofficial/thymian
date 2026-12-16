import { type Static, Type } from 'typebox';

/** The Command Document of `thymian plugins list --json` (ADR-0035). */
export const PluginsListPayload = Type.Object(
  {
    plugins: Type.Array(Type.Object({ name: Type.String() }), {
      description: 'The registered plugins, in the order they were loaded.',
    }),
  },
  { title: 'thymian plugins list --json' },
);

export type PluginsListPayload = Static<typeof PluginsListPayload>;
