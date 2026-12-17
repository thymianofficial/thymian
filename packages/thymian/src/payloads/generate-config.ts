import { type Static, Type } from 'typebox';

/** A specification, traffic or report entry of the configuration file. */
export const ConfiguredInput = Type.Object({
  type: Type.String(),
  location: Type.String(),
});

export type ConfiguredInput = Static<typeof ConfiguredInput>;

const ConfigFile = (description: string) =>
  Type.Optional(
    Type.Array(
      Type.String({
        description: 'The configuration file, as an absolute path.',
      }),
      { description },
    ),
  );

/** The Command Document of `thymian generate config --json` (ADR-0035). */
export const GenerateConfigPayload = Type.Object(
  {
    wrote: ConfigFile('The configuration file, when the command wrote it new.'),
    changed: ConfigFile(
      'The configuration file, when the command overwrote an existing one (`--force`).',
    ),
    specifications: Type.Array(ConfiguredInput, {
      description:
        'The specifications the configuration file lists, in its `specifications` key, from `--for-spec`.',
    }),
    traffic: Type.Array(ConfiguredInput, {
      description:
        'The traffic the configuration file lists, in its `traffic` key, from `--for-traffic`.',
    }),
    reports: Type.Array(ConfiguredInput, {
      description:
        'The external reports the configuration file lists, in its `reports` key, from `--for-report`.',
    }),
  },
  { title: 'thymian generate config --json' },
);

export type GenerateConfigPayload = Static<typeof GenerateConfigPayload>;
