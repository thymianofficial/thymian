import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import hook from '../src/cli/traffic-search-hook.js';

describe('traffic-search-hook', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'thymian-traffic-hook-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  async function file(path: string, content = '{"log":{"entries":[]}}') {
    await mkdir(dirname(join(tempDir, path)), { recursive: true });
    await writeFile(join(tempDir, path), content);
  }

  it('returns one har traffic input per .har file in the project', async () => {
    await file('session.har');
    await file('recordings/checkout.har');
    await file('notes.json', '{}');

    const result = await hook({ cwd: tempDir });

    expect(result).toEqual({
      pluginName: '@thymian/plugin-har',
      traffic: [
        { type: 'har', location: 'recordings/checkout.har' },
        { type: 'har', location: 'session.har' },
      ],
    });
  });

  it('returns no traffic when the project holds no .har file', async () => {
    const result = await hook({ cwd: tempDir });

    expect(result).toEqual({ pluginName: '@thymian/plugin-har', traffic: [] });
  });

  it('skips node_modules, .git and gitignored paths', async () => {
    await file('session.har');
    await file('node_modules/some-dep/fixture.har');
    await file('.git/objects/stale.har');
    await file('.gitignore', 'tmp/\n*.local.har\n');
    await file('tmp/scratch.har');
    await file('debug.local.har');

    const result = await hook({ cwd: tempDir });

    expect(result.traffic).toEqual([{ type: 'har', location: 'session.har' }]);
  });
});
