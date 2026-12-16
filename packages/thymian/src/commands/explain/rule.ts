import { EOL } from 'node:os';

import {
  BaseCliRunCommand,
  mergeRuleSets,
  oclif,
  toRuleSetInputs,
} from '@thymian/common-cli';
import { Args } from '@thymian/common-cli/oclif';
import {
  loadRules,
  type Rule,
  type RuleSeverity,
  SEVERITY_COLORS,
  SEVERITY_SYMBOLS,
} from '@thymian/core';

import type { ExplainRulePayload } from '../../payloads/explain-rule.js';

export default class ExplainRule extends BaseCliRunCommand<typeof ExplainRule> {
  static override description =
    'Explain a single rule: what it checks, why it matters, and how to act on it. ' +
    'Any rule in the configured rule sets can be explained regardless of its ' +
    'severity, so the inherited --rule-severity flag has no effect here.';

  static override examples = [
    '<%= config.bin %> <%= command.id %> rfc9110/origin-server-should-send-501-response-for-unrecognized-method',
  ];

  // Read-only lookup: no specifications, traffic, or workflow execution required.
  static override requiresSpecifications = false;

  static override args = {
    ruleName: Args.string({
      required: true,
      description:
        'Canonical rule id, e.g. rfc9110/<rule-name> (as shown by `thymian rules list`).',
    }),
  };

  override async run(): Promise<ExplainRulePayload> {
    const { rules: ruleSpecifiers, ruleProfiles } = toRuleSetInputs(
      mergeRuleSets(this.thymianConfig.ruleSets, this.flags['rule-set']),
    );

    // `explain` is a threshold-independent lookup: load every rule in the
    // configured rule sets — including disabled (`off`) ones — so any rule the
    // user names can be explained regardless of the active severity threshold.
    // (Unlike `rules list`, whose purpose is to show what is currently active.)
    const rules = await loadRules(
      ruleSpecifiers,
      () => true,
      this.thymianConfig.rules,
      this.flags.cwd,
      ruleProfiles,
    );

    if (rules.length === 0) {
      this.error(
        'No rules are loaded. Configure a rule set (e.g. `--rule-set @thymian/rules-rfc-9110`) or add one to your Thymian config.',
      );
    }

    // Look up by the stable `<ruleset>/<name>` id that reports use. `find`
    // takes the first match, so an earlier rule set wins over a later
    // same-named rule instead of it being silently shadowed.
    const rule = rules.find((r) => r.meta.name === this.args.ruleName);

    if (!rule) {
      this.error(
        `Unknown rule "${this.args.ruleName}". Run \`thymian rules list\` to see the available rules.`,
      );
    }

    const detail = ruleDetail(rule);

    this.log(formatRuleDetail(detail).join(EOL));

    return { rule: detail };
  }
}

/**
 * The fields the human output shows, those absent from the rule left out: the
 * payload under --json, and what the human output is rendered from.
 */
function ruleDetail(rule: Rule): ExplainRulePayload['rule'] {
  const {
    name,
    summary,
    description,
    explanation,
    recommendation,
    severity,
    appliesTo,
    url,
  } = rule.meta;

  return {
    name,
    ...(summary ? { summary } : {}),
    ...(description ? { description } : {}),
    ...(explanation ? { explanation } : {}),
    ...(recommendation ? { recommendation } : {}),
    severity,
    ...(appliesTo && appliesTo.length > 0 ? { appliesTo } : {}),
    ...(url ? { url } : {}),
  };
}

/**
 * Render focused, educational detail for a single rule. Optional fields are
 * omitted entirely when absent — no empty headings or placeholders. Section
 * order (per UX Decision 11): RULE → SUMMARY → DESCRIPTION → EXPLANATION →
 * RECOMMENDATION → SEVERITY → APPLIES TO → REFERENCE.
 *
 * Content is identical across TTY and non-TTY; only color (stripped by
 * `oclif.ux.colorize` when the stream is not a TTY) differs. Unicode severity
 * symbols are always preserved.
 */
function formatRuleDetail(detail: ExplainRulePayload['rule']): string[] {
  const {
    name,
    summary,
    description,
    explanation,
    recommendation,
    severity,
    appliesTo,
    url,
  } = detail;

  const lines: string[] = [];

  // Each section is a blank spacer + bold heading + value. Optional fields are
  // pushed only when present, so absent fields leave no empty heading (AC3).
  const section = (heading: string, value: string): void => {
    lines.push('', oclif.ux.colorize('bold', heading), value);
  };

  section('RULE', name);

  if (summary) {
    section('SUMMARY', summary);
  }

  if (description) {
    section('DESCRIPTION', description);
  }

  if (explanation) {
    section('EXPLANATION', explanation);
  }

  if (recommendation) {
    section('RECOMMENDATION', recommendation);
  }

  section('SEVERITY', formatSeverity(severity));

  if (appliesTo && appliesTo.length > 0) {
    section('APPLIES TO', appliesTo.join(', '));
  }

  if (url) {
    section('REFERENCE', url);
  }

  return lines;
}

/**
 * Colorized `<symbol> <severity>` label, mirroring the report renderer
 * (`render/status.ts`). `off` has no report symbol/color, so it is dimmed like
 * the sibling `rules list` command.
 */
function formatSeverity(severity: RuleSeverity): string {
  if (severity === 'off') {
    return oclif.ux.colorize('dim', severity);
  }

  return oclif.ux.colorize(
    SEVERITY_COLORS[severity],
    `${SEVERITY_SYMBOLS[severity]} ${severity}`,
  );
}
