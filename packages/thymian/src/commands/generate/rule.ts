import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { EOL } from 'node:os';
import { basename, extname, join, relative } from 'node:path';

import { ThymianBaseCommand, wrap } from '@thymian/common-cli';
import { Flags, ux } from '@thymian/common-cli/oclif';
import { checkbox, input, select } from '@thymian/common-cli/prompts';
import {
  type HttpParticipantRole,
  httpParticipantRoles,
  type IssueReference,
  type JSONSchemaType,
  type RuleMeta,
  type RuleType,
  ThymianBaseError,
  tier1ImpossibilityReasons,
  type WorldReason,
} from '@thymian/core';

import {
  generatableSeverities,
  type GenerateRulePayload,
} from '../../payloads/generate-rule.js';

/** The rule types as the prompt and `--type` name them. */
const RULE_TYPE_CHOICES = [
  { name: 'lint', value: 'static' },
  { name: 'analyze', value: 'analytics' },
  { name: 'test', value: 'test' },
  { name: 'informational', value: 'informational' },
] as const satisfies readonly { name: string; value: RuleType }[];

/** Whether `types` make an informational rule, which can stand only alone. */
function isInformational(types: readonly RuleType[] | undefined): boolean {
  return types?.length === 1 && types[0] === 'informational';
}

const INFORMATIONAL_ALONE =
  "'informational' cannot be combined with other rule types.";

