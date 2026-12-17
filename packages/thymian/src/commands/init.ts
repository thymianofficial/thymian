import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { basename, extname, relative, resolve } from 'node:path';

import {
  defaultConfig,
  type Discovery,
  type InitSuggestion,
  prompts,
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
import { type SpecificationInput, ThymianBaseError } from '@thymian/core';
import { resolveUserModule } from '@thymian/core/user-module';

import { configHeader } from '../config-header.js';
import { BASELINE_PLUGINS, inPluginOrder } from '../init/plugin-order.js';

const DEFAULT_CONFIG_FILENAME = 'thymian.config.yaml';

/** The plugin a spec path asked for is given to. */
const OPENAPI_PLUGIN = '@thymian/plugin-openapi';

/** The rule sets `init` selects. */
const DEFAULT_RULE_SETS = [
  '@thymian/rules-rfc-9110',
  '@thymian/rules-api-description-validation',
];

/**
 * The rule-set packages `init` offers when they are installed: the defaults,
 * then the rest alphabetically.
 */
const KNOWN_RULE_SETS = [
  ...DEFAULT_RULE_SETS,
  '@thymian/rules-rfc-6265bis',
  '@thymian/rules-rfc-6797',
];

/** A config with its specifications always present. */
type SpecifiedConfig = ThymianConfig & { specifications: SpecificationInput[] };

/** A config to write, and where, relative to cwd. */
type ConfigFile = { path: string; config: ThymianConfig };

/** How several specs are split into configs. */
type SpecStrategy = 'one' | 'per-spec' | 'subset';

/** A plugin's init phases, under its package name. */
type InitPlugin = { name: string; phases: ThymianInitPhases };

export default class Init extends ThymianBaseCommand<typeof Init> {
  static override description =
    'Set this project up: discover its API descriptions, HAR files and Spectral ruleset, ask how to split several specs into configs and which plugins and rule sets to use, write a Thymian configuration that uses them, then offer to run `thymian sampler init`. Without a TTY on stdin, it takes every pre-selection, puts every spec into one config and never prompts.';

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
        'Output path for the configuration file, when init writes one. Defaults to thymian.config.yaml in the working directory.',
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

    if (!discoveries.some(isSpec)) {
      if (!interactive) {
        this.error(
          'No API specification found; init writes no configuration.',
          {
            exit: 1,
            suggestions: [
              'Pass a specification to `thymian generate config --for-spec <type>:<location>`, e.g. --for-spec openapi:./openapi.yaml',
            ],
          },
        );
      }
      discoveries.push(await askForSpec());
    }

    // 2. Ask, or take the pre-selections: the spec strategy, the plugins (the
    // baseline and every plugin with a Discovery), and the rule sets.
    const { strategy, specs } = interactive
      ? await askSpecStrategy(discoveries.filter(isSpec))
      : { strategy: 'one' as const, specs: discoveries.filter(isSpec) };
    const keptDiscoveries = discoveries.filter(
      (discovery) => !isSpec(discovery) || specs.includes(discovery),
    );
    const preselected = inPluginOrder([
      ...BASELINE_PLUGINS,
      ...keptDiscoveries.map(({ plugin }) => plugin),
    ]);
    const selection: ThymianInitSelection = interactive
      ? {
          plugins: await askPlugins(
            inPluginOrder([
              ...Object.keys(defaultConfig.plugins),
              ...plugins.map(({ name }) => name),
              ...preselected,
            ]),
            preselected,
          ),
          ruleSets: await askRuleSets(installedRuleSets(cwd)),
        }
      : { plugins: preselected, ruleSets: [...DEFAULT_RULE_SETS] };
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
            configure({
              cwd,
              interactive,
              discoveries: keptDiscoveries,
              selection,
            }),
          ),
        );
      }
    }
    const config = assembleConfig(selection, fragments);
    if (config.specifications.length === 0) {
      this.error(
        'No selected plugin added an API specification; init writes no configuration.',
        {
          exit: 1,
          suggestions: [
            'Run `thymian init` again and select the plugin for your API description, such as @thymian/plugin-openapi.',
          ],
        },
      );
    }
    const configs: ConfigFile[] =
      strategy === 'per-spec'
        ? perSpecConfigs(config)
        : [
            {
              path: this.flags.output ?? DEFAULT_CONFIG_FILENAME,
              config,
            },
          ];
    if (strategy === 'per-spec' && this.flags.output) {
      this.warn(
        '--output names a single config; with one config per spec, each is named after its spec.',
      );
    }

    // 4. Overwrite an existing config, or write to a new path; never merge.
    const configPaths: string[] = [];
    for (const target of configs) {
      target.path = await this.targetPath(
        cwd,
        target.path,
        interactive,
        configPaths,
      );
      configPaths.push(target.path);
    }

    // 5. Write.
    for (const { path, config } of configs) {
      await writeFile(
        resolve(cwd, path),
        configHeader('thymian init', {
          specifications: config.specifications ?? [],
          traffic: config.traffic ?? [],
          reports: config.reports ?? [],
        }) + stringify(config),
        { encoding: 'utf-8' },
      );
      ux.stderr(
        wrap(`${ux.colorize('green', 'Configuration written to')} ${path}`),
      );
    }

    // 6. After write, in the selected plugins only.
    const suggestions: InitSuggestion[] =
      strategy === 'per-spec'
        ? [
            {
              kind: 'manual',
              text: `Thymian finds only thymian.config.yaml on its own: pass one of these configs with --config, e.g. thymian lint --config ${configPaths[0]}`,
            },
          ]
        : [];
    suggestions.push(...fragments.flatMap((fragment) => fragment.suggestions));
    for (const {
      name,
      phases: { afterWrite },
    } of selected) {
      if (afterWrite) {
        const result = await this.inPhase(name, 'afterWrite', () =>
          afterWrite({ cwd, interactive, configPaths }),
        );
        suggestions.push(...result.suggestions);
      }
    }

    // 7. What is left to do, as the command's result.
    this.printSuggestions(suggestions);
  }

  /**
   * Where to write a config meant for `path`, relative to cwd. An existing
   * file is overwritten or a new path is asked for; without a TTY, init fails
   * and writes nothing. `taken` are the paths of the configs written before.
   */
  private async targetPath(
    cwd: string,
    path: string,
    interactive: boolean,
    taken: string[],
  ): Promise<string> {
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
      prompts.select({
        message: `${configPath} already exists. Overwrite it, or write to a new path?`,
        choices: [
          { name: 'Overwrite it', value: 'overwrite' },
          { name: 'Write to a new path', value: 'new-path' },
        ],
      }),
    );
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
          const candidate = fromCwd(cwd, value.trim());
          return existsSync(resolve(cwd, candidate)) ||
            taken.includes(candidate)
            ? `${candidate} exists too; enter another path.`
            : true;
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
): SpecifiedConfig {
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

/** Whether a Discovery is an API description, a spec a config is built on. */
function isSpec({ kind }: Discovery): boolean {
  return kind === 'openapi';
}

/**
 * One config per spec, each with all the traffic and reports, in
 * `thymian.<spec-basename>.config.yaml`. Two specs with one basename get a
 * numbered second name rather than one config.
 */
function perSpecConfigs(config: SpecifiedConfig): ConfigFile[] {
  const taken = new Set<string>();

  return config.specifications.map((specification) => {
    const location = String(specification.location);
    const name = basename(location, extname(location));
    let path = `thymian.${name}.config.yaml`;
    for (let n = 2; taken.has(path); n++) {
      path = `thymian.${name}-${n}.config.yaml`;
    }
    taken.add(path);

    return { path, config: { ...config, specifications: [specification] } };
  });
}

/** The installed rule-set packages `init` can offer, from the known ones. */
function installedRuleSets(cwd: string): string[] {
  return KNOWN_RULE_SETS.filter((name) => resolveUserModule(name, { cwd }).ok);
}

/** With no spec found, ask for one; the answer becomes an OpenAPI Discovery. */
async function askForSpec(): Promise<Discovery> {
  const location = await prompts.runPrompts(() =>
    prompts.input({
      message: 'No API description found. Path to your OpenAPI document:',
      validate: (value) => value.trim() !== '' || 'Enter a path.',
    }),
  );

  return {
    plugin: OPENAPI_PLUGIN,
    kind: 'openapi',
    location: location.trim(),
    description: 'OpenAPI document',
  };
}

/**
 * How to split the specs into configs, and which specs to use. Asked only
 * when there is more than one spec.
 */
async function askSpecStrategy(
  specs: Discovery[],
): Promise<{ strategy: SpecStrategy; specs: Discovery[] }> {
  if (specs.length < 2) {
    return { strategy: 'one', specs };
  }

  const strategy = await prompts.runPrompts(() =>
    prompts.select<SpecStrategy>({
      message: `Found ${specs.length} API descriptions. How should they be split into configs?`,
      choices: [
        { name: 'All in one config', value: 'one' },
        {
          name: 'One config per spec',
          value: 'per-spec',
          description:
            'Each config is thymian.<spec-name>.config.yaml and carries all traffic and reports.',
        },
        { name: 'A chosen subset in one config', value: 'subset' },
      ],
    }),
  );
  if (strategy !== 'subset') {
    return { strategy, specs };
  }

  const chosen = await prompts.runPrompts(() =>
    prompts.checkbox({
      message: 'Which API descriptions go into the config?',
      choices: specs.map((spec) => ({
        name: spec.location,
        value: spec,
      })),
      required: true,
    }),
  );

  return { strategy, specs: chosen };
}

/** Which plugins the config uses, from `names`, with `preselected` checked. */
async function askPlugins(
  names: string[],
  preselected: string[],
): Promise<string[]> {
  return inPluginOrder(
    await askChecklist(
      'Which plugins should the config use?',
      names,
      preselected,
    ),
  );
}

/** Which rule sets the config applies, with the defaults checked. */
function askRuleSets(installed: string[]): Promise<string[]> {
  return askChecklist(
    'Which rule sets should the config apply?',
    installed,
    DEFAULT_RULE_SETS,
  );
}

/** A multi-select over `names`, with `checked` pre-selected. */
function askChecklist(
  message: string,
  names: string[],
  checked: readonly string[],
): Promise<string[]> {
  return prompts.runPrompts(() =>
    prompts.checkbox({
      message,
      choices: names.map((name) => ({
        name,
        value: name,
        checked: checked.includes(name),
      })),
    }),
  );
}

/** `path` relative to cwd, whether it was given relative or absolute. */
function fromCwd(cwd: string, path: string): string {
  return relative(cwd, resolve(cwd, path));
}
