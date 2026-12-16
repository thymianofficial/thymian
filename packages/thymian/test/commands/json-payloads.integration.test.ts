import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Command } from '@oclif/core';
import { captureOutput } from '@oclif/test';
import { ajv } from '@thymian/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.OCLIF_TEST_ROOT = join(import.meta.url, '../../..');

import ShowConfig from '../../src/commands/config/show.js';
import ExplainRule from '../../src/commands/explain/rule.js';
import ListPlugins from '../../src/commands/plugins/list.js';
import ListRules from '../../src/commands/rules/list.js';
import Validate from '../../src/commands/validate.js';
import { runNextStepsFromSource } from '../support/next-steps.js';
import { loadThymianOclifConfig } from '../support/oclif-config.js';

/**
 * `--json` on the read-only commands without a Report (ADR-0035): stdout holds
 * one top-level object that validates against the command's shipped JSON
 * Schema, and the exit code tells the outcome.
 */

const oclifConfig = await loadThymianOclifConfig();

const fixtures = fileURLToPath(
  new URL('../../../../e2e-tests/fixtures', import.meta.url),
);

let cwd: string;

beforeEach(() => {
  // Inside the package, so the fixtures' plugins resolve from its node_modules.
  cwd = mkdtempSync(
    join(fileURLToPath(new URL('.', import.meta.url)), 'tmp-json-payloads-'),
  );
  runNextStepsFromSource();
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(cwd, { recursive: true, force: true });
});

function useFixture(name: string): void {
  cpSync(join(fixtures, name), cwd, { recursive: true });
}

type Run = { stdout: string; stderr: string; exitCode: number };

/** Run a command in-process as the CLI does, with the exit code it ends with. */
async function run(command: typeof Command, argv: string[]): Promise<Run> {
  const previousExitCode = process.exitCode;
  process.exitCode = undefined;

  try {
    const { stdout, stderr, error } = await captureOutput(() =>
      command.run([...argv, '--cwd', cwd], oclifConfig),
    );

    return {
      stdout,
      stderr,
      exitCode:
        (error as { oclif?: { exit?: number } } | undefined)?.oclif?.exit ??
        Number(process.exitCode ?? 0),
    };
  } finally {
    process.exitCode = previousExitCode;
  }
}

/**
 * stdout as exactly one top-level object, printed the one way it is printed,
 * valid against the JSON Schema the package ships for the command.
 */
function payload<T = Record<string, unknown>>(
  stdout: string,
  schemaName: string,
): T {
  const document: unknown = JSON.parse(stdout);
  const schema: unknown = JSON.parse(
    readFileSync(
      new URL(`../../schemas/${schemaName}.schema.json`, import.meta.url),
      'utf-8',
    ),
  );

  expect(stdout).toBe(`${JSON.stringify(document, null, 2)}\n`);
  expect(document).toBeTypeOf('object');
  expect(Array.isArray(document)).toBe(false);
  expect(
    ajv.validate(schema as object, document),
    ajv.errorsText(ajv.errors),
  ).toBe(true);

  return document as T;
}

type RulesList = {
  rules: { name: string; severity: string; type: string[] }[];
  wrote?: string[];
};

describe('rules list --json', () => {
  const ruleSet = ['--rule-set', '@thymian/rules-rfc-9110'];

  it('prints the listed rules as data, sorted by name', async () => {
    const human = await run(ListRules, ruleSet);
    const { stdout, exitCode } = await run(ListRules, [...ruleSet, '--json']);

    expect(exitCode).toBe(0);
    const { rules } = payload<RulesList>(stdout, 'rules-list');
    expect(rules.length).toBeGreaterThan(0);
    expect(rules.map((r) => r.name)).toEqual(
      rules.map((r) => r.name).sort((a, b) => a.localeCompare(b)),
    );
    for (const rule of rules) {
      expect(human.stdout).toContain(rule.name);
    }
    expect(human.stdout).toContain(`${rules.length} rule(s) loaded.`);
  }, 60_000);

  it('still writes the --to-csv file, and lists it', async () => {
    const { stdout, stderr, exitCode } = await run(ListRules, [
      ...ruleSet,
      '--to-csv',
      'rules.csv',
      '--json',
    ]);

    expect(exitCode).toBe(0);
    const { rules, wrote } = payload<RulesList>(stdout, 'rules-list');
    const csv = join(cwd, 'rules.csv');
    expect(wrote).toEqual([csv]);
    expect(existsSync(csv)).toBe(true);
    expect(readFileSync(csv, 'utf-8').trim().split('\n')).toHaveLength(
      rules.length + 1,
    );
    expect(stderr).toContain(`Wrote ${csv}`);
  }, 60_000);

  it('prints an empty list when no rule is loaded', async () => {
    writeFileSync(
      join(cwd, 'thymian.config.yaml'),
      'ruleSets: []\nplugins: {}\n',
    );

    const { stdout, exitCode } = await run(ListRules, ['--json']);

    expect(exitCode).toBe(0);
    expect(payload<RulesList>(stdout, 'rules-list')).toEqual({ rules: [] });
  }, 60_000);

  it('prints the same document with --no-guidance', async () => {
    const withGuidance = await run(ListRules, [...ruleSet, '--json']);
    const without = await run(ListRules, [
      ...ruleSet,
      '--json',
      '--no-guidance',
    ]);

    expect(without.stdout).toBe(withGuidance.stdout);
  }, 60_000);
});