function capitalizeFirstCharacter(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/**
 * Extensions that the default (ESM/TypeScript) template may be written to. This is a
 * deliberately tiny, local copy of the loader's rule — `@thymian/core`'s
 * `unloadableReason`/`LOADABLE_EXTENSIONS` are intra-package and not on the
 * public surface, so the generator cannot import them. The generator only ever
 * emits a subset of the loadable set `{.ts,.js,.mjs,.cjs}`: `.ts` by default
 * and `.cjs` under `--cjs`; it accepts an explicit `.js`/`.mjs` in default
 * mode. It never emits `.mts`/`.cts`.
 */
const ESM_OUTPUT_EXTENSIONS = new Set(['.ts', '.js', '.mjs']);

export type RuleOutputResolution =
  { ok: true; output: string } | { ok: false; reason: string };

/**
 * Resolve the final `--output` path for `generate rule`, enforcing that the
 * generator only ever emits a file the loader can actually load. On a
 * conflicting explicit extension it DECLINES with a framed reason rather than
 * silently rewriting the user's path; the only auto-fill is appending the
 * mode-correct extension when `--output` carries none. The returned `output`
 * is `output` verbatim (plus the auto-filled extension, if any) — an absolute
 * `--output` is passed through unchanged, not rejected or normalized. The
 * caller joins it against `--cwd` with `path.join`, which — unlike
 * `path.resolve` — does not special-case a leading absolute path, so an
 * absolute `--output` ends up nested under `--cwd` rather than honored as-is.
 */
export function resolveRuleOutputPath(
  output: string,
  cjs: boolean,
): RuleOutputResolution {
  if (basename(output).endsWith('.d.ts')) {
    return {
      ok: false,
      reason: `"${basename(output)}" is a TypeScript declaration file (.d.ts) — declaration files are never loadable, regardless of contents.`,
    };
  }

  const ext = extname(output);

  // `.mts`/`.cts` are never loadable, in either mode (mirrors the loader).
  if (ext === '.mts' || ext === '.cts') {
    return {
      ok: false,
      reason: `"${ext}" is not a loadable extension — .mts/.cts are not supported for rules, rule sets, or plugins; use .ts instead.`,
    };
  }

  if (cjs) {
    if (ext === '.cjs') {
      return { ok: true, output };
    }
    if (ext === '') {
      return { ok: true, output: `${output}.cjs` };
    }
    return {
      ok: false,
      reason:
        `--cjs emits CommonJS (require/module.exports), which must be written to a .cjs file so a "type": "module" project cannot end up with require in a .js file. ` +
        `Use --output <name>.cjs (or omit the extension).`,
    };
  }

  // Default (ESM/TypeScript) mode.
  if (ext === '') {
    return { ok: true, output: `${output}.ts` };
  }
  if (ESM_OUTPUT_EXTENSIONS.has(ext)) {
    return { ok: true, output };
  }
  if (ext === '.cjs') {
    return {
      ok: false,
      reason:
        `"${ext}" cannot hold the generated ESM rule (export default) — a .cjs file is CommonJS. ` +
        `Use --cjs to emit CommonJS, or choose one of .ts, .js, .mjs.`,
    };
  }
  return {
    ok: false,
    reason: `"${ext}" is not a loadable extension for a generated rule — expected one of .ts, .js, .mjs (or .cjs with --cjs).`,
  };
}

/**
 * The .type() call's argument list. Split out from createRuleTemplate because
 * it has three distinct shapes (executable, reasoned, reasoned-tool-limitation)
 * that mirror the builder's own overloads — see rule-builder.ts.
 */
function formatTypeCall(meta: RuleMeta): string {
  const typeArgs = meta.type.map((t) => `'${t}'`).join(', ');

  if (!meta.impossibility) {
    return `.type(${typeArgs})`;
  }

  const { reason, note } = meta.impossibility;
  const noteArg = `'${note.replaceAll("'", "\\'")}'`;

  if (reason === 'tool-limitation') {
    return `.type(${typeArgs}, '${reason}', '${meta.impossibility.issue}', ${noteArg})`;
  }

  return `.type(${typeArgs}, '${reason}', ${noteArg})`;
}

export function createRuleTemplate(meta: RuleMeta, cjs: boolean): string {
  const importStatement = cjs
    ? "const { httpRule } = require('@thymian/core')"
    : "import { httpRule } from '@thymian/core'";

  let template = `${importStatement};${EOL}${EOL}`;
  template += `${cjs ? 'module.exports =' : 'export default'} httpRule('${meta.name}')${EOL}`;

  if (meta.severity) {
    template += `  .severity('${meta.severity}')${EOL}`;
  }

  if (meta.type.length > 0) {
    template += `  ${formatTypeCall(meta)}${EOL}`;
  }

  if (meta.url) {
    template += `  .url('${meta.url.replaceAll("'", "\\'")}')${EOL}`;
  }

  if (meta.description) {
    template += `  .description('${meta.description.replaceAll("'", "\\'")}')${EOL}`;
  }

  if (meta.summary && meta.summary !== meta.description) {
    template += `  .summary('${meta.summary.replaceAll("'", "\\'")}')${EOL}`;
  }

  if (meta.appliesTo && meta.appliesTo.length > 0) {
    template += `  .appliesTo(${meta.appliesTo.map((r) => `'${r}'`).join(', ')})${EOL}`;
  }

  if (!isInformational(meta.type)) {
    template += `  .rule((context, options, logger) => {${EOL}`;
    template += `    // Implement your rule logic here${EOL}`;
    template += `  })${EOL}`;
  }

  template += `  .done();${EOL}`;

  return template;
}

export default class GenerateRule extends ThymianBaseCommand<
  typeof GenerateRule
> {
  static override description =
    'Scaffold a new HTTP rule using the httpRule builder. Every input it asks for has a flag; with all of them, it asks nothing.';

  static override examples = [
    '<%= config.bin %> generate rule',
    '<%= config.bin %> generate rule --prefix my-org/',
    '<%= config.bin %> generate rule --cjs',
    '<%= config.bin %> generate rule --output src/rules/my-rule.rule.ts',
    '<%= config.bin %> generate rule --cjs --output src/rules/my-rule.rule.cjs',
    '<%= config.bin %> generate rule --name my-rule --severity error --type lint --output src/rules/my-rule.rule.ts --json',
    "<%= config.bin %> generate rule --name my-rule --severity hint --type informational --reason nothing-to-check --note 'A definition no message can violate.'",
  ];

  static override flags = {
    cjs: Flags.boolean({
      description:
        'Generate rule using CommonJS syntax. With --output, the file is written as .cjs.',
      default: false,
    }),
    prefix: Flags.string({
      description: 'Prefix for the rule name that is automatically prepended.',
      default: '',
    }),
    name: Flags.string({
      description:
        'Name of the rule, after --prefix. Without it, the command asks, and under --json fails.',
    }),
    severity: Flags.option({
      options: generatableSeverities,
      description:
        'Severity of the rule. Without it, the command asks, and under --json fails.',
    })(),
    type: Flags.option({
      options: RULE_TYPE_CHOICES.map(({ name }) => name),
      multiple: true,
      description:
        "Type of the rule; repeat it for several. 'informational' stands alone. Without it, the command asks, and under --json fails.",
    })(),
    reason: Flags.option({
      options: Object.keys(tier1ImpossibilityReasons) as WorldReason[],
      description:
        'Why an informational rule cannot be checked. Without it, an informational rule asks, and under --json fails. Only for an informational rule.',
    })(),
    issue: Flags.string({
      description:
        'Tracker issue for the tool-limitation reason, e.g. #123 or org/repo#123. Without it, that reason asks, and under --json fails. Only for that reason.',
    }),
    note: Flags.string({
      description:
        'The specific fact behind the reason of an informational rule. Without it, an informational rule asks, and under --json fails. Only for an informational rule.',
    }),
    url: Flags.string({
      description:
        "Reference URL for the rule. Without it, the command asks, and under --json leaves it out; --url '' leaves it out.",
    }),
    description: Flags.string({
      description:
        "Description of the rule. Without it, the command asks, and under --json leaves it out; --description '' leaves it out.",
    }),
    summary: Flags.string({
      description:
        "Summary of the rule. Without it, the command asks, and under --json leaves it out; --summary '' leaves it out.",
    }),
    'applies-to': Flags.string({
      multiple: true,
      description: `Communication participant the rule applies to; repeat it for several: ${httpParticipantRoles.join(', ')}. Without it, the command asks, and under --json leaves it out; --applies-to '' leaves it out.`,
      parse: async (value) => {
        if (
          value !== '' &&
          !httpParticipantRoles.includes(value as HttpParticipantRole)
        ) {
          throw new Error(
            `Expected --applies-to=${value} to be one of: ${httpParticipantRoles.join(', ')}, or ''.`,
          );
        }
        return value;
      },
    }),
    output: Flags.string({
      charAliases: ['o'],
      description:
        'Write the generated rule to a file instead of printing to stdout.',
    }),
    cwd: Flags.string({
      default: process.cwd(),
      description: 'Set current working directory.',
    }),
  };

  override async run(): Promise<GenerateRulePayload> {
    const flags = this.flags;
    const flagTypes = flags.type?.map(
      (name) => RULE_TYPE_CHOICES.find((choice) => choice.name === name)!.value,
    );

    if (flagTypes?.includes('informational') && flagTypes.length > 1) {
      this.error(INFORMATIONAL_ALONE, { exit: 2 });
    }

    this.refuseMissingInputs(flagTypes);

    /**
     * An optional input: its flag, else the prompt. Under `--json` nothing is
     * asked, so it takes the prompt's default and is left out.
     */
    const optional = async <T>(
      flag: T | undefined,
      prompt: () => Promise<T>,
      fallback: T,
    ): Promise<T> => flag ?? (this.jsonEnabled() ? fallback : await prompt());

    const name =
      flags.prefix +
      (flags.name ??
        (await input({ message: 'What is the name of your rule?' })));

    const severity =
      flags.severity ??
      (await select<(typeof generatableSeverities)[number]>({
        message: 'What is the severity of your rule?',
        choices: generatableSeverities.map((value) => ({ name: value, value })),
      }));

    const url = await optional(
      flags.url,
      () => input({ message: 'Reference URL (optional):', default: '' }),
      '',
    );

    const description = await optional(
      flags.description,
      () => input({ message: 'Description:', default: '' }),
      '',
    );

    const summary = await optional(
      flags.summary,
      () => input({ message: 'Summary:', default: '' }),
      '',
    );

    const ruleTypes =
      flagTypes ??
      (await checkbox<RuleType>({
        message: 'What are the types of your rule?',
        choices: RULE_TYPE_CHOICES.map(({ name, value }) => ({ name, value })),
        required: true,
        validate: (choices) =>
          choices.some((choice) => choice.value === 'informational') &&
          choices.length > 1
            ? INFORMATIONAL_ALONE
            : true,
      }));

    let impossibility: RuleMeta['impossibility'];

    if (!isInformational(ruleTypes)) {
      this.refuseInapplicable(
        ['reason', 'issue', 'note'],
        'an informational rule',
      );
    } else {
      const reason =
        flags.reason ??
        (await select<WorldReason>({
          message: 'Why is this rule informational?',
          choices: Object.entries(tier1ImpossibilityReasons).map(
            ([code, claim]) => ({
              name: `${code} — ${claim}`,
              value: code as WorldReason,
            }),
          ),
        }));

      if (reason === 'tool-limitation') {
        const issue =
          flags.issue ??
          (await input({
            message:
              'Tracker issue for this limitation (e.g. #123 or org/repo#123):',
          }));
        const note = flags.note ?? (await this.askNote());

        impossibility = {
          reason,
          issue: issue.trim() as IssueReference,
          note: note.trim(),
        };
      } else {
        this.refuseInapplicable(['issue'], 'the tool-limitation reason');
        const note = flags.note ?? (await this.askNote());

        impossibility = { reason, note: note.trim() };
      }
    }

    const appliesTo = (
      await optional(
        flags['applies-to'] as HttpParticipantRole[] | undefined,
        () =>
          checkbox<HttpParticipantRole>({
            message:
              'To which communication participants does this rule apply? (optional)',
            choices: httpParticipantRoles.map((r) => ({
              name: r
                .split(' ')
                .map(capitalizeFirstCharacter)
                .join(' ')
                .split('-')
                .map(capitalizeFirstCharacter)
                .join('-'),
              value: r,
            })),
          }),
        [],
      )
    ).filter((role) => role.length > 0);

    const ruleMeta: RuleMeta = {
      name,
      severity,
      type: ruleTypes,
      options: {} as JSONSchemaType<unknown>,
    };

    if (url) {
      ruleMeta.url = url.trim();
    }

    if (summary) {
      ruleMeta.summary = summary.trim();
    }

    if (description) {
      ruleMeta.description = description.trim();
    }

    if (appliesTo.length > 0) {
      ruleMeta.appliesTo = appliesTo;
    }

    if (impossibility) {
      ruleMeta.impossibility = impossibility;
    }

    const template = createRuleTemplate(ruleMeta, flags.cjs);
    const { options: _options, ...rule } = ruleMeta;
    const payload: GenerateRulePayload = {
      rule: { ...rule, severity, type: [...ruleTypes] },
      source: template,
    };

    if (!flags.output) {
      this.log(template);

      return payload;
    }

    const resolved = resolveRuleOutputPath(flags.output, flags.cjs);
    if (!resolved.ok) {
      this.error(resolved.reason, { exit: 1 });
    }
    const outputPath = join(flags.cwd, resolved.output);
    const existed = existsSync(outputPath);
    await writeFile(outputPath, template, { encoding: 'utf-8' });
    ux.stderr(
      wrap(
        `${ux.colorize('green', 'Rule written to')} ${relative(flags.cwd, outputPath)}`,
      ),
    );

    return {
      ...payload,
      ...(existed ? { changed: [outputPath] } : { wrote: [outputPath] }),
    };
  }

  /** A flag given for an input the rule does not have fails, not silently drops. */
  private refuseInapplicable(
    names: ('reason' | 'issue' | 'note')[],
    onlyFor: string,
  ): void {
    const given = names.filter((name) => this.flags[name] !== undefined);
    if (given.length > 0) {
      this.error(
        `${given.map((name) => `--${name}`).join(', ')} only ${given.length > 1 ? 'apply' : 'applies'} to ${onlyFor}.`,
        { exit: 2 },
      );
    }
  }

  private askNote(): Promise<string> {
    return input({ message: 'Note (the specific fact about this rule):' });
  }

  /**
   * Every required input a prompt would ask for and no flag supplies: under
   * `--json` it ends the run in one error naming all of their flags. Without
   * `--json` the prompts ask, as they always did. The optional inputs are not
   * missing: under `--json` they are left out.
   */
  private refuseMissingInputs(types: RuleType[] | undefined): void {
    if (!this.jsonEnabled()) {
      return;
    }

    const { flags } = this;
    const informational = isInformational(types);

    const missing = [
      {
        flag: '--name',
        suggestion: '--name <name>, the name of the rule',
        when: flags.name === undefined,
      },
      {
        flag: '--severity',
        suggestion: `--severity ${generatableSeverities.join('|')}`,
        when: flags.severity === undefined,
      },
      {
        flag: '--type',
        suggestion: `--type ${RULE_TYPE_CHOICES.map(({ name }) => name).join('|')}, repeated for several; with informational, also --reason and --note`,
        when: types === undefined,
      },
      {
        flag: '--reason',
        suggestion: `--reason ${Object.keys(tier1ImpossibilityReasons).join('|')}, why the informational rule cannot be checked; with tool-limitation, also --issue`,
        when: informational && flags.reason === undefined,
      },
      {
        flag: '--issue',
        suggestion:
          '--issue <reference>, the tracker issue of the limitation, e.g. #123',
        when:
          informational &&
          flags.reason === 'tool-limitation' &&
          flags.issue === undefined,
      },
      {
        flag: '--note',
        suggestion: '--note <text>, the specific fact behind the reason',
        when: informational && flags.note === undefined,
      },
    ].filter(({ when }) => when);

    if (missing.length === 0) {
      return;
    }

    throw new ThymianBaseError(
      `Missing ${missing.map(({ flag }) => flag).join(', ')}: under --json, the command asks nothing.`,
      {
        name: 'MissingInputError',
        suggestions: missing.map(({ suggestion }) => suggestion),
      },
    );
  }
}
