import { fileURLToPath } from 'node:url';

import { Config } from '@oclif/core';

/** The `thymian` package root, whose `package.json` declares its commands and hooks. */
const thymianRoot = fileURLToPath(new URL('../../', import.meta.url));

/**
 * Load the oclif config once, to be passed to every `Command.run(argv, config)`
 * in a test file.
 *
 * `Command.run(argv)` without a config runs `Config.load()` on every call, a
 * full plugin and command scan that costs over a second on Windows CI and
 * pushed tests past their timeout. Given a loaded config, oclif reuses its
 * plugins instead. The root is oclif's default, the one `Command.run(argv)`
 * falls back to, so what gets loaded is unchanged.
 */
export function loadOclifConfig(): Promise<Config> {
  return Config.load();
}

/**
 * Load the oclif config of the `thymian` package itself, with its commands and
 * hooks. {@link loadOclifConfig} loads none of them, so a Next Step to a
 * Thymian command would drop out as not loaded.
 */
export function loadThymianOclifConfig(): Promise<Config> {
  return Config.load(thymianRoot);
}

/**
 * Load the oclif config of the `thymian` package with `plugins` added as core
 * plugins, as `bin/run.js` adds the configured Thymian plugins, so their
 * hooks run.
 */
export function loadOclifConfigWithPlugins(plugins: string[]): Promise<Config> {
  return Config.load({
    root: thymianRoot,
    pluginAdditions: { core: plugins, path: thymianRoot },
  });
}
