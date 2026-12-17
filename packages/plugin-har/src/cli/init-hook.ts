import type { ThymianInitHook } from '@thymian/common-cli';

import { harPlugin } from '../index.js';
import trafficSearch from './traffic-search-hook.js';

/**
 * Answers `thymian.init`: discovers the project's `.har` files through the
 * `thymian.traffic-search` hook, so `init` finds the same files a run command
 * falls back to, and adds a `har` traffic entry for every one of them.
 */
const hook: ThymianInitHook = async () => ({
  async discover({ cwd }) {
    const { traffic } = await trafficSearch({ cwd });

    return traffic.map(({ location }) => ({
      plugin: harPlugin.name,
      kind: 'har' as const,
      location: String(location),
      description: 'HAR file',
    }));
  },

  async configure({ discoveries }) {
    return {
      pluginName: harPlugin.name,
      configuration: {},
      traffic: discoveries
        .filter(
          ({ plugin, kind }) => plugin === harPlugin.name && kind === 'har',
        )
        .map(({ location }) => ({ type: 'har', location })),
      suggestions: [],
    };
  },
});

export default hook;
