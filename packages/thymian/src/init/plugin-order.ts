import { defaultConfig } from '@thymian/common-cli';

/** The plugins of `defaultConfig` that `init` adds only for a chosen file. */
const FILE_PLUGINS: readonly string[] = [
  '@thymian/plugin-har',
  '@thymian/plugin-spectral',
];

/**
 * The plugins every project starts with, always selected by `init`, in the
 * order `init` runs their phases: `defaultConfig`'s plugins, in its order,
 * without the ones that read a project's files.
 */
export const BASELINE_PLUGINS: readonly string[] = Object.keys(
  defaultConfig.plugins,
).filter((name) => !FILE_PLUGINS.includes(name));

/**
 * `names` in the fixed order `init` runs plugin phases in, without duplicates:
 * the baseline plugins in their listed order, then every other plugin
 * alphabetically by package name. Prompts and output are therefore stable.
 */
export function inPluginOrder(names: Iterable<string>): string[] {
  const unique = new Set(names);

  return [
    ...BASELINE_PLUGINS.filter((name) => unique.has(name)),
    ...[...unique].filter((name) => !BASELINE_PLUGINS.includes(name)).sort(),
  ];
}
