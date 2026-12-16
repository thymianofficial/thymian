import { type Static, Type } from 'typebox';

const Headers = Type.Record(
  Type.String(),
  Type.Union([Type.String(), Type.Array(Type.String())]),
);

/** The Command Document of `thymian request --json` (ADR-0035). */
export const RequestPayload = Type.Object(
  {
    transaction: Type.String({
      description: 'The Selector of the transaction the request was sent for.',
    }),
    sample: Type.Object({
      source: Type.Enum(['generated', 'edited', 'file'], {
        description:
          '`generated`: the sample Thymian derived from the specification. `edited`: that sample, changed in the editor of `--edit`. `file`: the sample read from `--sample`.',
      }),
      file: Type.Optional(
        Type.String({
          description: 'The `--sample` file, as an absolute path.',
        }),
      ),
    }),
    cases: Type.Array(
      Type.Object({
        name: Type.String(),
        status: Type.Enum(['running', 'skipped', 'failed', 'passed']),
        reason: Type.Optional(Type.String()),
        sent: Type.Array(
          Type.Object({
            request: Type.Object({
              method: Type.String(),
              url: Type.String(),
              headers: Headers,
              body: Type.Optional(Type.String()),
              bodyEncoding: Type.Optional(Type.String()),
            }),
            response: Type.Optional(
              Type.Object({
                statusCode: Type.Integer(),
                headers: Headers,
                body: Type.Optional(Type.String()),
                bodyEncoding: Type.Optional(Type.String()),
                trailers: Type.Record(Type.String(), Type.String()),
              }),
            ),
          }),
          {
            description:
              'The requests the command sent, each with the response it got, if any.',
          },
        ),
        assertionFailures: Type.Optional(
          Type.Array(Type.String(), {
            description:
              'With `--validate`: the messages of the assertions the response failed.',
          }),
        ),
      }),
    ),
  },
  { title: 'thymian request --json' },
);

export type RequestPayload = Static<typeof RequestPayload>;
