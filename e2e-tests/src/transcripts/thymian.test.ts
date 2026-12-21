import { join } from 'node:path';

import { resolveThymianBinary } from '../helpers.js';
import { describeScenarios } from './describe-scenarios.js';

describeScenarios(join(import.meta.dirname, '..', '..', 'transcripts'), () => ({
  name: 'thymian',
  ...resolveThymianBinary(),
}));
