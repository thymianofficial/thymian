import type { SerializedThymianFormat } from '@thymian/core';
import { type Static, Type } from 'typebox';

/** The Command Document of `thymian openapi load --json` (ADR-0035). */
export const OpenApiLoadPayload = Type.Object(
  {
    // Only the graph's outline: the Thymian format's own schema comes with
    // the Report Format's, which embeds it.
    format: Type.Unsafe<SerializedThymianFormat>(
      Type.Object(
        {
          attributes: Type.Object({ hash: Type.String() }),
          options: Type.Object({}),
          nodes: Type.Array(Type.Object({ key: Type.String() })),
          edges: Type.Array(
            Type.Object({
              source: Type.String(),
              target: Type.String(),
            }),
          ),
        },
        {
          description:
            'The document converted to the Thymian format, as the exported graph.',
        },
      ),
    ),
  },
  { title: 'thymian openapi load --json' },
);

export type OpenApiLoadPayload = Static<typeof OpenApiLoadPayload>;
