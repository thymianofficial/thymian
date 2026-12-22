import { existsSync, readdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { type Binary, replay } from './runner.js';
import {
  discoverScenarios,
  modes,
  replays,
  transcriptPath,
  transcriptsDir,
} from './scenario.js';

declare module 'vitest' {
  interface Matchers<T> {
    /**
     * Compare a Transcript with the checked-in file at `path`, through Vitest's
     * file snapshot: `-u` rewrites it, and with `CI` set a missing or different
     * file fails.
     */
    toMatchTranscript(path: string): Promise<T>;
  }
}

expect.extend({
  async toMatchTranscript(received: string, path: string) {
    if (this.isNot) {
      throw new Error('toMatchTranscript cannot be negated.');
    }
    await expect(received.replace(/\r\n/g, '\n')).toMatchFileSnapshot(path);
    return { pass: true, message: () => `Transcript matches ${path}` };
  },
});

/**
 * Set by the update script next to Vitest's `-u`, so that a Transcript no
 * Mode produces any more is deleted rather than reported.
 */
const updating = process.env.THYMIAN_TRANSCRIPTS_UPDATE === '1';

/**
 * One test per Scenario, Mode and, in TTY, Answer Script for every Scenario
 * folder below `root`,
 * replayed against `binary`, plus one check per Scenario that its
 * `transcripts/` folder holds no Transcript that no replay produces. A Mode
 * the Scenario skips shows as a skipped test with its reason, and its
 * Transcript counts as obsolete.
 */
export function describeScenarios(root: string, binary: () => Binary): void {
  const scenarios = discoverScenarios(root);
  if (scenarios.length === 0) {
    throw new Error(`No Scenario folder found below ${root}`);
  }

  for (const scenario of scenarios) {
    describe(`${scenario.name}: ${scenario.summary}`, () => {
      const all = replays(scenario);
      for (const mode of modes) {
        const reason = scenario.skip[mode];
        if (reason !== undefined) {
          it.skip(`${mode}: skipped, ${reason}`, () => undefined);
          continue;
        }
        for (const { script, label } of all.filter((r) => r.mode === mode)) {
          it(label, async () => {
            const transcript = await replay(scenario, mode, binary(), script);
            await expect(transcript).toMatchTranscript(
              transcriptPath(scenario, mode, script),
            );
          });
        }
      }

      it('has no obsolete Transcripts', () => {
        const dir = transcriptsDir(scenario);
        const expected = new Set(
          replays(scenario).map(({ mode, script }) =>
            basename(transcriptPath(scenario, mode, script)),
          ),
        );
        const obsolete = existsSync(dir)
          ? readdirSync(dir).filter((file) => !expected.has(file))
          : [];

        if (updating) {
          for (const file of obsolete) {
            rmSync(join(dir, file));
          }
          return;
        }
        expect(
          obsolete,
          `obsolete Transcripts in ${dir}; the update script deletes them`,
        ).toEqual([]);
      });
    });
  }
}
