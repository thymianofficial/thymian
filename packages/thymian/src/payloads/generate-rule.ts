import {
  httpParticipantRoles,
  ruleTypes,
  tier1ImpossibilityReasons,
  type WorldReason,
} from '@thymian/core';
import { type Static, Type } from 'typebox';

/** The severities `generate rule` offers: every one but `off`. */
export const generatableSeverities = ['error', 'warn', 'hint'] as const;

const RuleFile = (description: string) =>
  Type.Optional(
    Type.Array(
      Type.String({ description: 'The rule file, as an absolute path.' }),
      { description },
    ),
  );

/** The Command Document of `thymian generate rule --json` (ADR-0035). */
export const GenerateRulePayload = Type.Object(
  {
    rule: Type.Object(
      {
        name: Type.String({
          description: 'The rule name, `--prefix` included.',
        }),
        severity: Type.Enum(generatableSeverities),
        type: Type.Array(Type.Enum(ruleTypes), {
          description:
            'The rule types, as the generated `.type()` call names them: `static` for lint, `analytics` for analyze.',
        }),
        url: Type.Optional(Type.String()),
        description: Type.Optional(Type.String()),
        summary: Type.Optional(Type.String()),
        appliesTo: Type.Optional(Type.Array(Type.Enum(httpParticipantRoles))),
        impossibility: Type.Optional(
          Type.Object(
            {
              reason: Type.Enum(
                Object.keys(tier1ImpossibilityReasons) as WorldReason[],
              ),
              issue: Type.Optional(
                Type.String({
                  description:
                    'The tracker issue, for the `tool-limitation` reason.',
                }),
              ),
              note: Type.String(),
            },
            { description: 'Why an informational rule cannot be checked.' },
          ),
        ),
      },
      { description: 'The rule the generated source declares.' },
    ),
    source: Type.String({
      description:
        'The generated rule source: printed without `--output`, written to the rule file with it.',
    }),
    wrote: RuleFile('The rule file, when the command wrote it new.'),
    changed: RuleFile(
      'The rule file, when one existed at the `--output` path and the command overwrote it.',
    ),
  },
  { title: 'thymian generate rule --json' },
);

export type GenerateRulePayload = Static<typeof GenerateRulePayload>;
