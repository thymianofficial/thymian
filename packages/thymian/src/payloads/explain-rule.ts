import { httpParticipantRoles, severityLevels } from '@thymian/core';
import { type Static, Type } from 'typebox';

/** The Command Document of `thymian explain rule <id> --json` (ADR-0035). */
export const ExplainRulePayload = Type.Object(
  {
    rule: Type.Object({
      name: Type.String({
        description: 'Canonical rule id, `<rule set>/<rule name>`.',
      }),
      summary: Type.Optional(Type.String()),
      description: Type.Optional(Type.String()),
      explanation: Type.Optional(Type.String()),
      recommendation: Type.Optional(Type.String()),
      severity: Type.Enum(severityLevels),
      appliesTo: Type.Optional(Type.Array(Type.Enum(httpParticipantRoles))),
      url: Type.Optional(
        Type.String({ description: 'Where the rule is specified.' }),
      ),
    }),
  },
  { title: 'thymian explain rule --json' },
);

export type ExplainRulePayload = Static<typeof ExplainRulePayload>;
