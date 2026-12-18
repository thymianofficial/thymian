import { existsSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  NEXT_STEPS,
  PHASELESS_COMMANDS,
  PHASES,
  START,
  STEPS,
} from '../../src/journey/journey.js';

const packages = fileURLToPath(new URL('../../..', import.meta.url));
const docs = fileURLToPath(
  new URL('../../../../astro-docs/src/content/docs', import.meta.url),
);

/** The command ids an oclif `commands` directory defines. */
function commandIds(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf-8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.d.ts'))
    .map((file) => file.replace(/\.ts$/, '').split(sep).join(':'));
}

const definedCommands = new Set([
  ...commandIds(join(packages, 'thymian', 'src', 'commands')),
  ...commandIds(join(packages, 'plugin-sampler', 'src', 'cli', 'commands')),
]);

/** Declared before its command lands with #761. */
const NOT_YET_DEFINED = new Set(['init']);

const stepIds = STEPS.map((step) => step.id);
const targetIds = new Set<string>([
  ...stepIds,
  ...PHASELESS_COMMANDS.map(({ id }) => id),
]);

describe('the Journey', () => {
  it('names every Step once', () => {
    expect(new Set(stepIds).size).toBe(stepIds.length);
  });

  it('puts every Step in exactly one known Phase', () => {
    const phaseIds = PHASES.map(({ id }) => id);

    for (const step of STEPS) {
      expect(phaseIds).toContain(step.phase);
    }
  });

  it('lists the Steps grouped by Phase, in Phase order', () => {
    const phaseIndexes = STEPS.map((step) =>
      PHASES.findIndex(({ id }) => id === step.phase),
    );

    expect(phaseIndexes).toEqual([...phaseIndexes].sort((a, b) => a - b));
  });

  it('has no Next Step from or to a step that does not exist', () => {
    for (const nextStep of NEXT_STEPS) {
      expect([START, ...stepIds]).toContain(nextStep.from);
      expect(targetIds).toContain(nextStep.to);
    }
  });

  it('names only commands that Thymian or a Thymian plugin defines', () => {
    const commands = [
      ...STEPS.filter((step) => step.kind === 'command'),
      ...PHASELESS_COMMANDS,
    ].map(({ id }) => id);

    for (const id of commands.filter((id) => !NOT_YET_DEFINED.has(id))) {
      expect(definedCommands, id).toContain(id);
    }
  });

  it('points only to docs pages that exist', () => {
    const paths = STEPS.flatMap((step) =>
      step.kind === 'manual'
        ? [step.docs]
        : 'tutorial' in step
          ? [step.tutorial]
          : [],
    );

    for (const path of paths) {
      expect(
        ['.md', '.mdx'].some((ext) => existsSync(join(docs, `${path}${ext}`))),
        path,
      ).toBe(true);
    }
  });

  it('marks as evaluations exactly the command classes its Steps call evaluations', async () => {
    const own = STEPS.filter(
      (step) => step.kind === 'command' && definedCommands.has(step.id),
    ).filter((step) => !step.id.startsWith('sampler:'));

    for (const step of own) {
      const module = await import(
        /* @vite-ignore */
        join(packages, 'thymian', 'src', 'commands', ...step.id.split(':')) +
          '.ts'
      );

      expect(module.default.isEvaluation, step.id).toBe(
        'evaluation' in step && step.evaluation,
      );
    }
  });
});
