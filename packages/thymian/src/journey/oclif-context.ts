import type {
  oclif,
  PassedFlags,
  ThymianSpecSearchResult,
} from '@thymian/common-cli';

import type { FactContext } from './facts.js';

/**
 * What a query and its rendering need from the running CLI, shared by the
 * `thymian.next-steps` listener and `thymian next` so that both answer from
 * the same Facts and print the same command lines.
 */

/** The Fact context of a run with `flags` passed, in the current process. */
export function factContextOf(
  config: oclif.Config,
  flags: PassedFlags,
): FactContext {
  return {
    cwd: process.cwd(),
    flags,
    cacheDir: config.cacheDir,
    searchSpecifications: async (cwd) => {
      const { successes } = await config.runHook(
        'thymian.spec-search',
        { cwd },
        undefined,
        true,
      );

      return successes.some(
        ({ result }) =>
          (result as ThymianSpecSearchResult).specifications.length > 0,
      );
    },
  };
}

/** The names of the flags a loaded command defines; undefined if not loaded. */
export function flagsOfLoaded(
  config: oclif.Config,
): (commandId: string) => ReadonlySet<string> | undefined {
  return (id) => {
    const command = config.findCommand(id);

    return command && new Set(Object.keys(command.flags));
  };
}
