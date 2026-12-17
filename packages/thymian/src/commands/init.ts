import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

import {
  defaultConfig,
  type Discovery,
  type InitSuggestion,
  refusePrompts,
  ThymianBaseCommand,
  type ThymianConfig,
  type ThymianInitConfigureResult,
  type ThymianInitPhases,
  type ThymianInitSelection,
  wrap,
} from '@thymian/common-cli';
import { Flags, ux } from '@thymian/common-cli/oclif';
import { stringify } from '@thymian/common-cli/yaml';
import { ThymianBaseError } from '@thymian/core';

import { configHeader } from '../config-header.js';
import { BASELINE_PLUGINS, inPluginOrder } from '../init/plugin-order.js';

const DEFAULT_CONFIG_FILENAME = 'thymian.config.yaml';

/** The rule sets `init` selects. */
const DEFAULT_RULE_SETS = [
  '@thymian/rules-rfc-9110',
  '@thymian/rules-api-description-validation',
];

/** A plugin's init phases, under its package name. */
type InitPlugin = { name: string; phases: ThymianInitPhases };

export default class Init extends ThymianBaseCommand<typeof Init> {
  static override description =
    'Set this project up: discover its API descriptions and HAR files, and write a Thymian configuration that uses them. Without a TTY on stdin, it takes every pre-selection and never prompts.';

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
    // Without a TTY, any prompt a plugin opens fails, through runPrompts or not.
    if (!interactive) {
      refusePrompts(true, this.id, 'no-tty');
    }
    const plugins = await this.initPlugins();

    // 1. Discover, in every installed plugin.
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

    if (!discoveries.some(({ kind }) => kind === 'openapi')) {
      this.error('No API specification found; init writes no configuration.', {
        exit: 1,
        suggestions: [
          'Pass a specification to `thymian generate config --for-spec <type>:<location>`, e.g. --for-spec openapi:./openapi.yaml',
        ],
      });
    }

    // 2. The pre-selections: the baseline, and every plugin with a Discovery.
    const selection: ThymianInitSelection = {
      plugins: inPluginOrder([
        ...BASELINE_PLUGINS,
        ...discoveries.map(({ plugin }) => plugin),
      ]),
      ruleSets: [...DEFAULT_RULE_SETS],
    };
    const selected = plugins.filter(({ name }) =>
      selection.plugins.includes(name),
    );

    // 3. Configure, in the selected plugins only.
    const fragments: ThymianInitConfigureResult[] = [];
    for (const {
      name,
      phases: { configure },
    } of selected) {
      if (configure) {
        fragments.push(
          await this.inPhase(name, 'configure', () =>
            configure({ cwd, interactive, discoveries, selection }),
          ),
        );
      }
    }
    const config = assembleConfig(selection, fragments);

    // 4. Never overwrite.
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

    // 5. Write.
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

    // 6. After write, in the selected plugins only.
    const suggestions = fragments.flatMap((fragment) => fragment.suggestions);
    for (const {
      name,
      phases: { afterWrite },
    } of selected) {
      if (afterWrite) {
        const result = await this.inPhase(name, 'afterWrite', () =>
          afterWrite({ cwd, interactive, configPaths: [configPath] }),
        );
        suggestions.push(...result.suggestions);
      }
    }

    // 7. What is left to do, as the command's result.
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

  /** The Discoveries on stderr, before anything is written. */
  private printDiscoveries(discoveries: Discovery[]): void {
    if (discoveries.length === 0) {
      ux.stderr('Discovered nothing in this project.');
      return;
    }

    ux.stderr(
      [
        'Discovered:',
        ...discoveries.map(
          ({ description, location }) => `  ${description}: ${location}`,
        ),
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
 * The config, from the selection and the selected plugins' fragments. Only the
 * selected plugins appear under `plugins`; one without a configure phase gets
 * its default fragment.
 */
function assembleConfig(
  selection: ThymianInitSelection,
  fragments: ThymianInitConfigureResult[],
): ThymianConfig {
  const configured = new Map(
    fragments.map((fragment) => [fragment.pluginName, fragment.configuration]),
  );
  const reports = fragments.flatMap((fragment) => fragment.reports ?? []);

  return {
    specifications: fragments.flatMap(
      (fragment) => fragment.specifications ?? [],
    ),
    traffic: fragments.flatMap((fragment) => fragment.traffic ?? []),
    ...(reports.length > 0 ? { reports } : {}),
    ruleSets: selection.ruleSets,
    ruleSeverity: 'error',
    plugins: Object.fromEntries(
      selection.plugins.map((name) => [
        name,
        configured.get(name) ?? defaultConfig.plugins[name] ?? {},
      ]),
    ),
  };
}
