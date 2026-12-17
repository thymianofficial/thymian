import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { Discovery } from '@thymian/common-cli';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import hook from '../src/cli/init-hook.js';

/** What oclif passes the hook; this one does not use the CLI's config. */
const HOOK_OPTIONS = { config: {} as Parameters<typeof hook>[0]['config'] };

describe('init-hook', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'thymian-har-init-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  async function file(path: string, content = '{"log":{"entries":[]}}') {
    await mkdir(dirname(join(tempDir, path)), { recursive: true });
    await writeFile(join(tempDir, path), content);
  }

  async function discover(): Promise<Discovery[]> {
    const { discover } = await hook(HOOK_OPTIONS);
    return discover!({ cwd: tempDir });
  }

  describe('discover', () => {
    it("discovers the project's .har files", async () => {
      await file('session.har');
      await file('recordings/checkout.har');
      await file('notes.json', '{}');

      expect(await discover()).toEqual([
        {
          plugin: '@thymian/plugin-har',
          kind: 'har',
          location: 'recordings/checkout.har',
          description: 'HAR file',
        },
        {
          plugin: '@thymian/plugin-har',
          kind: 'har',
          location: 'session.har',
          description: 'HAR file',
        },
      ]);
    });

    it('discovers nothing in node_modules, .git or gitignored paths', async () => {
      await file('session.har');
      await file('node_modules/some-dep/fixture.har');
      await file('.git/stale.har');
      await file('.gitignore', 'tmp/\n');
      await file('tmp/scratch.har');

      expect((await discover()).map(({ location }) => location)).toEqual([
        'session.har',
      ]);
    });
  });

  describe('configure', () => {
    it('adds one traffic entry of type har per HAR Discovery, all of them, without a prompt', async () => {
      const { configure } = await hook(HOOK_OPTIONS);

      const result = await configure!({
        cwd: tempDir,
        interactive: false,
        discoveries: [
          {
            plugin: '@thymian/plugin-openapi',
            kind: 'openapi',
            location: 'openapi.yaml',
            description: 'OpenAPI document',
          },
          {
            plugin: '@thymian/plugin-har',
            kind: 'har',
            location: 'a.har',
            description: 'HAR file',
          },
          {
            plugin: '@thymian/plugin-har',
            kind: 'har',
            location: 'recordings/b.har',
            description: 'HAR file',
          },
        ],
        selection: { plugins: ['@thymian/plugin-har'], ruleSets: [] },
      });

      expect(result).toEqual({
        pluginName: '@thymian/plugin-har',
        configuration: {},
        traffic: [
          { type: 'har', location: 'a.har' },
          { type: 'har', location: 'recordings/b.har' },
        ],
        suggestions: [],
      });
    });
  });

  it('has no afterWrite phase', async () => {
    expect((await hook(HOOK_OPTIONS)).afterWrite).toBeUndefined();
  });
});
