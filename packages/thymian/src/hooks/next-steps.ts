import {
  oclif,
  type ThymianNextStepsHook,
  type ThymianSpecSearchResult,
} from '@thymian/common-cli';

import type { NextStep } from '../journey/journey.js';
import { queryNextSteps } from '../journey/query.js';
import { renderNextSteps } from '../journey/render.js';

/**
 * Answers `thymian.next-steps`: prints the Next Steps that apply after the
 * command that just ended on stderr, behind the command's own steps, and
 * returns the Journey's.
 */
const hook: ThymianNextStepsHook<NextStep[]> = async ({
  commandId,
  outcome,
  flags,
  ownSteps,
  config,
}) => {
  const nextSteps = await queryNextSteps({
    source: commandId,
    outcome,
    loadedCommandIds: config.commandIDs,
    facts: {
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
    },
  });

  const block = renderNextSteps(
    nextSteps,
    {
      flags,
      flagsOf: (id) => {
        const command = config.findCommand(id);

        return command && new Set(Object.keys(command.flags));
      },
    },
    ownSteps,
  );

  if (block) {
    oclif.ux.stderr(block);
  }

  return nextSteps;
};

export default hook;
