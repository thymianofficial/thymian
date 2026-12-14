import { Config } from '@oclif/core';
import type { ThymianNextStepsOptions } from '@thymian/common-cli';
import { type MockInstance, vi } from 'vitest';

import nextStepsHook from '../../src/hooks/next-steps.js';

/**
 * Make `thymian.next-steps` run the listener from source rather than the one
 * the package's oclif config points to in `dist`, so a test runs what it
 * imports, and `vi.mock` reaches it. Every other hook runs as it is. On the
 * prototype, because `Command.run` loads a fresh Config from the one it is
 * given. Returns the spy, to be restored after the test.
 */
export function runNextStepsFromSource(): MockInstance<Config['runHook']> {
  const runHook = Config.prototype.runHook;

  return vi
    .spyOn(Config.prototype, 'runHook')
    .mockImplementation(async function (this: Config, event, options, ...rest) {
      if (event !== 'thymian.next-steps') {
        return runHook.call(this, event, options, ...rest);
      }

      try {
        const result = await nextStepsHook({
          ...(options as ThymianNextStepsOptions),
          config: this,
        });

        return { successes: [{ result, plugin: this.pjson }], failures: [] };
      } catch (error) {
        return { successes: [], failures: [{ error, plugin: this.pjson }] };
      }
    }) as MockInstance<Config['runHook']>;
}
