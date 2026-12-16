import { createWriteStream } from 'node:fs';
import { EOL } from 'node:os';
import { join } from 'node:path';
import { finished } from 'node:stream/promises';

import {
  BaseCliRunCommand,
  createSeverityRuleFilter,
  mergeRuleSets,
  oclif,
  resolveRuleSeverity,
  toRuleSetInputs,
  wrap,
  wrapIndented,
} from '@thymian/common-cli';
import { Flags } from '@thymian/common-cli/oclif';
import { loadRules, type Rule, type RuleType, ruleTypes } from '@thymian/core';

import type { RulesListPayload } from '../../payloads/rules-list.js';

export default class ListRules extends BaseCliRunCommand<typeof ListRules> {
  static override description = 'List all rules from the configured rule sets.';

  static override examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --rule-set @thymian/rules-rfc-9110',
    '<%= config.bin %> <%= command.id %> --rule-severity hint',
    '<%= config.bin %> <%= command.id %> --type static',
  ];

  static override requiresSpecifications = false;

  static override flags = {
    type: Flags.string({
      description:
        'Filter rules by type (static, analytics, test, informational). Can be specified multiple times.',
      multiple: true,
      options: [...ruleTypes],
    }),
    ['to-csv']: Flags.string({
      description: 'Output rules to CSV file.',
    }),
  };

  override async run(): Promise<RulesListPayload> {
    const { rules: ruleSpecifiers, ruleProfiles } = toRuleSetInputs(
      mergeRuleSets(this.thymianConfig.ruleSets, this.flags['rule-set']),
    );

    const ruleSeverity = resolveRuleSeverity(
      this.thymianConfig.ruleSeverity,
      this.flags['rule-severity'],
    );

    const rules = await loadRules(
      ruleSpecifiers,
      createSeverityRuleFilter(ruleSeverity),
      this.thymianConfig.rules,
      this.flags.cwd,
      ruleProfiles,
    );

    const typeFilter = this.flags.type as RuleType[] | undefined;
    const filtered = typeFilter?.length
      ? rules.filter((rule) =>
          rule.meta.type.some((t) => typeFilter.includes(t)),
        )
      : rules;

    if (filtered.length === 0) {
      this.log(wrap('No rules found.'));
      return { rules: [] };
    }

    const sorted = filtered.sort((a, b) =>
      a.meta.name.localeCompare(b.meta.name),
    );

    const wrote: string[] = [];
    const csvPath = this.flags['to-csv'];
    if (csvPath) {
      const outputPath = join(this.flags.cwd, csvPath);

      try {
        const stream = createWriteStream(outputPath, { encoding: 'utf8' });
        const streamFinished = finished(stream);

        await writeToStream(
          stream,
          'name,severity,static,test,analytics,informational\n',
        );

        for (const rule of sorted) {
          await writeToStream(stream, formatRuleToCsvLine(rule));
        }

        stream.end();
        await streamFinished;
        wrote.push(outputPath);
      } catch (err) {
        this.error(
          `Failed to write CSV report to ${outputPath}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const topicColor = this.config?.theme?.topic;
    const lines = sorted.flatMap((rule) =>
      wrapIndented(formatRule(rule, topicColor), '  '),
    );

    this.log(lines.join(EOL));
    this.log();
    this.log(wrap(`${sorted.length} rule(s) loaded.`));

    // On stderr, so it is still shown under --json, where the payload lists it.
    for (const file of wrote) {
      oclif.ux.stderr(wrap(`Wrote ${file}`));
    }

    return {
      rules: sorted.map(({ meta: { name, severity, type, summary } }) => ({
        name,
        severity,
        type,
        ...(summary ? { summary } : {}),
      })),
      ...(wrote.length > 0 ? { wrote } : {}),
    };
  }
}

function formatRuleToCsvLine(rule: Rule): string {
  const { name, severity, type } = rule.meta;

  return (
    [
      escapeCsvField(name),
      escapeCsvField(severity),
      String(type.includes('static')),
      String(type.includes('test')),
      String(type.includes('analytics')),
      String(type.includes('informational')),
    ].join(',') + '\n'
  );
}

function escapeCsvField(value: string): string {
  return `"${value.replace(/\r\n|\r|\n/g, ' ').replaceAll('"', '""')}"`;
}

function writeToStream(
  stream: ReturnType<typeof createWriteStream>,
  chunk: string,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    stream.write(chunk, (err) => {
      if (err) {
        reject(err);
        return;
      }

      resolve();
    });
  });
}

function formatRule(rule: Rule, topicColor?: string): string {
  const { name, severity, type, summary } = rule.meta;

  const coloredName = oclif.ux.colorize(topicColor, name);
  const coloredSeverity = colorizeSeverity(severity);
  const types = type.join(', ');

  // The caller owns the list indentation (via `wrapIndented('  ', …)`), so the
  // rule text is built without a leading indent.
  const parts = [coloredName, `[${coloredSeverity}]`, `(${types})`];

  if (summary) {
    parts.push(`- ${summary}`);
  }

  return parts.join('  ');
}

function colorizeSeverity(severity: string): string {
  switch (severity) {
    case 'error':
      return oclif.ux.colorize('red', severity);
    case 'warn':
      return oclif.ux.colorize('yellow', severity);
    case 'hint':
      return oclif.ux.colorize('cyan', severity);
    case 'off':
      return oclif.ux.colorize('dim', severity);
    default:
      return severity;
  }
}
