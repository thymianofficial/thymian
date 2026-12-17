import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { execThymianResult, useTempDir } from './helpers.js';

describe('thymian next', () => {
  const getTempDir = useTempDir();

  it('lists the setup suggestion in a fresh project', () => {
    const { stdout, exitCode } = execThymianResult(['next'], {
      cwd: getTempDir(),
    });

    expect(exitCode).toBe(0);
    expect(stdout).toContain(
      'Set up\n  thymian generate config — write a configuration',
    );
  }, 90_000);

  it('prints the same list as one JSON document under --json', () => {
    const { stdout, exitCode } = execThymianResult(['next', '--json'], {
      cwd: getTempDir(),
    });

    expect(exitCode).toBe(0);
    expect(JSON.parse(stdout).steps).toContainEqual({
      phase: 'set-up',
      kind: 'command',
      command: 'thymian generate config',
      why: 'write a configuration',
    });
  }, 90_000);

  // The CLI reads the config for its plugins before any command runs.
  it('still answers in a project whose config does not load', () => {
    writeFileSync(join(getTempDir(), 'thymian.config.yaml'), 'autoload: 42\n');

    const { stdout, exitCode } = execThymianResult(['next'], {
      cwd: getTempDir(),
    });

    expect(exitCode).toBe(0);
    expect(stdout).toContain(
      'thymian validate — check that the API description is valid',
    );
  }, 90_000);
});
