import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { captureOutput } from '@oclif/test';
import { ajv } from '@thymian/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Info from '../src/cli/commands/openapi/info.js';
import Load from '../src/cli/commands/openapi/load.js';

// `@thymian/plugin-openapi`'s own `package.json` carries an `oclif` field, so
// it stands in for the CLI root.
process.env.OCLIF_TEST_ROOT = fileURLToPath(new URL('..', import.meta.url));

// Each run pays oclif's cold config load, which exceeds vitest's 5 s default
// on the Windows runner.
vi.setConfig({ testTimeout: 20_000 });

/**
 * `--json` on the `openapi` commands (ADR-0035): stdout holds one top-level
 * object, valid against the JSON Schema the package ships for the command.
 */

const OPENAPI = `openapi: 3.1.0
info:
  title: Pets
  version: 1.2.3
servers:
  - url: http://localhost:8080
paths:
  /pets:
    get:
      responses:
        '200':
          description: OK
`;

let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'thymian-openapi-json-'));
  writeFileSync(join(cwd, 'openapi.yaml'), OPENAPI);
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

async function run(
  command: 'info' | 'load',
  argv: string[],
): Promise<{ stdout: string; exitCode: number }> {
  const previousExitCode = process.exitCode;
  process.exitCode = undefined;

  try {
    const args = [...argv, '--cwd', cwd, '--no-autoload'];
    const { stdout, error } = await captureOutput(() =>
      command === 'info' ? Info.run(args) : Load.run(args),
    );

    return {
      stdout,
      exitCode:
        (error as { oclif?: { exit?: number } } | undefined)?.oclif?.exit ??
        Number(process.exitCode ?? 0),
    };
  } finally {
    process.exitCode = previousExitCode;
  }
}

/** stdout as exactly one object, valid against the shipped JSON Schema. */
function payload<T>(stdout: string, schemaName: string): T {
  const document: unknown = JSON.parse(stdout);
  const schema: unknown = JSON.parse(
    readFileSync(
      new URL(`../schemas/${schemaName}.schema.json`, import.meta.url),
      'utf-8',
    ),
  );

  expect(stdout).toBe(`${JSON.stringify(document, null, 2)}\n`);
  expect(Array.isArray(document)).toBe(false);
  expect(
    ajv.validate(schema as object, document),
    ajv.errorsText(ajv.errors),
  ).toBe(true);

  return document as T;
}

describe('openapi info --json', () => {
  it('prints the versions and the title the human output shows', async () => {
    const human = await run('info', ['openapi.yaml']);
    const { stdout, exitCode } = await run('info', ['openapi.yaml', '--json']);

    expect(exitCode).toBe(0);
    expect(payload(stdout, 'openapi-info')).toEqual({
      openapiVersion: '3.1',
      info: { title: 'Pets', version: '1.2.3' },
    });
    expect(human.stdout).toBe(
      'OpenAPI version: 3.1\nAPI Title: Pets\nAPI Version: 1.2.3\n',
    );
  });

  it('prints the Error Document for an invalid document', async () => {
    writeFileSync(
      join(cwd, 'openapi.yaml'),
      'openapi: 3.0.3\ninfo:\n  version: 1.0.0\npaths: {}\n',
    );

    const { stdout, exitCode } = await run('info', ['openapi.yaml', '--json']);

    expect(exitCode).toBe(2);
    expect(JSON.parse(stdout)).toEqual({
      error: expect.objectContaining({
        name: 'InvalidOpenAPIDocumentError',
        ref: 'https://thymian.dev/references/errors/invalid-openapi-document-error/',
      }),
    });
  });
});

describe('openapi load --json', () => {
  it('prints the converted format, the one the human output prints', async () => {
    const human = await run('load', ['openapi.yaml']);
    const { stdout, exitCode } = await run('load', ['openapi.yaml', '--json']);

    expect(exitCode).toBe(0);
    const { format } = payload<{ format: { nodes: unknown[] } }>(
      stdout,
      'openapi-load',
    );
    expect(format.nodes.length).toBeGreaterThan(0);
    expect(format).toEqual(JSON.parse(human.stdout));
  });
});
