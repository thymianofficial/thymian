import { join } from 'node:path';

import { getCleanEnv } from '../env-utils.js';
import { describeScenarios } from './describe-scenarios.js';

/**
 * The runner's own tests: Scenarios replayed against a small test-only CLI
 * whose output is controlled, so each runner behaviour shows in a checked-in
 * Transcript.
 */
const testCli = join(import.meta.dirname, '..', '..', 'test-cli');

describeScenarios(join(testCli, 'scenarios'), () => ({
  name: 'test-cli',
  cmd: process.execPath,
  args: [join(testCli, 'test-cli.mjs')],
  env: getCleanEnv(),
}));
