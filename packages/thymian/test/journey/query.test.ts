import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ErrorCache, type Outcome } from '@thymian/common-cli';
import { RECENT_ERROR_WINDOW_MS } from '@thymian/core';
import { searchForOpenApiFiles } from '@thymian/plugin-openapi';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FACT_EVALUATORS } from '../../src/journey/facts.js';
import { type NextStep, STEPS } from '../../src/journey/journey.js';
import { queryNextSteps } from '../../src/journey/query.js';
import { aCachedError } from '../support/cached-error.js';

const SPEC_CONFIG = `plugins: {}
specifications:
  - type: openapi
    location: ./api.yaml
`;

const COMMANDS = STEPS.filter((step) => step.kind === 'command').map(
  (step) => step.id,
);

/** Every Command Step, plus `feedback`. */
const LOADED = [...COMMANDS, 'feedback'];
const WITHOUT_SAMPLER = LOADED.filter((id) => !id.startsWith('sampler:'));

let project: string;
let cacheDir: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'thymian-journey-'));
  cacheDir = mkdtempSync(join(tmpdir(), 'thymian-journey-cache-'));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
  rmSync(cacheDir, { recursive: true, force: true });
});

function withConfig(content: string, name = 'thymian.config.yaml'): void {
  writeFileSync(join(project, name), content);
}

function withSamplerHooks(root = join('.thymian', 'sampler')): void {
  mkdirSync(join(project, root, 'hooks'), { recursive: true });
}

async function withLastError(ageMs: number): Promise<void> {
  await new ErrorCache(cacheDir).write(
    aCachedError({ timestamp: Date.now() - ageMs }),
  );
}

type Ask = {
  outcome?: Outcome;
  flags?: Record<string, unknown>;
  loaded?: string[];
  evaluators?: typeof FACT_EVALUATORS;
};

function ask(source: string, options: Ask = {}): Promise<NextStep[]> {
  return queryNextSteps(
    {
      source,
      outcome: options.outcome,
      loadedCommandIds: options.loaded ?? LOADED,
      facts: {
        cwd: project,
        flags: options.flags ?? {},
        cacheDir,
        searchSpecifications: async (cwd) =>
          (await searchForOpenApiFiles(cwd)).length > 0,
      },
    },
    options.evaluators,
  );
}

/** A Next Step as a reader sees it: its command line, or its Manual Step. */
function lines(nextSteps: NextStep[]): string[] {
  return nextSteps.map((nextStep) =>
    'command' in nextStep ? nextStep.command : nextStep.to,
  );
}

function spyEvaluators() {
  const spies = Object.fromEntries(
    Object.entries(FACT_EVALUATORS).map(([name, evaluator]) => [
      name,
      vi.fn(evaluator),
    ]),
  ) as { [F in keyof typeof FACT_EVALUATORS]: ReturnType<typeof vi.fn> };

  return spies;
}

