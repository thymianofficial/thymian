import { constants } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import { delimiter, dirname, join, resolve } from 'node:path';

import type { InitSuggestion, ThymianInitHook } from '@thymian/common-cli';

import { spectralPlugin } from '../index.js';

/** The ruleset files Spectral reads from the working directory on its own. */
const RULESET_FILES = [
  '.spectral.yaml',
  '.spectral.yml',
  '.spectral.json',
  '.spectral.js',
];

const SPECTRAL_PACKAGE = '@stoplight/spectral-cli';

/** Stands in for the specs in the lint command when none was chosen. */
const SPEC_PLACEHOLDER = '<spec>';

/** Where `spectral lint` writes the report, and the config reads it. */
const REPORT_LOCATION = './spectral-report.json';

/**
 * Answers `thymian.init`: discovers the project's Spectral ruleset, and, while
 * the ruleset is chosen, wires the Spectral report into the config's
 * `reports`, so `thymian report convert` picks it up. It suggests installing
 * Spectral when it is missing, and the `npx spectral lint` command that
 * produces the report for the chosen specs; it never runs either.
 */
const hook: ThymianInitHook = async () => ({
  async discover({ cwd }) {
    for (const name of RULESET_FILES) {
      if (await exists(join(cwd, name))) {
        return [
          {
            plugin: spectralPlugin.name,
            kind: 'spectral-ruleset' as const,
            location: name,
          },
        ];
      }
    }

    return [];
  },

  async configure({ cwd, discoveries }) {
    const base = {
      pluginName: spectralPlugin.name,
      configuration: {},
    };
    const hasRuleset = discoveries.some(
      ({ plugin, kind }) =>
        plugin === spectralPlugin.name && kind === 'spectral-ruleset',
    );
    if (!hasRuleset) {
      return { ...base, suggestions: [] };
    }

    const chosenSpecs = discoveries
      .filter(({ kind }) => kind === 'openapi')
      .map(({ location }) => location);
    const specs = chosenSpecs.length > 0 ? chosenSpecs : [SPEC_PLACEHOLDER];
    const suggestions: InitSuggestion[] = [];
    if (!(await isSpectralInstalled(cwd))) {
      suggestions.push({
        kind: 'command',
        command: `npm install --save-dev ${SPECTRAL_PACKAGE}`,
        why: 'Spectral is not installed',
      });
    }
    suggestions.push({
      kind: 'command',
      command: [
        // npx, so that a local install, which is not on PATH, runs too.
        'npx spectral lint',
        ...specs,
        `-f json -o ${REPORT_LOCATION}`,
      ].join(' '),
      why: 'produce the report the config reads',
    });

    return {
      ...base,
      reports: [{ type: 'spectral', location: REPORT_LOCATION }],
      suggestions,
    };
  },
});

export default hook;

/**
 * Whether Spectral is installed for `cwd`: in a `node_modules/.bin` of cwd or
 * a folder above, in the dependencies of a `package.json` there, or on `PATH`.
 */
async function isSpectralInstalled(cwd: string): Promise<boolean> {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (
      (await exists(join(dir, 'node_modules', '.bin', 'spectral'))) ||
      (await declaresSpectral(join(dir, 'package.json')))
    ) {
      return true;
    }
    if (dirname(dir) === dir) {
      break;
    }
  }

  return isOnPath('spectral');
}

/** Whether the `package.json` at `path` depends on Spectral. */
async function declaresSpectral(path: string): Promise<boolean> {
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(await readFile(path, 'utf-8'));
  } catch {
    return false;
  }

  return ['dependencies', 'devDependencies'].some((field) => {
    const dependencies = manifest[field];
    return (
      typeof dependencies === 'object' &&
      dependencies !== null &&
      SPECTRAL_PACKAGE in dependencies
    );
  });
}

/** Whether an executable `command` is on `PATH`. */
async function isOnPath(command: string): Promise<boolean> {
  const extensions =
    process.platform === 'win32'
      ? (process.env['PATHEXT'] ?? '.EXE;.CMD;.BAT').split(';')
      : [''];

  for (const dir of (process.env['PATH'] ?? '').split(delimiter)) {
    for (const extension of extensions) {
      if (dir && (await isExecutable(join(dir, command + extension)))) {
        return true;
      }
    }
  }

  return false;
}

async function exists(path: string): Promise<boolean> {
  return access(path, constants.F_OK).then(
    () => true,
    () => false,
  );
}

async function isExecutable(path: string): Promise<boolean> {
  return access(path, constants.X_OK).then(
    () => true,
    () => false,
  );
}