describe('explain rule --json', () => {
  it('prints the fields the human output shows', async () => {
    const list = await run(ListRules, [
      '--rule-set',
      '@thymian/rules-rfc-9110',
      '--json',
    ]);
    const [first] = payload<RulesList>(list.stdout, 'rules-list').rules;
    const name = first?.name ?? '';

    const human = await run(ExplainRule, [
      name,
      '--rule-set',
      '@thymian/rules-rfc-9110',
    ]);
    const { stdout, exitCode } = await run(ExplainRule, [
      name,
      '--rule-set',
      '@thymian/rules-rfc-9110',
      '--json',
    ]);

    expect(exitCode).toBe(0);
    const { rule } = payload<{ rule: Record<string, unknown> }>(
      stdout,
      'explain-rule',
    );
    expect(rule.name).toBe(name);
    expect(rule.severity).toBe(first?.severity);
    for (const [field, value] of Object.entries(rule)) {
      if (field === 'severity' || field === 'appliesTo') {
        continue;
      }
      expect(human.stdout).toContain(value);
    }
  }, 60_000);

  it('prints the Error Document for an unknown rule', async () => {
    const { stdout, exitCode } = await run(ExplainRule, [
      'rfc9110/no-such-rule',
      '--rule-set',
      '@thymian/rules-rfc-9110',
      '--json',
    ]);

    expect(exitCode).toBe(2);
    expect(JSON.parse(stdout)).toEqual({
      error: expect.objectContaining({
        message: expect.stringContaining('rfc9110/no-such-rule'),
      }),
    });
  }, 60_000);
});

describe('plugins list --json', () => {
  it('prints the registered plugins by name', async () => {
    useFixture('static-lint');

    const human = await run(ListPlugins, []);
    const { stdout, exitCode } = await run(ListPlugins, ['--json']);

    expect(exitCode).toBe(0);
    const { plugins } = payload<{ plugins: { name: string }[] }>(
      stdout,
      'plugins-list',
    );
    expect(plugins.map((p) => p.name)).toEqual(
      expect.arrayContaining([
        '@thymian/plugin-http-linter',
        '@thymian/plugin-openapi',
        '@thymian/plugin-reporter',
      ]),
    );
    for (const { name } of plugins) {
      expect(human.stdout).toContain(name);
    }
  }, 60_000);
});

describe('config show --json', () => {
  it('prints the resolved configuration', async () => {
    useFixture('static-lint');

    const { stdout, exitCode } = await run(ShowConfig, ['--json']);

    expect(exitCode).toBe(0);
    const { config } = payload<{ config: Record<string, unknown> }>(
      stdout,
      'config-show',
    );
    expect(config.specifications).toEqual([
      { type: 'openapi', location: 'test.openapi.yaml' },
    ]);
    expect(config.plugins).toHaveProperty('@thymian/plugin-reporter');
  }, 60_000);

  it('prints JSON, not YAML, when --yaml is passed too', async () => {
    useFixture('static-lint');

    const { stdout, exitCode } = await run(ShowConfig, ['--yaml', '--json']);

    expect(exitCode).toBe(0);
    payload(stdout, 'config-show');
  }, 60_000);
});

type ValidateDocument = {
  specifications: {
    location: string;
    status: string;
    issues: { message: string; path?: string }[];
  }[];
};

describe('validate --json', () => {
  it('prints each specification with its status and exits 0 when all are valid', async () => {
    useFixture('clean-lint');

    const { stdout, exitCode } = await run(Validate, [
      '--spec',
      'openapi:test.openapi.yaml',
      '--json',
    ]);

    expect(exitCode).toBe(0);
    expect(
      payload<ValidateDocument>(stdout, 'validate').specifications,
    ).toEqual([
      { location: 'test.openapi.yaml', status: 'success', issues: [] },
    ]);
  }, 60_000);

  it('prints the issues and exits 1 when a specification is invalid', async () => {
    writeFileSync(
      join(cwd, 'broken.yaml'),
      ['openapi: 3.1.0', 'info:', '  version: 1.0.0', 'paths: {}'].join('\n'),
    );

    const human = await run(Validate, ['--spec', 'openapi:broken.yaml']);
    const { stdout, exitCode } = await run(Validate, [
      '--spec',
      'openapi:broken.yaml',
      '--json',
    ]);

    expect(exitCode).toBe(1);
    const [spec] = payload<ValidateDocument>(stdout, 'validate').specifications;
    expect(spec).toMatchObject({ location: 'broken.yaml', status: 'failed' });
    expect(spec?.issues.length).toBeGreaterThan(0);
    for (const issue of spec?.issues ?? []) {
      expect(human.stdout).toContain(issue.message);
    }
  }, 60_000);

  it('prints the Error Document when a specification could not be validated', async () => {
    writeFileSync(
      join(cwd, 'asyncapi.yaml'),
      ['asyncapi: 3.0.0', 'info:', '  title: Test', '  version: 1.0.0'].join(
        '\n',
      ),
    );

    const { stdout, exitCode } = await run(Validate, [
      '--spec',
      'asyncapi:asyncapi.yaml',
      '--json',
    ]);

    expect(exitCode).toBe(2);
    expect(JSON.parse(stdout)).toEqual({
      error: {
        name: 'SpecificationValidationError',
        message: '1 of 1 specifications could not be validated: asyncapi.yaml.',
      },
    });
  }, 60_000);
});