describe('Next Steps from Start', () => {
  it('without a config, leads to init as the only command', async () => {
    expect(lines(await ask('start'))).toEqual([
      'thymian init',
      'start-api',
      'record-traffic',
    ]);
  });

  it('never leads to generate config', async () => {
    expect(lines(await ask('start'))).not.toContain('thymian generate config');
    expect(
      lines(
        await ask('start', {
          loaded: LOADED.filter((id) => id !== 'init'),
        }),
      ),
    ).toEqual(['start-api', 'record-traffic']);
  });

  it('with a config that does not load, leads to validate and treats the config-based Facts as false', async () => {
    withConfig('specifications: [\n');
    withSamplerHooks();

    expect(lines(await ask('start'))).toEqual([
      'thymian validate',
      'start-api',
      'record-traffic',
    ]);
  });

  it('with a config that does not load, still counts the flags the user passed', async () => {
    withConfig('specifications: [\n');

    expect(
      lines(
        await ask('start', {
          flags: {
            spec: [{ type: 'openapi', location: './api.yaml' }],
            'target-url': 'http://localhost:3000',
          },
        }),
      ),
    ).toEqual([
      'thymian validate',
      'record-traffic',
      'thymian lint',
      'thymian test',
      'thymian sampler init',
    ]);
  });

  it('with a config that fails the schema, also counts it as present but not loaded', async () => {
    withConfig('specifications: []\n');

    expect(lines(await ask('start'))).toEqual([
      'thymian validate',
      'start-api',
      'record-traffic',
    ]);
  });

  it('with a specification, suggests lint, test with a placeholder, and sampler init', async () => {
    withConfig(SPEC_CONFIG);

    expect(lines(await ask('start'))).toEqual([
      'thymian validate',
      'start-api',
      'record-traffic',
      'thymian lint',
      'thymian test --target-url <url>',
      'thymian sampler init',
    ]);
  });

  it('with a specification and traffic, suggests analyze too', async () => {
    withConfig(
      `${SPEC_CONFIG}traffic:\n  - type: har\n    location: ./traffic.har\n`,
    );

    expect(lines(await ask('start'))).toEqual([
      'thymian validate',
      'start-api',
      'thymian lint',
      'thymian test --target-url <url>',
      'thymian analyze',
      'thymian sampler init',
    ]);
  });

  it('with a target URL configured, suggests test without the placeholder', async () => {
    withConfig(`${SPEC_CONFIG}targetUrl: http://localhost:3000\n`);

    expect(lines(await ask('start'))).toEqual([
      'thymian validate',
      'record-traffic',
      'thymian lint',
      'thymian test',
      'thymian sampler init',
    ]);
  });

  it('reflects the flags the user passed', async () => {
    expect(
      lines(
        await ask('start', {
          flags: {
            spec: [{ type: 'openapi', location: './api.yaml' }],
            traffic: [{ type: 'har', location: './traffic.har' }],
            'target-url': 'http://localhost:3000',
          },
        }),
      ),
    ).toEqual([
      'thymian init',
      'thymian lint',
      'thymian test',
      'thymian analyze',
      'thymian sampler init',
    ]);
  });

  it('reads the config --config names, relative to --cwd', async () => {
    const elsewhere = join(project, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'my.config.yaml'), SPEC_CONFIG);

    expect(
      lines(
        await ask('start', {
          flags: { cwd: elsewhere, config: 'my.config.yaml' },
        }),
      ),
    ).toContain('thymian lint');
  });

  it('finds a specification through the spec search', async () => {
    writeFileSync(
      join(project, 'openapi.yaml'),
      'openapi: 3.1.0\ninfo: { title: t, version: "1" }\npaths: {}\n',
    );

    expect(lines(await ask('start'))).toContain('thymian lint');
  });

  it('with sampler hooks present, suggests sampler check instead of sampler init', async () => {
    withConfig(SPEC_CONFIG);
    withSamplerHooks();

    const result = lines(await ask('start'));

    expect(result).toContain('thymian sampler check');
    expect(result).not.toContain('thymian sampler init');
  });

  it("finds the sampler hooks under the sampler's path option", async () => {
    withConfig(`plugins:
  '@thymian/plugin-sampler':
    options:
      path: ./my-sampler
specifications:
  - type: openapi
    location: ./api.yaml
`);
    withSamplerHooks('my-sampler');

    expect(lines(await ask('start'))).toContain('thymian sampler check');
  });

  it('drops the sampler steps when the sampler is not loaded, and keeps the Manual Steps', async () => {
    withConfig(SPEC_CONFIG);

    expect(lines(await ask('start', { loaded: WITHOUT_SAMPLER }))).toEqual([
      'thymian validate',
      'start-api',
      'record-traffic',
      'thymian lint',
      'thymian test --target-url <url>',
    ]);
  });

  it('after a recent error, suggests feedback last', async () => {
    withConfig(SPEC_CONFIG);
    await withLastError(60_000);

    const result = lines(await ask('start'));

    expect(result.at(-1)).toBe('thymian feedback');
  });

  it('does not suggest feedback for an error older than the window', async () => {
    await withLastError(RECENT_ERROR_WINDOW_MS + 60_000);

    expect(lines(await ask('start'))).not.toContain('thymian feedback');
  });
});

