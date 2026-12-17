import {
  searchProjectFiles,
  type ThymianTrafficSearchHook,
} from '@thymian/common-cli';

import { harPlugin } from '../index.js';

/**
 * Answers `thymian.traffic-search`: one `har` traffic input per `.har` file
 * {@link searchProjectFiles} finds.
 */
const hook: ThymianTrafficSearchHook = async function (opts) {
  const files = await searchProjectFiles(opts.cwd, ['.har']);

  return {
    pluginName: harPlugin.name,
    traffic: files.map((location) => ({ type: 'har', location })),
  };
};

export default hook;
