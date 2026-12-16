import { type Static, Type } from 'typebox';

/** The Command Document of `thymian feedback --json` (ADR-0035). */
export const FeedbackPayload = Type.Object(
  {
    recordedError: Type.Optional(
      Type.Object(
        {
          commandName: Type.String({
            description: 'The command the error was recorded for.',
          }),
        },
        {
          description:
            'The most recent command error, when one is recorded and can be reported.',
        },
      ),
    ),
    about: Type.Enum(['error', 'feedback'], {
      description:
        '`error`: a report of the recorded error. `feedback`: feedback on the CLI.',
    }),
    channel: Type.Enum(['github', 'email', 'none'], {
      description: '`none`: nothing is drafted and nothing is opened.',
    }),
    draft: Type.Optional(
      Type.Object(
        {
          kind: Type.Enum(['issue', 'email']),
          heading: Type.Optional(
            Type.String({
              description: 'The issue title or the email subject.',
            }),
          ),
          body: Type.Optional(Type.String()),
          stackTrace: Type.Optional(
            Type.Enum(['included', 'left-out', 'unavailable'], {
              description:
                'For an error report: whether the draft carries the stack trace of the recorded error.',
            }),
          ),
          url: Type.String({
            description:
              'The URL that opens the draft: a new GitHub issue or a `mailto:` link.',
          }),
        },
        {
          description:
            'What the command drafted. Absent when the channel is `none`. An error report carries its heading, body and stack trace choice, as the review shows them; a feedback draft is only its URL.',
        },
      ),
    ),
    opened: Type.Boolean({
      description:
        'Whether the draft was opened, in the browser or the mail client.',
    }),
    recordDeleted: Type.Boolean({
      description:
        'Whether the record of the reported error was deleted, which happens once its report is opened.',
    }),
  },
  { title: 'thymian feedback --json' },
);

export type FeedbackPayload = Static<typeof FeedbackPayload>;