describe('Next Steps after an evaluation', () => {
  it('after lint with findings, leads to explain rule and to fixing', async () => {
    expect(lines(await ask('lint', { outcome: 'findings' }))).toEqual([
      'thymian explain rule <rule-id>',
      'fix-specification-or-api',
    ]);
  });

  it('after a clean lint, leads to the other evaluations', async () => {
    withConfig(
      `${SPEC_CONFIG}targetUrl: http://localhost:3000\ntraffic:\n  - type: har\n    location: ./t.har\n`,
    );

    expect(lines(await ask('lint', { outcome: 'clean-run' }))).toEqual([
      'thymian test',
      'thymian analyze',
    ]);
  });

  it('after lint with a tool error, leads to validate', async () => {
    expect(lines(await ask('lint', { outcome: 'tool-error' }))).toEqual([
      'thymian validate',
    ]);
  });

  it('after test with a tool error, leads to starting the API', async () => {
    expect(lines(await ask('test', { outcome: 'tool-error' }))).toEqual([
      'start-api',
      'thymian test --target-url <url>',
      'thymian sampler init',
    ]);
  });

  it('after report merge with findings, leads to explain rule and to fixing', async () => {
    expect(lines(await ask('report:merge', { outcome: 'findings' }))).toEqual([
      'thymian explain rule <rule-id>',
      'fix-specification-or-api',
    ]);
  });
});

describe('Next Steps after any other command', () => {
  it('after init succeeded, leads to validate', async () => {
    expect(lines(await ask('init', { outcome: 'succeeded' }))).toEqual([
      'thymian validate',
    ]);
  });

  it('after init succeeded with a specification, leads to validate and lint', async () => {
    withConfig(SPEC_CONFIG);

    expect(lines(await ask('init', { outcome: 'succeeded' }))).toEqual([
      'thymian validate',
      'thymian lint',
    ]);
  });

  it('after init failed, has nothing', async () => {
    expect(await ask('init', { outcome: 'failed' })).toEqual([]);
  });

  it('after generate config succeeded, leads to validate', async () => {
    expect(
      lines(await ask('generate:config', { outcome: 'succeeded' })),
    ).toEqual(['thymian validate']);
  });

  it('after generate config failed, has nothing', async () => {
    expect(await ask('generate:config', { outcome: 'failed' })).toEqual([]);
  });

  it('after validate failed, leads to fixing the specification', async () => {
    expect(lines(await ask('validate', { outcome: 'failed' }))).toEqual([
      'fix-specification-or-api',
    ]);
  });

  it('after sampler sync failed, leads to regenerating the types', async () => {
    const [regenerate] = await ask('sampler:sync', { outcome: 'failed' });

    expect(regenerate).toMatchObject({
      to: 'sampler:sync',
      command: 'thymian sampler sync',
      why: 'regenerate the types',
    });
  });

  it('carries the why and the Manual Step to render them', async () => {
    const [explain, fix] = await ask('lint', { outcome: 'findings' });

    expect(explain).toEqual({
      from: 'lint',
      when: [{ outcome: 'findings' }],
      to: 'explain:rule',
      command: 'thymian explain rule <rule-id>',
      why: 'see why a rule fired',
    });
    expect(fix).toEqual({
      from: 'lint',
      when: [{ outcome: 'findings' }],
      to: 'fix-specification-or-api',
    });
  });

  it('is empty for a command that is not a Step', async () => {
    const evaluators = spyEvaluators();

    expect(
      await ask('config:show', { outcome: 'succeeded', evaluators }),
    ).toEqual([]);
    for (const spy of Object.values(evaluators)) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});

describe('Fact evaluation', () => {
  it('evaluates no Fact when no remaining candidate needs one', async () => {
    const evaluators = spyEvaluators();

    await ask('lint', { outcome: 'findings', evaluators });

    for (const spy of Object.values(evaluators)) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it('evaluates each Fact at most once per query', async () => {
    withConfig(SPEC_CONFIG);
    const evaluators = spyEvaluators();

    await ask('start', { evaluators });

    expect(evaluators['specification-found']).toHaveBeenCalledTimes(1);
    expect(evaluators['target-api-configured']).toHaveBeenCalledTimes(1);
    for (const spy of Object.values(evaluators)) {
      expect(spy.mock.calls.length).toBeLessThanOrEqual(1);
    }
  });

  it('does not evaluate a Fact only dropped candidates need', async () => {
    const evaluators = spyEvaluators();

    await ask('start', { loaded: WITHOUT_SAMPLER, evaluators });

    expect(evaluators['sampler-hooks-present']).not.toHaveBeenCalled();
  });

  it('counts an evaluator that throws as false', async () => {
    const evaluators = {
      ...FACT_EVALUATORS,
      'config-present': async () => {
        throw new Error('boom');
      },
    };

    expect(lines(await ask('start', { evaluators }))).toContain('thymian init');
  });
});
