import { type ThymianConfig, thymianConfigSchema } from '@thymian/common-cli';
import { type Static, Type } from 'typebox';

// The configuration file's own schema, minus the keys only a root schema has.
const {
  $schema: _schema,
  title: _title,
  ...configSchema
} = thymianConfigSchema;

/** The Command Document of `thymian config show --json` (ADR-0035). */
export const ConfigShowPayload = Type.Object(
  {
    config: Type.Unsafe<ThymianConfig>({
      ...configSchema,
      description:
        'The resolved configuration: the configuration file, with flags and defaults applied.',
    }),
  },
  { title: 'thymian config show --json' },
);

export type ConfigShowPayload = Static<typeof ConfigShowPayload>;
