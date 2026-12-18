import { defaultConfig } from '@thymian/common-cli';

/** `defaultConfig`'s plugins, in the order `init` runs their phases. */
const DEFAULT_PLUGINS: readonly string[] = Object.keys(defaultConfig.plugins);

/** The plugins of `defaultConfig` that `init` adds only for a found file. */
const FILE_PLUGINS: readonly string[] = [
  '@thymian/plugin-har',
  '@thymian/plugin-spectral',
];

/**
 * The plugins every config `init` writes holds: `defaultConfig`'s plugins, in
 * its order, without the ones that read a project's files.
 */
export const BASELINE_PLUGINS: readonly string[] = DEFAULT_PLUGINS.filter(
  (name) => !FILE_PLUGINS.includes(name),
);

/**
 * `names` in the fixed order `init` runs plugin phases in, without duplicates:
 * `defaultConfig`'s plugins in its order, then every other plugin
 * alphabetically by package name. Prompts and output are therefore stable.
 */
export function inPluginOrder(names: Iterable<string>): string[] {
  const unique = new Set(names);

  return [
    ...DEFAULT_PLUGINS.filter((name) => unique.has(name)),
    ...[...unique].filter((name) => !DEFAULT_PLUGINS.includes(name)).sort(),
  ];
}
