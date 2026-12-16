import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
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
 * `--json` on the Report-producing commands (ADR-0035): stdout holds the bare
 * Report, exactly one, and the exit code tells the outcome — `0` clean, `1`
 * findings, `2` the Error Document.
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

function reportFiles(): string[] {
  const reportsDir = join(cwd, '.thymian', 'reports');

  return existsSync(reportsDir)
    ? readdirSync(reportsDir, { recursive: true, encoding: 'utf-8' })
    : [];
}

describe('lint --json', () => {
  it('prints the bare Report and exits 1 on findings', async () => {
    useFixture('static-lint');

    const { stdout, stderr, exitCode } = await runJson(Lint, []);

    expect(exitCode).toBe(1);
    oneReport(stdout);
    expect(stdout).not.toContain('Summary:');
    expect(stderr).not.toContain('Summary:');
    expect(stderr).toContain('\nNext steps:\n');
    // The configured markdown formatter still writes its Report File.
    expect(reportFiles()).toContainEqual(expect.stringMatching(/report\.md$/));
  }, 60_000);

  it('prints the bare Report and exits 0 on a clean run', async () => {
    useFixture('clean-lint');

    const { stdout, stderr, exitCode } = await runJson(Lint, []);

    expect(exitCode).toBe(0);
    oneReport(stdout);
    expect(stderr).not.toContain('Summary:');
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

describe('report merge --json', () => {
  it('takes the output of lint --json as input and prints the merged Report', async () => {
    useFixture('static-lint');
    const lint = await runJson(Lint, []);
    writeFileSync(join(cwd, 'lint.json'), lint.stdout);

    const { stdout, exitCode } = await runJson(ReportMerge, [
      '--report',
      'thymian:lint.json',
    ]);

    expect(exitCode).toBe(1);
    expect(oneReport(stdout).runs).toEqual(
      (JSON.parse(lint.stdout) as { runs: unknown[] }).runs,
    );
  }, 60_000);

  it('exits 0 on a clean merged Report', async () => {
    useFixture('clean-lint');
    const lint = await runJson(Lint, []);
    writeFileSync(join(cwd, 'lint.json'), lint.stdout);

    const { stdout, exitCode } = await runJson(ReportMerge, [
      '--report',
      'thymian:lint.json',
    ]);

    expect(exitCode).toBe(0);
    oneReport(stdout);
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
  it('prints the bare Report and exits 1 on findings', async () => {
    useFixture('analyze');

    const { stdout, stderr, exitCode } = await runJson(Analyze, []);

    expect(exitCode).toBe(1);
    oneReport(stdout);
    expect(stderr).not.toContain('Summary:');
    expect(stderr).toContain('\nNext steps:\n');
  }, 60_000);

  it('prints the bare Report and exits 0 on clean traffic', async () => {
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
    oneReport(stdout);
  }, 60_000);
});

describe('test --json', () => {
  let server: Server;

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it('prints the bare Report and exits 0 on a clean run', async () => {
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
    oneReport(stdout);
    expect(stderr).not.toContain('Summary:');
  }, 60_000);
});
