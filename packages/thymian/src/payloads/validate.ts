import { type Static, Type } from 'typebox';

/** The Command Document of `thymian validate --json` (ADR-0035). */
export const ValidatePayload = Type.Object(
  {
    specifications: Type.Array(
      Type.Object({
        location: Type.String(),
        status: Type.Enum(['success', 'failed', 'error', 'unsupported'], {
          description:
            '`failed`: the specification is invalid. `error` and `unsupported`: it could not be validated.',
        }),
        issues: Type.Array(
          Type.Object({
            message: Type.String(),
            path: Type.Optional(
              Type.String({
                description: 'Where in the specification the issue is.',
              }),
            ),
          }),
        ),
      }),
    ),
  },
  { title: 'thymian validate --json' },
);

export type ValidatePayload = Static<typeof ValidatePayload>;
