import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Command } from '@oclif/core';
import { captureOutput } from '@oclif/test';
import { ajv, reportSchema } from '@thymian/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.OCLIF_TEST_ROOT = join(import.meta.url, '../../..');

import Analyze from '../../src/commands/analyze.js';
import Lint from '../../src/commands/lint.js';
import ReportConvert from '../../src/commands/report/convert.js';
import ReportMerge from '../../src/commands/report/merge.js';
import Test from '../../src/commands/test.js';
import { runNextStepsFromSource } from '../support/next-steps.js';
import { loadThymianOclifConfig } from '../support/oclif-config.js';

/**
 * `--json` on the Report-producing commands (ADR-0035 §2): `lint`, `test` and
 * `analyze` print what the terminal shows, as a payload; `report convert` and
 * `report merge` print the bare Report. Exactly one document, and the exit
 * code tells the outcome — `0` clean, `1` findings, `2` the Error Document.
 */

// With the package's own commands, so the Next Steps to them stay.
const oclifConfig = await loadThymianOclifConfig();

const fixtures = fileURLToPath(
  new URL('../../../../e2e-tests/fixtures', import.meta.url),
);

let cwd: string;

beforeEach(() => {
  // Inside the package, so the fixtures' plugins resolve from its node_modules.
  cwd = mkdtempSync(
    join(fileURLToPath(new URL('.', import.meta.url)), 'tmp-json-report-'),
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

/** Run a command under `--json` as the CLI does, with the exit code it ends with. */
async function runJson(
  command: typeof Command,
  argv: string[],
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const previousExitCode = process.exitCode;
  process.exitCode = undefined;

  try {
    const { stdout, stderr, error } = await captureOutput(() =>
      command.run([...argv, '--json', '--cwd', cwd], oclifConfig),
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

/** stdout as exactly one bare Report, printed the one way it is printed. */
function oneReport(stdout: string): Record<string, unknown> {
  const report = JSON.parse(stdout) as Record<string, unknown>;

  expect(stdout).toBe(`${JSON.stringify(report, null, 2)}\n`);
  expect(Array.isArray(report)).toBe(false);
  expect(ajv.validate(reportSchema, report), ajv.errorsText()).toBe(true);
  for (const cliField of ['outcome', 'nextSteps', 'exitCode']) {
    expect(report).not.toHaveProperty(cliField);
  }

  return report;
}

type RunResult = {
  summary: { errors: number; warnings: number; hints: number; infos: number };
  runs: {
    tool: string;
    runType: string;
    executions: Record<string, unknown>[];
  }[];
};

/**
 * stdout as exactly one payload of what the terminal shows, printed the one
 * way it is printed, valid against the JSON Schema the package ships.
 */
function oneRunResult(
  stdout: string,
  command: 'lint' | 'test' | 'analyze',
): RunResult {
  const document: unknown = JSON.parse(stdout);
  const schema: unknown = JSON.parse(
    readFileSync(
      new URL(`../../schemas/${command}.schema.json`, import.meta.url),
      'utf-8',
    ),
  );

  expect(stdout).toBe(`${JSON.stringify(document, null, 2)}\n`);
  expect(
    ajv.validate(schema as object, document),
    ajv.errorsText(ajv.errors),
  ).toBe(true);
  // Not the Report: none of its own fields.
  for (const reportField of ['reportId', 'createdAt', 'thymianFormat']) {
    expect(document).not.toHaveProperty(reportField);
  }

  return document as RunResult;
}

function reportFiles(): string[] {
  const reportsDir = join(cwd, '.thymian', 'reports');

  return existsSync(reportsDir)
    ? readdirSync(reportsDir, { recursive: true, encoding: 'utf-8' })
    : [];
}

describe('lint --json', () => {
  it('prints what the terminal shows and exits 1 on findings', async () => {
    useFixture('static-lint');

    const { stdout, stderr, exitCode } = await runJson(Lint, []);

    expect(exitCode).toBe(1);
    expect(oneRunResult(stdout, 'lint')).toEqual({
      summary: { errors: 1, warnings: 0, hints: 0, infos: 0 },
      runs: [
        {
          tool: '@thymian/plugin-http-linter',
          runType: 'lint',
          executions: [
            {
              ruleId:
                'rfc9110/origin-server-with-clock-must-generate-date-for-2xx-3xx-4xx',
              status: 'failed',
              severity: 'error',
              message:
                'Origin servers with a clock MUST generate Date header in 2xx, 3xx, and 4xx responses.',
              location: 'GET /api/hello -> 200 (*/*)',
              findings: [],
            },
          ],
        },
      ],
    });
    expect(stdout).not.toContain('Summary:');
    expect(stderr).not.toContain('Summary:');
    expect(stderr).toContain('\nNext steps:\n');
    // The configured markdown formatter still writes its Report File.
    expect(reportFiles()).toContainEqual(expect.stringMatching(/report\.md$/));
  }, 60_000);

  it('prints an empty result and exits 0 on a clean run', async () => {
    useFixture('clean-lint');

    const { stdout, stderr, exitCode } = await runJson(Lint, []);

    expect(exitCode).toBe(0);
    const result = oneRunResult(stdout, 'lint');
    expect(result.summary).toEqual({
      errors: 0,
      warnings: 0,
      hints: 0,
      infos: 0,
    });
    expect(result.runs.flatMap((run) => run.executions)).toEqual([]);
    expect(stderr).not.toContain('Summary:');
  }, 60_000);

  it('prints the same bytes the json formatter writes as its Report File', async () => {
    useFixture('static-lint');

    const { stdout } = await runJson(Lint, [
      '-o',
      '@thymian/plugin-reporter.formatters.json={}',
    ]);

    const jsonFiles = reportFiles().filter((file) =>
      file.endsWith('report.json'),
    );
    expect(jsonFiles).toHaveLength(1);
    expect(
      readFileSync(
        join(cwd, '.thymian', 'reports', jsonFiles[0] ?? ''),
        'utf-8',
      ),
    ).toBe(stdout);
  }, 60_000);

  it('prints only the Error Document when the run ends in an error', async () => {
    writeFileSync(join(cwd, 'broken.yaml'), '{{not: valid yaml at all');

    const { stdout, exitCode } = await runJson(Lint, [
      '--spec',
      'openapi:broken.yaml',
    ]);

    expect(exitCode).toBe(2);
    expect(Object.keys(JSON.parse(stdout))).toEqual(['error']);
  }, 60_000);
});

/** Run lint with the json formatter on; the path of its Report File, relative to cwd. */
async function lintReportFile(): Promise<string> {
  await runJson(Lint, [
    '--option',
    '@thymian/plugin-reporter.formatters.json={}',
  ]);
  const file = reportFiles().find((path) => path.endsWith('report.json'));
  expect(file).toBeDefined();

  return join('.thymian', 'reports', file as string);
}

/** A json Report File holds one Report, bare or in the legacy array. */
function reportOf(content: string): { runs: unknown[] } {
  const parsed = JSON.parse(content) as
    { runs: unknown[] } | { runs: unknown[] }[];

  return Array.isArray(parsed) ? (parsed[0] as { runs: unknown[] }) : parsed;
}

describe('report merge --json', () => {
  it("takes lint's json Report File as input and prints the merged Report", async () => {
    useFixture('static-lint');
    const lintReport = await lintReportFile();

    const { stdout, exitCode } = await runJson(ReportMerge, [
      '--report',
      `thymian:${lintReport}`,
    ]);

    expect(exitCode).toBe(1);
    expect(oneReport(stdout).runs).toEqual(
      reportOf(readFileSync(join(cwd, lintReport), 'utf-8')).runs,
    );
  }, 60_000);

  it('exits 0 on a clean merged Report', async () => {
    useFixture('clean-lint');
    const lintReport = await lintReportFile();

    const { stdout, exitCode } = await runJson(ReportMerge, [
      '--report',
      `thymian:${lintReport}`,
    ]);

    expect(exitCode).toBe(0);
    oneReport(stdout);
  }, 60_000);
});

/**
 * The `thymian:` input reads the bare Report the json formatter writes now and
 * the `[Report]` array it wrote before, permanently and without a warning.
 */
describe.each([
  ['report merge', ReportMerge],
  ['report convert', ReportConvert],
])('%s --json with a thymian: input', (_, command) => {
  async function lintReport(): Promise<string> {
    useFixture('static-lint');

    return (await runJson(Lint, [])).stdout;
  }

  it('reads a bare Report file', async () => {
    const report = await lintReport();
    writeFileSync(join(cwd, 'bare.json'), report);

    const { stdout, stderr, exitCode } = await runJson(command, [
      '--report',
      'thymian:bare.json',
    ]);

    expect(exitCode).toBe(1);
    expect(oneReport(stdout).runs).toEqual(
      (JSON.parse(report) as { runs: unknown[] }).runs,
    );
    expect(stderr).not.toContain('WARN');
  }, 60_000);

  it('reads a legacy [Report] file, without a warning', async () => {
    const report = await lintReport();
    writeFileSync(
      join(cwd, 'legacy.json'),
      JSON.stringify([JSON.parse(report)]),
    );

    const { stdout, stderr, exitCode } = await runJson(command, [
      '--report',
      'thymian:legacy.json',
    ]);

    expect(exitCode).toBe(1);
    expect(oneReport(stdout).runs).toEqual(
      (JSON.parse(report) as { runs: unknown[] }).runs,
    );
    expect(stderr).not.toContain('WARN');
  }, 60_000);
});

describe('report convert --json', () => {
  it('prints the converted Report and exits 1 on findings', async () => {
    useFixture('report-convert');

    const { stdout, stderr, exitCode } = await runJson(ReportConvert, []);

    expect(exitCode).toBe(1);
    oneReport(stdout);
    expect(stderr).not.toContain('Summary:');
  }, 60_000);

  it('prints the converted Report and exits 0 on a clean run', async () => {
    useFixture('report-convert');

    const { stdout, exitCode } = await runJson(ReportConvert, [
      '--report',
      'spectral:spectral-clean.json',
    ]);

    expect(exitCode).toBe(0);
    oneReport(stdout);
  }, 60_000);

  it('prints only the Error Document when an input is unclaimed after the conversion ran', async () => {
    useFixture('report-convert');

    const { stdout, exitCode } = await runJson(ReportConvert, [
      '--report',
      'spectral:spectral-findings.json',
      '--report',
      'unknown:other.json',
    ]);

    expect(exitCode).toBe(2);
    expect(Object.keys(JSON.parse(stdout))).toEqual(['error']);
  }, 60_000);
});

describe('analyze --json', () => {
  it('prints what the terminal shows and exits 1 on findings', async () => {
    useFixture('analyze');

    const { stdout, stderr, exitCode } = await runJson(Analyze, []);

    expect(exitCode).toBe(1);
    const result = oneRunResult(stdout, 'analyze');
    const executions = result.runs.flatMap((run) => run.executions);
    expect(result.runs.map((run) => run.runType)).toContain('analyze');
    expect(executions.length).toBeGreaterThan(0);
    for (const execution of executions) {
      expect(['failed', 'skipped']).toContain(execution.status);
      expect(execution.location).toEqual(expect.any(String));
    }
    expect(result.summary.errors).toBe(
      executions.filter((execution) => execution.severity === 'error').length,
    );
    expect(stderr).not.toContain('Summary:');
    expect(stderr).toContain('\nNext steps:\n');
  }, 60_000);

  it('prints an empty result and exits 0 on clean traffic', async () => {
    useFixture('analyze');
    writeFileSync(
      join(cwd, 'thymian.config.yaml'),
      [
        'traffic:',
        '  - type: fixture',
        '    location: static',
        'ruleSets:',
        "  - '@thymian/rules-rfc-9110'",
        'plugins:',
        "  '@thymian/plugin-http-analyzer': {}",
        "  '@thymian/e2e-clean-traffic-loader':",
        '    path: ./clean-traffic-loader-plugin.mjs',
      ].join('\n'),
    );

    const { stdout, exitCode } = await runJson(Analyze, []);

    expect(exitCode).toBe(0);
    expect(
      oneRunResult(stdout, 'analyze').runs.flatMap((run) => run.executions),
    ).toEqual([]);
  }, 60_000);
});

describe('test --json', () => {
  let server: Server;

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it('lists the skipped test cases and exits 0 when nothing failed', async () => {
    useFixture('dynamic-test');
    server = createServer((req, res) => {
      const name = new URL(req.url ?? '/', 'http://localhost').searchParams.get(
        'name',
      );
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ content: `Hello ${name}` }));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    const { stdout, stderr, exitCode } = await runJson(Test, [
      '--target-url',
      `http://127.0.0.1:${port}`,
    ]);

    expect(exitCode).toBe(0);
    const result = oneRunResult(stdout, 'test');
    expect(result.runs.map((run) => run.runType)).toEqual(['test']);
    expect(result.summary).toEqual({
      errors: 0,
      warnings: 0,
      hints: 0,
      infos: 0,
    });
    // Nothing failed; the terminal still lists the skipped test cases.
    const executions = result.runs.flatMap((run) => run.executions);
    expect(executions.length).toBeGreaterThan(0);
    for (const execution of executions) {
      expect(execution).toMatchObject({
        status: 'skipped',
        name: 'GET /api/hello -> 200 (application/json)',
        message: expect.any(String),
        findings: [],
      });
      expect(execution).not.toHaveProperty('severity');
    }
    expect(stderr).not.toContain('Summary:');
  }, 60_000);
});
