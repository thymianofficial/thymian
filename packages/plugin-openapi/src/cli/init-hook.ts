import type { ThymianInitHook } from '@thymian/common-cli';

import { openApiPlugin } from '../index.js';
import { searchForOpenApiFiles } from '../search-for-openapi-files.js';

/**
 * Answers `thymian.init`: discovers the project's OpenAPI documents, and adds
 * a `specifications` entry for each.
 */
const hook: ThymianInitHook = async () => ({
  async discover({ cwd }) {
    const files = await searchForOpenApiFiles(cwd);

    return files.map((location) => ({
      plugin: openApiPlugin.name,
      kind: 'openapi' as const,
      location,
      description: 'OpenAPI document',
    }));
  },

  async configure({ discoveries }) {
    return {
      pluginName: openApiPlugin.name,
      configuration: {},
      specifications: discoveries
        .filter(
          ({ plugin, kind }) =>
            plugin === openApiPlugin.name && kind === 'openapi',
        )
        .map(({ location }) => ({ type: 'openapi', location })),
      suggestions: [],
    };
  },
});

export default hook;
