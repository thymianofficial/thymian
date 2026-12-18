import type {
  ThymianNextStepsHook,
  ThymianSpecSearchResult,
} from '@thymian/common-cli';

import type { NextStep } from '../journey/journey.js';
import { queryNextSteps } from '../journey/query.js';

/**
 * Answers `thymian.next-steps` with the Next Steps that apply after the
 * command that just ended. It prints nothing.
 */
const hook: ThymianNextStepsHook<NextStep[]> = async ({
  commandId,
  outcome,
  flags,
  config,
}) =>
  queryNextSteps({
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

export default hook;
