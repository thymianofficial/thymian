/**
 * The plugins every project starts with, always pre-selected by `init`, in the
 * order `init` runs their phases. `plugin-sampler` is among them because
 * `plugin-http-tester` asks it for every request `thymian test` sends.
 */
export const BASELINE_PLUGINS: readonly string[] = [
  '@thymian/plugin-openapi',
  '@thymian/plugin-http-linter',
  '@thymian/plugin-reporter',
  '@thymian/plugin-request-dispatcher',
  '@thymian/plugin-http-tester',
  '@thymian/plugin-sampler',
];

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
