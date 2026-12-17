import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { execThymian, execThymianRaw, useTempDir } from './helpers.js';

describe('thymian generate config', () => {
  const getTempDir = useTempDir();

  it('should generate a config file from the given inputs', () => {
    const output = execThymian(
      [
        'generate',
        'config',
        '--for-spec',
        'openapi:petstore.yaml',
        '--for-traffic',
        'har:recording.har',
        '--for-report',
        'spectral:spectral-report.json',
      ],
      { cwd: getTempDir() },
    );

    expect(output).toMatch(/Configuration written to/);

    const configPath = join(getTempDir(), 'thymian.config.yaml');
    expect(existsSync(configPath)).toBe(true);

    // Read and verify the raw config content
    const rawContent = readFileSync(configPath, 'utf-8');
    expect(rawContent).toContain('# Traffic: har:recording.har');

    // Parse the YAML and verify config structure
    const config = parse(rawContent) as Record<string, unknown>;

    // Verify the inputs
    expect(config.specifications).toEqual([
      { type: 'openapi', location: 'petstore.yaml' },
    ]);
    expect(config.traffic).toEqual([
      { type: 'har', location: 'recording.har' },
    ]);
    expect(config.reports).toEqual([
      { type: 'spectral', location: 'spectral-report.json' },
    ]);

    // Verify default ruleSets and severity
    expect(config.ruleSets).toEqual([
      '@thymian/rules-rfc-9110',
      '@thymian/rules-api-description-validation',
    ]);
    expect(config.ruleSeverity).toBe('error');
    expect(config.rules).toEqual({});

    // Verify all default plugins are present
    const plugins = config.plugins as Record<string, unknown>;
    expect(plugins).toHaveProperty('@thymian/plugin-http-linter');
    expect(plugins).toHaveProperty('@thymian/plugin-openapi');
    expect(plugins).toHaveProperty('@thymian/plugin-request-dispatcher');
    expect(plugins).toHaveProperty('@thymian/plugin-sampler');
    expect(plugins).toHaveProperty('@thymian/plugin-reporter');
    expect(plugins).toHaveProperty('@thymian/plugin-http-tester');
    expect(plugins).toHaveProperty('@thymian/plugin-http-analyzer');

    expect(plugins['@thymian/plugin-reporter']).toEqual({
      options: { formatters: {} },
    });
  }, 90_000);

  it('should refuse to overwrite an existing config without --force', () => {
    const configPath = join(getTempDir(), 'thymian.config.yaml');
    writeFileSync(configPath, 'plugins: {}\n');
    const argv = ['generate', 'config', '--for-spec', 'openapi:petstore.yaml'];

    const refused = execThymianRaw(argv, {
      cwd: getTempDir(),
      allowFailure: true,
    });

    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain('--force');
    expect(readFileSync(configPath, 'utf-8')).toBe('plugins: {}\n');

    execThymian([...argv, '--force'], { cwd: getTempDir() });

    const config = parse(readFileSync(configPath, 'utf-8')) as Record<
      string,
      unknown
    >;
    expect(config.specifications).toEqual([
      { type: 'openapi', location: 'petstore.yaml' },
    ]);
  }, 90_000);
});
