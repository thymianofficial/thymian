import { ruleTypes, severityLevels } from '@thymian/core';
import { type Static, Type } from 'typebox';

/** The Command Document of `thymian rules list --json` (ADR-0035). */
export const RulesListPayload = Type.Object(
  {
    rules: Type.Array(
      Type.Object({
        name: Type.String({
          description: 'Canonical rule id, `<rule set>/<rule name>`.',
        }),
        severity: Type.Enum(severityLevels),
        type: Type.Array(Type.Enum(ruleTypes)),
        summary: Type.Optional(Type.String()),
      }),
      {
        description:
          'The rules loaded at the active severity threshold, after the `--type` filter, sorted by name.',
      },
    ),
    wrote: Type.Optional(
      Type.Array(Type.String(), {
        description:
          'Files the command wrote: the CSV file of `--to-csv`, as an absolute path.',
      }),
    ),
  },
  { title: 'thymian rules list --json' },
);

export type RulesListPayload = Static<typeof RulesListPayload>;
