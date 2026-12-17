import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import hook from '../src/cli/spec-search-hook.js';
import { openApiPlugin } from '../src/index.js';

describe('spec-search-hook', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'thymian-hook-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('should return discovered specification files as SpecificationInput[]', async () => {
    await writeFile(
      join(tempDir, 'openapi.yaml'),
      'openapi: 3.0.0\ninfo:\n  title: Test\n  version: 1.0.0\npaths: {}\n',
    );

    const result = await hook({ cwd: tempDir });

    expect(result).toEqual({
      pluginName: openApiPlugin.name,
      specifications: [{ type: 'openapi', location: 'openapi.yaml' }],
    });
  });

  it('should return empty specifications when no files found', async () => {
    const result = await hook({ cwd: tempDir });

    expect(result).toEqual({
      pluginName: openApiPlugin.name,
      specifications: [],
    });
  });

  it('should return the openapi plugin name', async () => {
    const result = await hook({ cwd: tempDir });

    expect(result.pluginName).toBe('@thymian/plugin-openapi');
  });

  describe("ignores what is not the project's own", () => {
    const spec =
      'openapi: 3.0.0\ninfo:\n  title: Test\n  version: 1.0.0\npaths: {}\n';

    async function file(path: string, content = spec) {
      await mkdir(dirname(join(tempDir, path)), { recursive: true });
      await writeFile(join(tempDir, path), content);
    }

    async function locations() {
      const result = await hook({ cwd: tempDir });

      return result.specifications.map((s) => s.location);
    }

    it('skips specs inside node_modules, at any depth', async () => {
      await file('api/openapi.yaml');
      await file('node_modules/some-dep/openapi.yaml');
      await file(
        'packages/app/node_modules/other-dep/spec.json',
        '{\n  "openapi": "3.1.0"\n}',
      );

      expect(await locations()).toEqual(['api/openapi.yaml']);
    });

    it('skips specs inside .git', async () => {
      await file('openapi.yaml');
      await file('.git/refs/openapi.yaml');

      expect(await locations()).toEqual(['openapi.yaml']);
    });

    it('skips hidden folders such as .github', async () => {
      await file('openapi.yaml');
      await file('.github/workflows/openapi.yml');

      expect(await locations()).toEqual(['openapi.yaml']);
    });

    it.skipIf(process.platform === 'win32')(
      'follows a symlinked spec file',
      async () => {
        await file('shared/openapi.yaml');
        await mkdir(join(tempDir, 'api'));
        await symlink(
          join(tempDir, 'shared', 'openapi.yaml'),
          join(tempDir, 'api', 'linked.yaml'),
        );

        expect(await locations()).toEqual([
          'api/linked.yaml',
          'shared/openapi.yaml',
        ]);
      },
    );

    it('skips folders and files the root .gitignore excludes', async () => {
      await file('openapi.yaml');
      await file('.gitignore', '# build output\ndist/\n*.generated.yaml\n');
      await file('dist/openapi.yaml');
      await file('api/petstore.generated.yaml');

      expect(await locations()).toEqual(['openapi.yaml']);
    });

    it('applies a nested .gitignore to its own folder only', async () => {
      await file('openapi.yaml');
      await file('services/billing/.gitignore', 'out/\n');
      await file('services/billing/out/openapi.yaml');
      await file('services/billing/openapi.yaml');
      await file('out/openapi.yaml');

      expect(await locations()).toEqual([
        'openapi.yaml',
        'out/openapi.yaml',
        'services/billing/openapi.yaml',
      ]);
    });

    it('lets a deeper .gitignore re-include a file a shallower one excluded', async () => {
      await file('.gitignore', '*.yaml\n');
      await file('root.yaml');
      await file('api/.gitignore', '!openapi.yaml\n');
      await file('api/openapi.yaml');

      expect(await locations()).toEqual(['api/openapi.yaml']);
    });

    it('does not offer a gitignored spec as the fallback, even when it is the only one', async () => {
      await file('.gitignore', 'generated\n');
      await file('generated/openapi.yaml');

      expect(await locations()).toEqual([]);
    });
  });
});
