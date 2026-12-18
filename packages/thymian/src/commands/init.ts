import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';

import {
  DEFAULT_RULE_SETS,
  defaultConfig,
  type Discovery,
  prompts,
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
import type { InitPayload } from '../payloads/init.js';

const DEFAULT_CONFIG_FILENAME = 'thymian.config.yaml';

/** A plugin's init phases, under its package name. */
type InitPlugin = { name: string; phases: ThymianInitPhases };

/** What to do about an existing config. */
type ExistingConfigChoice = 'overwrite' | 'new-path' | 'stop';

export default class Init extends ThymianBaseCommand<typeof Init> {
  static override description =
    'Set this project up: discover its API descriptions, HAR files and Spectral ruleset, let you choose which of them to use, and write a Thymian configuration that uses them. Without a TTY on stdin, or with --json, it uses every file it finds and never prompts.';

  static override examples = [
    '<%= config.bin %> init',
    '<%= config.bin %> init --output my-api.config.yaml',
    '<%= config.bin %> init --json',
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

  public async run(): Promise<InitPayload> {
    const { cwd } = this.flags;
    const json = this.jsonEnabled();
    const interactive = process.stdin.isTTY === true && !json;

    // 1. An existing config, before anything is searched. Never merge.
    const configPath = await this.targetPath(
      cwd,
      this.flags.output ?? DEFAULT_CONFIG_FILENAME,
      interactive,
    );
    if (configPath === undefined) {
      ux.stderr('Stopped; init wrote nothing.');
      // Only reachable with a TTY, so never printed as a Command Document.
      return { discoveries: [], written: [], suggestions: [] };
    }
    const outputPath = resolve(cwd, configPath);

    // Without a TTY, any prompt a plugin opens fails, through runPrompts or
    // not; under --json, the base command has refused them already.
    if (!interactive && !json) {
      refusePrompts(true, this.id, 'no-tty');
    }
    const plugins = await this.initPlugins();

    // 2. Discover, in every installed plugin, and choose from the files found.
    const found: Discovery[] = [];
    for (const {
      name,
      phases: { discover },
    } of plugins) {
      if (discover) {
        found.push(
          ...(await this.inPhase(name, 'discover', () => discover({ cwd }))),
        );
      }
    }
    this.printDiscoveries(found);
    const chosen = interactive ? await chooseFiles(found) : found;

    // 3. Configure, in the config's plugins: the baseline, and every plugin
    // with a chosen Discovery.
    const configPlugins = inPluginOrder([
      ...BASELINE_PLUGINS,
      ...chosen.map(({ plugin }) => plugin),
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
            configure({ cwd, interactive, discoveries: chosen }),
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

    // 6. What is left to do, ahead of the Journey's Next Steps, and under
    // --json in the Command Document too.
    this.putAheadOfNextSteps(suggestions);

    return {
      discoveries: found,
      written: [configPath],
      suggestions,
    };
  }

  /**
   * Where to write the config meant for `path`, relative to cwd, or
   * `undefined` to stop. An existing file is overwritten, replaced by a new
   * path, or left alone, as the user chooses; without a TTY, init fails and
   * writes nothing.
   */
  private async targetPath(
    cwd: string,
    path: string,
    interactive: boolean,
  ): Promise<string | undefined> {
    const configPath = fromCwd(cwd, path);
    if (!existsSync(resolve(cwd, configPath))) {
      return configPath;
    }

    if (!interactive) {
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

    const choice = await prompts.runPrompts(() =>
      prompts.select<ExistingConfigChoice>({
        message: `${configPath} already exists. What should init do?`,
        choices: [
          { name: 'Overwrite it', value: 'overwrite' },
          { name: 'Write to a new path', value: 'new-path' },
          { name: 'Stop, and write nothing', value: 'stop' },
        ],
        default: 'stop',
      }),
    );
    if (choice === 'stop') {
      return undefined;
    }
    if (choice === 'overwrite') {
      return configPath;
    }

    const answer = await prompts.runPrompts(() =>
      prompts.input({
        message: 'Path of the new configuration file:',
        validate: (value) => {
          if (value.trim() === '') {
            return 'Enter a path.';
          }
          const candidate = resolve(cwd, value.trim());
          if (existsSync(candidate)) {
            return `${fromCwd(cwd, candidate)} exists too; enter another path.`;
          }
          return (
            existsSync(dirname(candidate)) ||
            `${fromCwd(cwd, dirname(candidate))} does not exist; init creates no folders.`
          );
        },
      }),
    );

    return fromCwd(cwd, answer.trim());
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
}

/**
 * The files found that the config uses: all of them, or, if the user declines
 * that, the ones left ticked in a list where every file starts ticked. Asks
 * nothing when nothing was found.
 */
async function chooseFiles(found: Discovery[]): Promise<Discovery[]> {
  if (found.length === 0) {
    return found;
  }

  const useAll = await prompts.runPrompts(() =>
    prompts.confirm({ message: 'Use all of them?', default: true }),
  );
  if (useAll) {
    return found;
  }

  return prompts.runPrompts(() =>
    prompts.checkbox({
      message: 'Which files should the config use?',
      choices: found.map((discovery) => ({
        name: discovery.location,
        value: discovery,
        checked: true,
      })),
    }),
  );
}

/** `path` relative to cwd, whether it was given relative or absolute. */
function fromCwd(cwd: string, path: string): string {
  return relative(cwd, resolve(cwd, path));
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
