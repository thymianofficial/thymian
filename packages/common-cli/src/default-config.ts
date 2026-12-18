import type { ThymianConfig } from './thymian-config.js';

/** The rule sets every new config starts with, and a run without one uses. */
export const DEFAULT_RULE_SETS: readonly string[] = [
  '@thymian/rules-rfc-9110',
  '@thymian/rules-api-description-validation',
  '@thymian/rules-rfc-6265bis',
  '@thymian/rules-rfc-6797',
];

/**
 * The config a run uses when there is no config file, and the template
 * `generate config` writes. Its plugins are listed in the order `init` runs
 * their phases; `init` writes all of them except the ones that read a
 * project's files (`plugin-har`, `plugin-spectral`), which it adds only for a
 * file the user chose.
 */
export const defaultConfig: ThymianConfig = {
  specifications: [],
  traffic: [],
  ruleSets: [...DEFAULT_RULE_SETS],
  ruleSeverity: 'error',
  rules: {},
  plugins: {
    '@thymian/plugin-openapi': {},
    '@thymian/plugin-http-linter': {},
    '@thymian/plugin-reporter': {
      options: {
        formatters: {},
      },
    },
    '@thymian/plugin-request-dispatcher': {},
    '@thymian/plugin-http-tester': {},
    '@thymian/plugin-sampler': {},
    '@thymian/plugin-http-analyzer': {},
    '@thymian/plugin-har': {},
    '@thymian/plugin-spectral': {},
  },
};
