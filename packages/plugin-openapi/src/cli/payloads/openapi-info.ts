import { type Static, Type } from 'typebox';

/** The Command Document of `thymian openapi info --json` (ADR-0035). */
export const OpenApiInfoPayload = Type.Object(
  {
    openapiVersion: Type.String({
      description:
        'The OpenAPI or Swagger version of the document, major and minor, e.g. `3.1`.',
    }),
    info: Type.Object({
      title: Type.String({ description: 'The API title.' }),
      version: Type.String({ description: 'The API version.' }),
    }),
  },
  { title: 'thymian openapi info --json' },
);

export type OpenApiInfoPayload = Static<typeof OpenApiInfoPayload>;
