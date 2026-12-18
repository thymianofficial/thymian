import { describe, expect, it } from 'vitest';

import { inPluginOrder } from '../../src/init/plugin-order.js';

describe('inPluginOrder', () => {
  it('puts the baseline first, in its listed order, then the other plugins alphabetically by package name', () => {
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
      ]),
    ).toEqual([
      '@thymian/plugin-openapi',
      '@thymian/plugin-http-linter',
      '@thymian/plugin-reporter',
      '@thymian/plugin-request-dispatcher',
      '@thymian/plugin-http-tester',
      '@thymian/plugin-sampler',
      '@acme/thymian-plugin',
      '@thymian/plugin-har',
    ]);
  });

  it('drops duplicates and leaves out baseline plugins that are not given', () => {
    expect(
      inPluginOrder([
        '@thymian/plugin-har',
        '@thymian/plugin-http-linter',
        '@thymian/plugin-har',
      ]),
    ).toEqual(['@thymian/plugin-http-linter', '@thymian/plugin-har']);
  });
});
