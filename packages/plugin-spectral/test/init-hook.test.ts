import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type {
  Discovery,
  ThymianInitConfigureResult,
} from '@thymian/common-cli';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import hook from '../src/cli/init-hook.js';

const RULESET: Discovery = {
  plugin: '@thymian/plugin-spectral',
  kind: 'spectral-ruleset',
  location: '.spectral.yaml',
};

const SPEC: Discovery = {
  plugin: '@thymian/plugin-openapi',
  kind: 'openapi',
  location: 'api/petstore.yaml',
};

const INSTALL = {
  kind: 'command',
  command: 'npm install --save-dev @stoplight/spectral-cli',
  why: 'Spectral is not installed',
};

describe('init-hook', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'thymian-spectral-init-'));
    // An empty PATH, so a Spectral on the machine running the test is not found.
    vi.stubEnv('PATH', join(tempDir, 'no-bin'));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(tempDir, { recursive: true, force: true });
  });

  async function file(path: string, content = '') {
    await mkdir(dirname(join(tempDir, path)), { recursive: true });
    await writeFile(join(tempDir, path), content);
  }

  async function discover(): Promise<Discovery[]> {
    const { discover } = await hook();
    return discover!({ cwd: tempDir });
  }

  async function configure(
    discoveries: Discovery[],
    cwd = tempDir,
  ): Promise<ThymianInitConfigureResult> {
    const { configure } = await hook();
    return configure!({ cwd, interactive: false, discoveries });
  }

  describe('discover', () => {
    it('discovers a .spectral.yaml as a spectral-ruleset', async () => {
      await file('.spectral.yaml', 'extends: spectral:oas\n');

      expect(await discover()).toEqual([RULESET]);
    });

    it.each(['.spectral.yml', '.spectral.json', '.spectral.js'])(
      'discovers a %s, which Spectral reads as well',
      async (name) => {
        await file(name);

        expect(await discover()).toEqual([{ ...RULESET, location: name }]);
      },
    );

    it('discovers nothing without a ruleset in the working directory', async () => {
      await file('rules/.spectral.yaml');
      await file('spectral.yaml');

      expect(await discover()).toEqual([]);
    });
  });

  describe('configure', () => {
    it('adds the Spectral report entry and suggests the npx spectral lint command for the spec', async () => {
      const result = await configure([SPEC, RULESET]);

      expect(result).toEqual({
        pluginName: '@thymian/plugin-spectral',
        configuration: {},
        reports: [{ type: 'spectral', location: './spectral-report.json' }],
        suggestions: [
          INSTALL,
          {
            kind: 'command',
            command:
              'npx spectral lint api/petstore.yaml -f json -o ./spectral-report.json',
            why: 'produce the report the config reads',
          },
        ],
      });
    });

    it('lints every chosen spec in the one spectral lint command', async () => {
      const result = await configure([
        SPEC,
        { ...SPEC, location: 'orders.yaml' },
        RULESET,
      ]);

      expect(result.suggestions).toContainEqual({
        kind: 'command',
        command:
          'npx spectral lint api/petstore.yaml orders.yaml -f json -o ./spectral-report.json',
        why: 'produce the report the config reads',
      });
    });

    it('names a placeholder for the spec when no spec was chosen', async () => {
      const result = await configure([RULESET]);

      expect(result.suggestions).toContainEqual({
        kind: 'command',
        command: 'npx spectral lint <spec> -f json -o ./spectral-report.json',
        why: 'produce the report the config reads',
      });
    });

    it('adds nothing without a ruleset Discovery', async () => {
      expect(await configure([SPEC])).toEqual({
        pluginName: '@thymian/plugin-spectral',
        configuration: {},
        suggestions: [],
      });
    });

    describe('suggests no install when Spectral is installed', () => {
      it('in node_modules/.bin', async () => {
        await file('node_modules/.bin/spectral');

        expect(
          (await configure([SPEC, RULESET])).suggestions,
        ).not.toContainEqual(INSTALL);
      });

      it('in node_modules/.bin of a folder above, as in a monorepo package', async () => {
        await file('node_modules/.bin/spectral');

        const result = await configure(
          [SPEC, RULESET],
          join(tempDir, 'packages', 'api'),
        );

        expect(result.suggestions).not.toContainEqual(INSTALL);
      });

      it.each(['dependencies', 'devDependencies'])(
        'in the package.json %s',
        async (field) => {
          await file(
            'package.json',
            JSON.stringify({
              [field]: { '@stoplight/spectral-cli': '^6.0.0' },
            }),
          );

          expect(
            (await configure([SPEC, RULESET])).suggestions,
          ).not.toContainEqual(INSTALL);
        },
      );

      it('on PATH', async () => {
        const bin = join(tempDir, 'bin');
        const executable =
          process.platform === 'win32' ? 'spectral.cmd' : 'spectral';
        await file(join('bin', executable), '#!/bin/sh\n');
        await chmod(join(bin, executable), 0o755);
        vi.stubEnv('PATH', bin);

        expect(
          (await configure([SPEC, RULESET])).suggestions,
        ).not.toContainEqual(INSTALL);
      });
    });

    it('suggests the install when package.json names other packages only', async () => {
      await file(
        'package.json',
        JSON.stringify({ devDependencies: { vitest: '^3.0.0' } }),
      );

      expect((await configure([SPEC, RULESET])).suggestions).toContainEqual(
        INSTALL,
      );
    });
  });

  it('has no afterWrite phase', async () => {
    expect((await hook()).afterWrite).toBeUndefined();
  });
});
