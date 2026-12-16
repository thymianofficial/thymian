import { type Static, Type } from 'typebox';

/** A specification or report entry of the configuration file. */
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
      'The configuration file, when the command overwrote an existing one (`--overwrite`, or the confirm prompt).',
    ),
    skipped: ConfigFile(
      'The configuration file, when it existed and the command left it as it was (`--no-overwrite`).',
    ),
    specifications: Type.Optional(
      Type.Array(ConfiguredInput, {
        description:
          'The specifications the configuration file lists, in its `specifications` key. Absent when the file was skipped.',
      }),
    ),
    reports: Type.Optional(
      Type.Array(ConfiguredInput, {
        description:
          'The external reports the configuration file lists, in its `reports` key, from `--for-report`. Absent when the file was skipped.',
      }),
    ),
    detectedSpecifications: Type.Optional(
      Type.Array(Type.String(), {
        description:
          'The OpenAPI and Swagger files found in the working directory, relative to it. Present only when the command searched for them: without `--for-spec`.',
      }),
    ),
  },
  { title: 'thymian generate config --json' },
);

export type GenerateConfigPayload = Static<typeof GenerateConfigPayload>;
