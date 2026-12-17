import { oclif, type ThymianNextStepsHook } from '@thymian/common-cli';

import type { NextStep } from '../journey/journey.js';
import { factContextOf, flagsOfLoaded } from '../journey/oclif-context.js';
import { queryNextSteps } from '../journey/query.js';
import { renderNextSteps } from '../journey/render.js';

/**
 * Answers `thymian.next-steps`: prints the Next Steps that apply after the
 * command that just ended on stderr, and returns them.
 */
const hook: ThymianNextStepsHook<NextStep[]> = async ({
  commandId,
  outcome,
  flags,
  config,
}) => {
  const nextSteps = await queryNextSteps({
    source: commandId,
    outcome,
    loadedCommandIds: config.commandIDs,
    facts: factContextOf(config, flags),
  });

  const block = renderNextSteps(nextSteps, {
    flags,
    flagsOf: flagsOfLoaded(config),
  });

  if (block) {
    oclif.ux.stderr(block);
  }

  return nextSteps;
};

export default hook;
