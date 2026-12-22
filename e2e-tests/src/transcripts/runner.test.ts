import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { getCleanEnv } from '../env-utils.js';
import { describeScenarios } from './describe-scenarios.js';
import { type Binary, replay } from './runner.js';
import {
  activeModes,
  discoverScenarios,
  type Mode,
  transcriptsDir,
} from './scenario.js';

/**
 * The runner's own tests: Scenarios replayed against a small test-only CLI
 * whose output is controlled, so each runner behaviour shows in a checked-in
 * Transcript.
 */
const testCli = join(import.meta.dirname, '..', '..', 'test-cli');

const testCliBinary = (): Binary => ({
  name: 'test-cli',
  cmd: process.execPath,
  args: [join(testCli, 'test-cli.mjs')],
  // Each forces colour one way or names the replaying machine's own terminal;
  // the runner must hand none of them on.
  env: {
    ...getCleanEnv(),
    FORCE_COLOR: '1',
    NO_COLOR: '1',
    CI: 'true',
    COLORTERM: 'truecolor',
  },
  // What test-cli's `files` command prints as `installed:`.
  version: '1.2.3-installed',
});

describeScenarios(join(testCli, 'scenarios'), testCliBinary);

describe('a skipped Mode', () => {
  it('is not replayed, so it writes no Transcript and one left over is obsolete', () => {
    const scenario = discoverScenarios(join(testCli, 'scenarios')).find(
      (s) => s.name === 'skipped-mode',
    );
    if (!scenario) {
      throw new Error('no Scenario skipped-mode');
    }
    expect(scenario.skip.json).toBeTruthy();
    expect(activeModes(scenario)).toEqual(['tty', 'pipe']);
    expect(readdirSync(transcriptsDir(scenario))).toEqual([
      'pipe.txt',
      'tty.txt',
    ]);
  });

  it('fails discovery without a reason', () => {
    expect(() => discoverScenarios(join(testCli, 'invalid'))).toThrow(
      /skip-without-reason.*'skip\.json' needs a non-empty reason/,
    );
  });
});

describe('an output invariant violation fails the replay', () => {
  const violations = new Map(
    discoverScenarios(join(testCli, 'violations')).map((s) => [s.name, s]),
  );
  const cases: [name: string, mode: Mode, invariant: string][] = [
    ['exit-code-3', 'tty', 'exit-code'],
    ['exit-code-3', 'pipe', 'exit-code'],
    ['exit-code-3', 'json', 'exit-code'],
    ['json-none', 'json', 'one-json-document'],
    ['json-two', 'json', 'one-json-document'],
    ['json-compact', 'json', 'pretty-printed'],
    ['json-error-exit-1', 'json', 'error-document-exit-2'],
    ['json-payload-exit-2', 'json', 'error-document-exit-2'],
  ];

  it('covers every violation Scenario', () => {
    expect(new Set(cases.map(([name]) => name))).toEqual(
      new Set(violations.keys()),
    );
  });

  it.each(cases)('%s (%s) violates %s', async (name, mode, invariant) => {
    const scenario = violations.get(name);
    if (!scenario) {
      throw new Error(`no violation Scenario ${name}`);
    }
    await expect(replay(scenario, mode, testCliBinary())).rejects.toThrow(
      `violates the output invariant ${invariant}`,
    );
  });
});

describe('a prompt an Answer Script waits for fails the replay', () => {
  const failures = new Map(
    discoverScenarios(join(testCli, 'prompt-failures')).map((s) => [s.name, s]),
  );
  const tty = (name: string) => {
    const scenario = failures.get(name);
    const script = scenario?.answerScripts[0];
    if (!scenario || !script) {
      throw new Error(`no prompt failure Scenario ${name}`);
    }
    return () => replay(scenario, 'tty', testCliBinary(), script);
  };

  it('when it is not shown within 10 s, showing the screen so far', async () => {
    const started = Date.now();
    await expect(tty('never-shown')()).rejects.toThrow(
      "Scenario never-shown (tty.reworded): the prompt 'Create a project here?'" +
        ' was not shown within 10000 ms.\n\nscreen so far:\n' +
        '[blue]?[/] [bold]Set up a project here?[/] [dim](Y/n)[/]\n',
    );
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 20_000);

  it('when the command ends without showing it', async () => {
    await expect(tty('ends-first')()).rejects.toThrow(
      "Scenario ends-first (tty.unasked): ended before the prompt 'Set up a project here?'" +
        ' was shown.\n\nscreen so far:\nfeedback: never\n',
    );
  });
});
