import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { Discovery } from '@thymian/common-cli';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import hook from '../src/cli/init-hook.js';

/** What oclif passes the hook; this one does not use the CLI's config. */
const HOOK_OPTIONS = { config: {} as Parameters<typeof hook>[0]['config'] };

const SPEC =
  'openapi: 3.0.0\ninfo:\n  title: Test\n  version: 1.0.0\npaths: {}\n';

describe('init-hook', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'thymian-openapi-init-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  async function file(path: string, content = SPEC) {
    await mkdir(dirname(join(tempDir, path)), { recursive: true });
    await writeFile(join(tempDir, path), content);
  }

  async function discover(): Promise<Discovery[]> {
    const { discover } = await hook(HOOK_OPTIONS);
    return discover!({ cwd: tempDir });
  }

  describe('discover', () => {
    it("discovers the project's OpenAPI documents", async () => {
      await file('api/petstore.yaml');
      await file('openapi.json', '{\n  "openapi": "3.1.0",\n  "paths": {}\n}');
      await file('config.yaml', 'name: not a spec\n');

      expect(await discover()).toEqual([
        {
          plugin: '@thymian/plugin-openapi',
          kind: 'openapi',
          location: 'api/petstore.yaml',
          description: 'OpenAPI document',
        },
        {
          plugin: '@thymian/plugin-openapi',
          kind: 'openapi',
          location: 'openapi.json',
          description: 'OpenAPI document',
        },
      ]);
    });

    it('discovers nothing in node_modules, .git or gitignored paths', async () => {
      await file('openapi.yaml');
      await file('node_modules/some-dep/openapi.yaml');
      await file('.git/openapi.yaml');
      await file('.gitignore', 'dist/\n');
      await file('dist/openapi.yaml');

      expect((await discover()).map(({ location }) => location)).toEqual([
        'openapi.yaml',
      ]);
    });

    it('discovers nothing in a project without a specification', async () => {
      expect(await discover()).toEqual([]);
    });
  });

  describe('configure', () => {
    it("adds a specifications entry per OpenAPI Discovery and ignores other plugins' Discoveries", async () => {
      const { configure } = await hook(HOOK_OPTIONS);

      const result = await configure!({
        cwd: tempDir,
        interactive: false,
        discoveries: [
          {
            plugin: '@thymian/plugin-openapi',
            kind: 'openapi',
            location: 'api/petstore.yaml',
            description: 'OpenAPI document',
          },
          {
            plugin: '@thymian/plugin-har',
            kind: 'har',
            location: 'session.har',
            description: 'HAR file',
          },
          {
            plugin: '@thymian/plugin-openapi',
            kind: 'openapi',
            location: 'orders.yaml',
            description: 'OpenAPI document',
          },
        ],
        selection: {
          plugins: ['@thymian/plugin-openapi'],
          ruleSets: [],
        },
      });

      expect(result).toEqual({
        pluginName: '@thymian/plugin-openapi',
        configuration: {},
        specifications: [
          { type: 'openapi', location: 'api/petstore.yaml' },
          { type: 'openapi', location: 'orders.yaml' },
        ],
        suggestions: [],
      });
    });
  });

  it('has no afterWrite phase', async () => {
    expect((await hook(HOOK_OPTIONS)).afterWrite).toBeUndefined();
  });
});
