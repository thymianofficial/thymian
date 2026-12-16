import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  copyFixturesToTempDir,
  execThymian,
  execThymianResult,
  fixturesDir,
  useTempDir,
} from './helpers.js';

describe('thymian lint', () => {
  const getTempDir = useTempDir();

  it('should lint an API specification and report rule violations', () => {
    copyFixturesToTempDir(join(fixturesDir, 'static-lint'), getTempDir());

    const output = execThymian(['lint'], {
      cwd: getTempDir(),
      allowFailure: true,
    });

    expect(output).toContain('@thymian/plugin-http-linter');
    expect(output).toContain(
      'rfc9110/origin-server-with-clock-must-generate-date-for-2xx-3xx-4xx',
    );
    expect(output).toContain('Summary: 1 error, 0 warnings, 0 hints, 0 infos.');
  }, 90_000);

  it('should accept specification via --spec flag', () => {
    copyFixturesToTempDir(join(fixturesDir, 'static-lint'), getTempDir());

    const output = execThymian(
      ['lint', '--spec', 'openapi:test.openapi.yaml'],
      { cwd: getTempDir(), allowFailure: true },
    );

    expect(output).toContain('@thymian/plugin-http-linter');
    expect(output).toContain('Summary: 1 error, 0 warnings, 0 hints, 0 infos.');
  }, 90_000);

  it('should exit with non-zero code when findings are present', () => {
    copyFixturesToTempDir(join(fixturesDir, 'static-lint'), getTempDir());

    const { exitCode } = execThymianResult(['lint'], {
      cwd: getTempDir(),
    });

    expect(exitCode).not.toBe(0);
  }, 90_000);

  it('should print a clean summary and exit 0 for a clean specification', () => {
    copyFixturesToTempDir(join(fixturesDir, 'clean-lint'), getTempDir());

    const { stdout, exitCode } = execThymianResult(['lint'], {
      cwd: getTempDir(),
    });

    expect(exitCode).toBe(0);
    expect(stdout).toContain('@thymian/plugin-http-linter');
    expect(stdout).toContain(
      'Summary: 0 errors, 0 warnings, 0 hints, 0 infos.',
    );
  }, 90_000);

  it('should output rendered report text on stdout', () => {
    copyFixturesToTempDir(join(fixturesDir, 'static-lint'), getTempDir());

    const { stdout } = execThymianResult(['lint'], {
      cwd: getTempDir(),
    });

    expect(stdout).toContain('@thymian/plugin-http-linter');
    expect(stdout).toContain('Summary:');
    expect(stdout).toContain('error');
    expect(stdout).toContain('warnings');
    expect(stdout).toContain('hints');
  }, 90_000);

  it('should use summary wording with "warnings"', () => {
    copyFixturesToTempDir(join(fixturesDir, 'static-lint'), getTempDir());

    const { stdout } = execThymianResult(['lint'], {
      cwd: getTempDir(),
    });

    expect(stdout).toContain('warnings');
    expect(stdout).not.toContain('warn(s)');
  }, 90_000);

  it('should exit with code 2 for an invalid (unparseable) spec', () => {
    const tempDir = getTempDir();
    writeFileSync(
      join(tempDir, 'broken.yaml'),
      '{{not: valid yaml at all',
      'utf-8',
    );

    const { exitCode, stderr } = execThymianResult(
      ['lint', '--spec', 'openapi:broken.yaml'],
      { cwd: tempDir },
    );

    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/error/i);
  }, 90_000);

  it('should produce stable output structure across consecutive runs', () => {
    copyFixturesToTempDir(join(fixturesDir, 'static-lint'), getTempDir());

    const first = execThymianResult(['lint', '--suppress-feedback'], {
      cwd: getTempDir(),
    });
    const second = execThymianResult(['lint', '--suppress-feedback'], {
      cwd: getTempDir(),
    });

    const normalize = (value: string) =>
      value
        .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, '<timestamp>')
        // Real execution durations legitimately vary between runs.
        .replace(/\(\d+(?:\.\d+)?ms\)/g, '(<duration>)');

    expect(normalize(first.stdout)).toBe(normalize(second.stdout));
  }, 180_000);

  it('should accept --sort-reports-by and still render the report', () => {
    copyFixturesToTempDir(join(fixturesDir, 'static-lint'), getTempDir());

    const { stdout, exitCode } = execThymianResult(
      ['lint', '--sort-reports-by', 'severity'],
      { cwd: getTempDir() },
    );

    // Findings are present, so the exit code stays non-zero; the flag is
    // accepted and the report is grouped/rendered as usual.
    expect(exitCode).not.toBe(0);
    expect(stdout).toContain(
      'rfc9110/origin-server-with-clock-must-generate-date-for-2xx-3xx-4xx',
    );
    expect(stdout).toContain('Summary: 1 error, 0 warnings, 0 hints, 0 infos.');
  }, 90_000);

  it('should reject an invalid --sort-reports-by value listing the options', () => {
    copyFixturesToTempDir(join(fixturesDir, 'static-lint'), getTempDir());

    const { exitCode, stderr } = execThymianResult(
      ['lint', '--sort-reports-by', 'nonsense'],
      { cwd: getTempDir() },
    );

    expect(exitCode).toBe(2);
    expect(stderr).toContain('rule');
    expect(stderr).toContain('endpoint');
    expect(stderr).toContain('severity');
  }, 90_000);

  it('should separate report content (stdout) from operational messages (stderr)', () => {
    copyFixturesToTempDir(join(fixturesDir, 'static-lint'), getTempDir());

    const { stdout, stderr } = execThymianResult(['lint'], {
      cwd: getTempDir(),
    });

    expect(stdout).toContain('Summary:');
    expect(stdout).not.toMatch(/Configuration loaded/);
    expect(typeof stderr).toBe('string');
  }, 90_000);

  it('should give the same stdout and exit code with --no-guidance', () => {
    copyFixturesToTempDir(join(fixturesDir, 'static-lint'), getTempDir());

    const withGuidance = execThymianResult(['lint', '--suppress-feedback'], {
      cwd: getTempDir(),
    });
    const withoutGuidance = execThymianResult(
      ['lint', '--suppress-feedback', '--no-guidance'],
      { cwd: getTempDir() },
    );

    const normalize = (value: string) =>
      value
        .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, '<timestamp>')
        .replace(/\(\d+(?:\.\d+)?ms\)/g, '(<duration>)');

    expect(withGuidance.stderr).toContain('Next steps:');
    expect(withoutGuidance.stderr).not.toContain('Next steps:');
    expect(withoutGuidance.exitCode).toBe(withGuidance.exitCode);
    expect(normalize(withoutGuidance.stdout)).toBe(
      normalize(withGuidance.stdout),
    );
  }, 180_000);

  it('should print the feedback tip on stderr, after the error, on a failed run', () => {
    const tempDir = getTempDir();
    writeFileSync(
      join(tempDir, 'broken.yaml'),
      '{{not: valid yaml at all',
      'utf-8',
    );

    const { exitCode, stdout, stderr } = execThymianResult(
      ['lint', '--spec', 'openapi:broken.yaml'],
      { cwd: tempDir },
    );

    expect(exitCode).toBe(2);
    expect(stdout).not.toContain('thymian feedback');
    const lines = stderr.trimEnd().split('\n');
    expect(lines.at(-1)).toContain('thymian feedback');
    expect(stderr.indexOf('Error')).toBeGreaterThanOrEqual(0);
    expect(stderr.indexOf('Error')).toBeLessThan(
      stderr.indexOf('thymian feedback'),
    );
  }, 90_000);

  it('should print Next Steps on stderr after findings, and keep them out of stdout', () => {
    copyFixturesToTempDir(join(fixturesDir, 'static-lint'), getTempDir());

    const { stdout, stderr, exitCode } = execThymianResult(
      ['lint', '--suppress-feedback'],
      { cwd: getTempDir() },
    );

    expect(exitCode).toBe(1);
    expect(stderr).toContain(
      '\nNext steps:\n  thymian explain rule <rule-id> — see why a rule fired\n',
    );
    expect(stdout).toContain('Summary:');
    expect(stdout).not.toContain('Next steps:');
  }, 90_000);

  it('should point a clean lint to test and analyze', () => {
    copyFixturesToTempDir(join(fixturesDir, 'clean-lint'), getTempDir());

    const { stderr, exitCode } = execThymianResult(
      ['lint', '--suppress-feedback', '--traffic', 'har:traffic.har'],
      { cwd: getTempDir() },
    );

    expect(exitCode).toBe(0);
    expect(stderr).toContain(
      '\nNext steps:\n  thymian test --target-url <url>',
    );
    expect(stderr).toContain(
      '  thymian analyze --traffic har:traffic.har — evaluate recorded traffic',
    );
  }, 90_000);

  it('should print no Next Steps for a command that is not a Step', () => {
    copyFixturesToTempDir(join(fixturesDir, 'static-lint'), getTempDir());

    const { stderr, exitCode } = execThymianResult(
      ['config', 'show', '--suppress-feedback'],
      { cwd: getTempDir() },
    );

    expect(exitCode).toBe(0);
    expect(stderr).not.toContain('Next steps:');
  }, 90_000);

  it('should print what the terminal shows on stdout under --json and exit 1 on findings', () => {
    copyFixturesToTempDir(join(fixturesDir, 'static-lint'), getTempDir());

    const { stdout, stderr, exitCode } = execThymianResult(
      ['lint', '--json', '--suppress-feedback'],
      { cwd: getTempDir() },
    );

    expect(exitCode).toBe(1);
    const payload = JSON.parse(stdout);
    expect(payload.summary).toEqual({
      errors: 1,
      warnings: 0,
      hints: 0,
      infos: 0,
    });
    expect(payload.runs[0]).toMatchObject({
      tool: '@thymian/plugin-http-linter',
      executions: [
        {
          ruleId:
            'rfc9110/origin-server-with-clock-must-generate-date-for-2xx-3xx-4xx',
          severity: 'error',
          location: 'GET /api/hello -> 200 (*/*)',
        },
      ],
    });
    expect(payload).not.toHaveProperty('nextSteps');
    expect(stdout).not.toContain('Summary:');
    expect(stderr).not.toContain('Summary:');
    expect(stderr).toContain('Next steps:');
  }, 90_000);

  it('should print an empty result on stdout under --json and exit 0 on a clean run', () => {
    copyFixturesToTempDir(join(fixturesDir, 'clean-lint'), getTempDir());

    const { stdout, exitCode } = execThymianResult(['lint', '--json'], {
      cwd: getTempDir(),
    });

    expect(exitCode).toBe(0);
    const payload = JSON.parse(stdout);
    expect(payload.runs[0].tool).toBe('@thymian/plugin-http-linter');
    expect(payload.runs[0].executions).toEqual([]);
  }, 90_000);

  it('should print under --json the same bytes the json formatter writes as its Report File', () => {
    copyFixturesToTempDir(join(fixturesDir, 'static-lint'), getTempDir());

    const { stdout, exitCode } = execThymianResult(
      [
        'lint',
        '--json',
        '--suppress-feedback',
        '-o',
        '@thymian/plugin-reporter.formatters.json={}',
      ],
      { cwd: getTempDir() },
    );

    expect(exitCode).toBe(1);
    const reportsDir = join(getTempDir(), '.thymian', 'reports');
    const runDirectories = readdirSync(reportsDir);
    expect(runDirectories).toHaveLength(1);
    expect(
      readFileSync(
        join(reportsDir, runDirectories[0] ?? '', 'report.json'),
        'utf-8',
      ),
    ).toBe(stdout);
  }, 90_000);
});
