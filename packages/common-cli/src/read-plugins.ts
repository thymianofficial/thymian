import { parseArgs } from 'node:util';

import { getConfig, type GetConfigOptions } from './get-config.js';

/**
 * The plugins to load, from the config. With `fallbackToDefault`, a config
 * that is missing or does not load yields the default plugins instead of
 * ending the process: for a command that must answer in such a project.
 */
export async function getPluginNames(
  args: string[] = process.argv.slice(2),
  {
    fallbackToDefault = false,
  }: Pick<GetConfigOptions, 'fallbackToDefault'> = {},
): Promise<string[]> {
  const options = {
    config: {
      type: 'string',
      short: 'c',
    },
  } as const;

  const processed = parseArgs({
    options,
    strict: false,
    args,
    allowPositionals: true,
  });

  const configFlag = processed.values.config;

  const config = await getConfig({
    configPath: typeof configFlag === 'string' ? configFlag : undefined,
    cwd: process.cwd(),
    fallbackToDefault,
  });

  return Object.keys(config.plugins);
}
