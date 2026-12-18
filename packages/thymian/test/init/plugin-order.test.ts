import { describe, expect, it } from 'vitest';

import { inPluginOrder } from '../../src/init/plugin-order.js';

describe('inPluginOrder', () => {
  it("puts defaultConfig's plugins first, in its order, then the other plugins alphabetically by package name", () => {
    expect(
      inPluginOrder([
        '@thymian/plugin-sampler',
        '@thymian/plugin-http-tester',
        '@thymian/plugin-har',
        '@thymian/plugin-reporter',
        '@thymian/plugin-request-dispatcher',
        '@acme/thymian-plugin',
        '@thymian/plugin-http-linter',
        '@thymian/plugin-openapi',
        '@thymian/plugin-spectral',
        '@acme/another-plugin',
      ]),
    ).toEqual([
      '@thymian/plugin-openapi',
      '@thymian/plugin-http-linter',
      '@thymian/plugin-reporter',
      '@thymian/plugin-request-dispatcher',
      '@thymian/plugin-http-tester',
      '@thymian/plugin-sampler',
      '@thymian/plugin-har',
      '@thymian/plugin-spectral',
      '@acme/another-plugin',
      '@acme/thymian-plugin',
    ]);
  });

  it("drops duplicates and leaves out defaultConfig's plugins that are not given", () => {
    expect(
      inPluginOrder([
        '@thymian/plugin-har',
        '@thymian/plugin-http-linter',
        '@thymian/plugin-har',
      ]),
    ).toEqual(['@thymian/plugin-http-linter', '@thymian/plugin-har']);
  });
});
