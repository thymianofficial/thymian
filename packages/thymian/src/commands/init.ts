import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

import {
  DEFAULT_RULE_SETS,
  defaultConfig,
  type Discovery,
  type InitSuggestion,
  refusePrompts,
  ThymianBaseCommand,
  type ThymianConfig,
  type ThymianInitConfigureResult,
  type ThymianInitPhases,
  wrap,
} from '@thymian/common-cli';
import { Flags, ux } from '@thymian/common-cli/oclif';
import { stringify } from '@thymian/common-cli/yaml';
import { ThymianBaseError } from '@thymian/core';

import { configHeader } from '../config-header.js';
import { BASELINE_PLUGINS, inPluginOrder } from '../init/plugin-order.js';

const DEFAULT_CONFIG_FILENAME = 'thymian.config.yaml';

/** A plugin's init phases, under its package name. */
type InitPlugin = { name: string; phases: ThymianInitPhases };

export default class Init extends ThymianBaseCommand<typeof Init> {
  static override description =
    'Set this project up: discover its API descriptions and HAR files, and write a Thymian configuration that uses them. Without a TTY on stdin, it uses every file it finds and never prompts.';

  static override examples = [
    '<%= config.bin %> init',
    '<%= config.bin %> init --output my-api.config.yaml',
  ];

  static override flags = {
    cwd: Flags.string({
      default: process.cwd(),
      description: 'Set current working directory.',
    }),
    output: Flags.string({
      description:
        'Output path for the configuration file. Defaults to thymian.config.yaml in the working directory.',
    }),
  };

  public async run(): Promise<void> {
    const { cwd } = this.flags;
    const interactive = process.stdin.isTTY === true;

    // 1. An existing config, before anything is searched. Never overwrite.
    const outputPath = join(cwd, this.flags.output ?? DEFAULT_CONFIG_FILENAME);
    const configPath = relative(cwd, outputPath);
    if (existsSync(outputPath)) {
      this.error(
        `Configuration file already exists at ${configPath}; init writes nothing.`,
        {
          exit: 1,
          suggestions: [
            '--output <path>, to write a new configuration file',
            'Or remove the existing file and run `thymian init` again.',
          ],
        },
      );
    }

    // Without a TTY, any prompt a plugin opens fails, through runPrompts or not.
    if (!interactive) {
      refusePrompts(true, this.id, 'no-tty');
    }
    const plugins = await this.initPlugins();

    // 2. Discover, in every installed plugin, and use every file found.
    const discoveries: Discovery[] = [];
    for (const {
      name,
      phases: { discover },
    } of plugins) {
      if (discover) {
        discoveries.push(
          ...(await this.inPhase(name, 'discover', () => discover({ cwd }))),
        );
      }
    }
    this.printDiscoveries(discoveries);

    // 3. Configure, in the config's plugins: the baseline, and every plugin
    // with a Discovery.
    const configPlugins = inPluginOrder([
      ...BASELINE_PLUGINS,
      ...discoveries.map(({ plugin }) => plugin),
    ]);
    const inConfig = plugins.filter(({ name }) => configPlugins.includes(name));
    const fragments: ThymianInitConfigureResult[] = [];
    for (const {
      name,
      phases: { configure },
    } of inConfig) {
      if (configure) {
        fragments.push(
          await this.inPhase(name, 'configure', () =>
            configure({ cwd, interactive, discoveries }),
          ),
        );
      }
    }
    const config = assembleConfig(configPlugins, fragments);

    // 4. Write.
    await writeFile(
      outputPath,
      configHeader('thymian init', {
        specifications: config.specifications ?? [],
        traffic: config.traffic ?? [],
        reports: config.reports ?? [],
      }) + stringify(config),
      { encoding: 'utf-8' },
    );
    ux.stderr(
      wrap(`${ux.colorize('green', 'Configuration written to')} ${configPath}`),
    );

    // 5. After write, in the config's plugins.
    const suggestions = fragments.flatMap((fragment) => fragment.suggestions);
    for (const {
      name,
      phases: { afterWrite },
    } of inConfig) {
      if (afterWrite) {
        const result = await this.inPhase(name, 'afterWrite', () =>
          afterWrite({ cwd, interactive, configPaths: [configPath] }),
        );
        suggestions.push(...result.suggestions);
      }
    }

    // 6. What is left to do, as the command's result.
    this.printSuggestions(suggestions);
  }

  /**
   * Every installed plugin that answers `thymian.init`, with its phases, in
   * the fixed plugin order.
   */
  private async initPlugins(): Promise<InitPlugin[]> {
    const { successes, failures } = await this.config.runHook(
      'thymian.init',
      {},
      undefined,
      true,
    );

    for (const { plugin, error } of failures) {
      this.warn(`${plugin.name} cannot take part in init: ${error.message}`);
    }

    const byName = new Map(
      successes.map(({ plugin, result }) => [
        plugin.name,
        result as ThymianInitPhases,
      ]),
    );

    return inPluginOrder(byName.keys()).map((name) => ({
      name,
      phases: byName.get(name) ?? {},
    }));
  }

  /** Run one plugin's phase; if it fails, fail naming the plugin. */
  private async inPhase<T>(
    plugin: string,
    phase: keyof ThymianInitPhases,
    run: () => Promise<T>,
  ): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      this.error(
        `init stopped in the ${phase} phase of ${plugin}: ${message}`,
        {
          exit: 1,
          suggestions:
            error instanceof ThymianBaseError
              ? error.options.suggestions
              : undefined,
        },
      );
    }
  }

  /**
   * The Discoveries' locations on stderr, before anything is written; nothing
   * when there are none.
   */
  private printDiscoveries(discoveries: Discovery[]): void {
    if (discoveries.length === 0) {
      return;
    }

    ux.stderr(
      [
        'Thymian can work with these files in your project:',
        ...discoveries.map(({ location }) => `  ${location}`),
      ].join('\n'),
    );
  }

  /** The suggestions on stdout: they are what the command answers. */
  private printSuggestions(suggestions: InitSuggestion[]): void {
    if (suggestions.length === 0) {
      return;
    }

    ux.stdout(
      [
        'Left to do:',
        ...suggestions.map((suggestion) =>
          suggestion.kind === 'command'
            ? `  ${suggestion.command} — ${suggestion.why}`
            : `  ${suggestion.text}`,
        ),
      ].join('\n'),
    );
  }
}

/**
 * The config, from the config's plugins and their fragments. A plugin without
 * a configure phase gets its `defaultConfig` fragment. Empty `specifications`,
 * `traffic` and `reports` are left out.
 */
function assembleConfig(
  plugins: string[],
  fragments: ThymianInitConfigureResult[],
): ThymianConfig {
  const configured = new Map(
    fragments.map((fragment) => [fragment.pluginName, fragment.configuration]),
  );
  const inputs = {
    specifications: fragments.flatMap(
      (fragment) => fragment.specifications ?? [],
    ),
    traffic: fragments.flatMap((fragment) => fragment.traffic ?? []),
    reports: fragments.flatMap((fragment) => fragment.reports ?? []),
  };

  return {
    ...Object.fromEntries(
      Object.entries(inputs).filter(([, entries]) => entries.length > 0),
    ),
    ruleSets: [...DEFAULT_RULE_SETS],
    ruleSeverity: defaultConfig.ruleSeverity,
    plugins: Object.fromEntries(
      plugins.map((name) => [
        name,
        configured.get(name) ?? defaultConfig.plugins[name] ?? {},
      ]),
    ),
  };
}
