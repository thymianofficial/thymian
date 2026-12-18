import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { inspect } from 'node:util';

import {
  Command,
  Flags,
  Interfaces,
  settings,
  toConfiguredId,
  ux,
} from '@oclif/core';
import { CLIError } from '@oclif/core/errors';
import type { CommandError } from '@oclif/core/interfaces';
import {
  isLogLevel,
  isPlugin,
  isRecord,
  type Logger,
  type LogLevel,
  SORT_REPORTS_BY_VALUES,
  type SortReportsBy,
  type SpecificationInput,
  TextLogger,
  Thymian,
  ThymianBaseError,
  type ThymianPlugin,
  type TrafficInput,
} from '@thymian/core';
import {
  isLocalSpecifier,
  loadUserModule,
  resolveUserModule,
} from '@thymian/core/user-module';

import { applyReporterSortReportsBy } from './apply-plugin-options.js';
import {
  endJsonRun,
  jsonFlag,
  printCommandDocument,
} from './command-document.js';
import { describePluginLoadFailure } from './describe-plugin-load-failure.js';
import {
  endCommand,
  printErrorAndRethrow,
  writeGuidance,
} from './end-of-command.js';
import { ErrorCache } from './error-cache.js';
import { Feedback } from './feedback.js';
import { guidanceFlag } from './flags/guidance-flag.js';
import { deepSet, optionFlag } from './flags/option-flag.js';
import { ruleSetFlag } from './flags/rule-set-flag.js';
import { specFlag } from './flags/spec-flag.js';
import { trafficFlag } from './flags/traffic-flag.js';
import { configFilePath, getConfig } from './get-config.js';
import {
  deriveOutcome,
  emitNextSteps,
  type PassedFlags,
  passedFlags,
} from './hooks/next-steps-hook.js';
import type { ThymianSpecSearchResult } from './hooks/spec-search-hook.js';
import type { ThymianTrafficSearchResult } from './hooks/traffic-search-hook.js';
import { refusePrompts } from './prompt-refusal.js';
import type { ThymianConfig } from './thymian-config.js';
import { writeErrorRecord } from './write-error-record.js';

/** The tutorial section on recording traffic, named when none was found. */
const RECORD_TRAFFIC_DOCS_URL =
  'https://thymian.dev/tutorials/thymian-analyze-workflow/#record-a-har-file-in-your-browser';

const PLUGIN_LOAD_ERROR_REF =
  'https://thymian.dev/references/errors/plugin-load-error/';

// Single source for the export-mechanism suggestion (used only where the
// module loaded but exposes no usable default export).
const EXPORT_DEFAULT_SUGGESTION =
  'Use "export default" or "module.exports =" to export your plugin.';

const LOADABLE_EXTENSION = /\.(ts|js|mjs|cjs)$/;
// A `.d.ts` declaration file ends in `.ts` but the shared loader refuses it
// (it is never loadable), so exclude it here — otherwise the hint would
// advertise a spelling that can never load.
const DECLARATION_EXTENSION = /\.d\.ts$/;

/**
 * When a *bare* specifier that looks like a file path (has a loadable
 * extension, but is neither a relative nor an absolute path) fails to resolve
 * as an installed package, the user most likely meant a local file. Offer the
 * relative-path spelling — a bare specifier is never resolved cwd-relative
 * (there is no `<cwd>/<specifier>` fallback). Returns undefined when no hint
 * applies.
 */
function suggestLocalPathSpelling(specifier: string): string | undefined {
  if (
    isLocalSpecifier(specifier) ||
    !LOADABLE_EXTENSION.test(specifier) ||
    DECLARATION_EXTENSION.test(specifier)
  ) {
    return undefined;
  }

  return `If "${specifier}" is a local file, reference it with a relative path and explicit extension: "./${specifier}".`;
}

export type CommandFlags<T extends typeof Command> = Interfaces.InferredFlags<
  (typeof BaseCliRunCommand)['baseFlags'] & T['flags']
>;
export type CommandArgs<T extends typeof Command> = Interfaces.InferredArgs<
  T['args']
>;

export abstract class BaseCliRunCommand<
  T extends typeof Command,
> extends Command {
  static override enableJsonFlag = true;

  /**
   * Whether this command requires API specifications to run.
   * Commands that operate independently of specs (e.g. `serve`, `http-linter:overview`)
   * can set this to `false` to skip the spec resolution chain (Steps C–F).
   */
  static requiresSpecifications = true;

  /**
   * Whether this command requires traffic inputs to run.
   * Only `analyze` sets this to `true`. When enabled, traffic is resolved
   * via --traffic flag → config → thymian.traffic-search hook → guidance.
   */
  static requiresTraffic = false;

  /**
   * Whether this command is an evaluation, whose Outcome is `clean-run`,
   * `findings` or `tool-error` rather than `succeeded` or `failed`. Set by
   * `lint`, `test`, `analyze`, `report convert` and `report merge`.
   */
  static isEvaluation = false;

  static override baseFlags = {
    json: jsonFlag(),
    verbose: Flags.boolean({
      default: false,
      description: 'Run thymian in verbose mode.',
      helpGroup: 'BASE',
    }),
    debug: Flags.boolean({
      default: false,
      charAliases: ['d'],
      description: 'Run thymian in debug mode.',
      helpGroup: 'BASE',
    }),
    guidance: guidanceFlag(),
    ['log-level']: Flags.string({
      description:
        'Set log level (trace, debug, info, warn, error, silent). When set to trace, all events are traced.',
      helpGroup: 'BASE',
      options: ['trace', 'debug', 'info', 'warn', 'error', 'silent'],
    }),
    config: Flags.file({
      aliases: ['c'],
      charAliases: ['c'],
      description: 'Path to thymian configuration file.',
      helpGroup: 'BASE',
    }),
    autoload: Flags.boolean({
      allowNo: true,
      description:
        'Automatically load and initialize plugins from the configuration file.',
      helpGroup: 'BASE',
    }),
    plugin: Flags.string({
      multiple: true,
      charAliases: ['p'],
      default: [],
      description:
        'Load an additional plugin package or relative plugin path before running the command. Can be used multiple times.',
      helpGroup: 'BASE',
    }),
    option: optionFlag(),
    spec: specFlag({
      helpGroup: 'BASE',
    }),
    traffic: trafficFlag(),
    ['rule-set']: ruleSetFlag(),
    ['rule-severity']: Flags.string({
      description:
        'Set the minimum rule severity threshold for rule loading (off, error, warn, hint). Only rules at or above this severity are loaded.',
      helpGroup: 'BASE',
      options: ['off', 'error', 'warn', 'hint'],
    }),
    ['sort-reports-by']: Flags.custom<SortReportsBy>({
      description:
        'Group report findings by rule, endpoint, or severity (default: endpoint). Affects the CLI report and any configured reporter that supports grouping.',
      helpGroup: 'BASE',
      options: [...SORT_REPORTS_BY_VALUES],
    })(),
    timeout: Flags.integer({
      default: Thymian.DEFAULT_TIMEOUT,
      charAliases: ['t'],
      description:
        'Set the duration in ms to wait for anything that happens in Thymian.',
      helpGroup: 'BASE',
    }),
    ['idle-timeout']: Flags.integer({
      description:
        'Set the duration in ms to waited for events and actions when closing Thymian.',
      helpGroup: 'BASE',
      default: Thymian.DEFAULT_IDLE_TIMEOUT,
    }),
    cwd: Flags.string({
      default: process.cwd(),
      description: 'Set current working directory.',
    }),
    ['suppress-feedback']: Flags.boolean({
      default: false,
      description: 'Suppress feedback messages from Thymian.',
      helpGroup: 'BASE',
    }),
    ['validate-specs']: Flags.boolean({
      default: false,
      allowNo: true,
      description:
        'Validate included specifications and fail on schema validation errors.',
      helpGroup: 'BASE',
    }),
  };

  protected flags!: CommandFlags<T>;
  protected args!: CommandArgs<T>;
  protected logger!: Logger;
  protected thymianConfig!: ThymianConfig;
  protected thymian!: Thymian;
  protected feedback?: Feedback;
  protected errorCache?: ErrorCache;

  /** The flags the user passed on this run, once they are parsed. */
  private passedFlags: PassedFlags = {};

  /** Whether Guidance is printed on this run: `--guidance`, on by default. */
  protected guidanceEnabled = true;

  public override async init(): Promise<void> {
    await super.init();

    this.errorCache = ErrorCache.forCommand(this);
    refusePrompts(this.jsonEnabled(), this.id);

    const { args, flags, metadata } = await this.parse({
      flags: this.ctor.flags,
      baseFlags: (super.ctor as typeof BaseCliRunCommand).baseFlags,
      enableJsonFlag: this.ctor.enableJsonFlag,
      args: this.ctor.args,
      strict: this.ctor.strict,
    });
    this.flags = flags as CommandFlags<T>;
    this.args = args as CommandArgs<T>;
    this.passedFlags = passedFlags(flags, metadata);
    this.flags.debug = settings.debug || this.flags.debug;

    this.guidanceEnabled = this.flags.guidance;

    this.feedback = Feedback.forCommand(this);

    // --- Config Resolution Chain ---
    // Step A+B: Load config from --config flag, well-known file, or defaultConfig
    this.thymianConfig = await getConfig({
      configPath: this.flags.config,
      cwd: this.flags.cwd,
    });

    this.overridePluginOptions();

    // Step C: --spec flag overrides config specifications
    if (this.flags.spec && this.flags.spec.length > 0) {
      this.thymianConfig = {
        ...this.thymianConfig,
        specifications: this.flags.spec,
      };
    }

    // Step D+E+F: If no specifications at this point, ask plugins to search
    // Only enforced for commands that require specifications.
    const requiresSpecs = (this.ctor as typeof BaseCliRunCommand)
      .requiresSpecifications;

    if (
      requiresSpecs &&
      (!this.thymianConfig.specifications ||
        this.thymianConfig.specifications.length === 0)
    ) {
      const discovered = await this.runSpecSearch();

      if (discovered.length > 0) {
        // Step E: Specifications found — suggest user actions and exit
        const detected = discovered.flatMap((d) => d.specifications);
        const firstSpec = detected[0]!;

        if (this.jsonEnabled()) {
          throw new ThymianBaseError(
            'No specification configured, but specification files were detected.',
            {
              name: 'SpecificationNotFoundError',
              suggestions: [
                ...detected.map(
                  (spec) =>
                    `Rerun with --spec to use a detected file: thymian ${this.id} --spec ${formatSpecInput(spec)}`,
                ),
                `Or generate a reusable config: thymian generate config --for-spec ${formatSpecInput(firstSpec)}`,
              ],
            },
          );
        }

        const fileList = detected.map((s) => `  - ${s.location}`).join('\n');

        ux.stderr(
          `No specification configured. The following specification files were detected:\n\n${fileList}\n`,
        );
        ux.stderr('Rerun with --spec to use a detected file, for example:\n');
        ux.stderr(
          `  $ thymian ${this.typedId} --spec ${formatSpecInput(firstSpec)}\n`,
        );
        ux.stderr('Or generate a reusable config:\n');
        ux.stderr(
          `  $ thymian generate config --for-spec ${formatSpecInput(firstSpec)}\n`,
        );
        this.exit(2);
      } else {
        // Step F: No specifications found anywhere
        const configFile = configFilePath({
          configPath: this.flags.config,
          cwd: this.flags.cwd,
        });
        const searched = [
          existsSync(configFile)
            ? `The config file ${configFile} lists no specification.`
            : `No config file at ${configFile}.`,
          `No specification files in ${resolve(this.flags.cwd)} or its subdirectories.`,
        ];

        if (this.jsonEnabled()) {
          throw new ThymianBaseError(
            `No specification found. ${searched.join(' ')}`,
            {
              name: 'SpecificationNotFoundError',
              suggestions: [
                `Rerun with --spec to name a specification: thymian ${this.id} --spec openapi:./openapi.yaml`,
                'Or generate a reusable config: thymian generate config',
              ],
            },
          );
        }

        ux.stderr('No specification found.');
        ux.stderr(`  - ${searched[0]}`);
        ux.stderr(`  - ${searched[1]}\n`);
        ux.stderr('Rerun with --spec to name a specification, for example:\n');
        ux.stderr(`  $ thymian ${this.id} --spec openapi:./openapi.yaml\n`);
        ux.stderr('Or generate a reusable config:\n');
        ux.stderr('  $ thymian generate config\n');
        this.exit(2);
      }
    }

    // --- Traffic Resolution Chain ---
    // --traffic flag overrides config traffic
    if (this.flags.traffic && this.flags.traffic.length > 0) {
      this.thymianConfig = {
        ...this.thymianConfig,
        traffic: this.flags.traffic,
      };
    }

    const requiresTraffic = (this.ctor as typeof BaseCliRunCommand)
      .requiresTraffic;

    if (
      requiresTraffic &&
      (!this.thymianConfig.traffic || this.thymianConfig.traffic.length === 0)
    ) {
      const discovered = await this.runTrafficSearch();

      if (discovered.length > 0) {
        const detected = discovered.flatMap((d) => d.traffic);
        const firstTraffic = detected[0]!;

        if (this.jsonEnabled()) {
          throw new ThymianBaseError(
            'No traffic configured, but traffic files were detected.',
            {
              name: 'TrafficNotFoundError',
              suggestions: [
                ...detected.map(
                  (traffic) =>
                    `Rerun with --traffic to use a detected file: thymian ${this.id} --traffic ${formatTrafficInput(traffic)}`,
                ),
                'Or add the traffic to your configuration file; thymian generate config creates one.',
              ],
            },
          );
        }

        const fileList = detected
          .map((t) => `  * ${formatTrafficInput(t)}`)
          .join('\n');

        ux.stderr(
          `No traffic configured. The following traffic files were detected:\n\n${fileList}\n`,
        );
        ux.stderr(
          'Rerun with --traffic to use a detected file, for example:\n',
        );
        ux.stderr(
          `  $ thymian ${this.typedId} --traffic ${formatTrafficInput(firstTraffic)}\n`,
        );
        this.exit(2);
      } else {
        if (this.jsonEnabled()) {
          throw new ThymianBaseError('No traffic found.', {
            name: 'TrafficNotFoundError',
            suggestions: [
              `Rerun with --traffic to name a traffic file: thymian ${this.id} --traffic har:./traffic.har`,
              'Or add the traffic to your configuration file; thymian generate config creates one.',
              `To record a HAR file, open your browser's DevTools, load the pages that call your API, and choose "Save all as HAR" in the Network tab. See ${RECORD_TRAFFIC_DOCS_URL}`,
            ],
          });
        }

        ux.stderr(
          'No traffic found. Provide traffic with --traffic or add it to your configuration file, for example:\n',
        );
        ux.stderr(`  $ thymian ${this.id} --traffic har:./traffic.har\n`);
        ux.stderr(
          'To record a HAR file, open your browser\'s DevTools, load the pages that call your API, and choose "Save all as HAR" in the Network tab.',
        );
        ux.stderr(`See ${RECORD_TRAFFIC_DOCS_URL}`);
        this.exit(2);
      }
    }

    const logLevel = this.resolveLogLevelWithConfig();

    this.logger = new TextLogger('thymian', logLevel);

    this.logger.info('Configuration loaded.');

    const specCount = this.thymianConfig.specifications?.length ?? 0;
    if (specCount > 0) {
      this.logger.info(`Resolved ${specCount} specification(s).`);
    }

    this.thymian = new Thymian(this.logger.child('@thymian/core'), {
      timeout: this.flags.timeout,
      cwd: this.flags.cwd,
      idleTimeout: this.flags['idle-timeout'],
    });

    this.logger.info('Thymian instance created.');

    if (this.shouldAutoload()) {
      this.debug('Autoloading Thymian plugins.');
      this.logger.info('Autoloading plugins from configuration...');
      await this.addPluginsToThymianConfig();
      this.applyOptionsToPlugins();
      await this.registerPluginsFromConfig();
    }
  }

  protected override async catch(err: CommandError): Promise<void> {
    await writeErrorRecord(this, err, this.errorCache);

    if (this.jsonEnabled()) {
      // A flag-parse error leaves no flags to read `--debug` from.
      return endJsonRun(
        err,
        settings.debug ||
          (this.flags?.debug ??
            this.argv.some((arg) => arg === '--debug' || arg === '-d')),
      );
    }

    if (err instanceof ThymianBaseError) {
      const cliError: CLIError & { ref?: string } = new CLIError(err.message, {
        suggestions: err.options.suggestions,
        exit: 2,
        code: err.options.code,
      });

      cliError.name = err.name;
      cliError.ref = err.options.ref;

      if (settings.debug) {
        this.printStackTraces(err);
      }

      return printErrorAndRethrow(() => super.catch(cliError));
    }

    return printErrorAndRethrow(() => super.catch(err));
  }

  /** The end of a successful `--json` run, held back by {@link finally}. */
  private deferredEnd?: () => Promise<void>;

  /**
   * oclif prints the Command Document of a successful `--json` run after
   * `finally()`; the end of the command held back there goes out after it.
   */
  protected override async _run<T>(): Promise<T> {
    const result = await super._run<T>();
    await this.deferredEnd?.();
    return result;
  }

  /**
   * oclif calls `finally()` after `catch()` on every run, a failed one
   * included, which is why the end of a command is signalled here, and
   * everything printed at its end goes out from here, in a fixed order. oclif
   * gives every run an id, though the type allows none.
   */
  protected override async finally(err: Error | undefined): Promise<void> {
    const end = () => this.printEndOfCommand(err);

    if (err === undefined && this.jsonEnabled()) {
      this.deferredEnd = end;
    } else {
      await end();
    }

    return super.finally(err);
  }

  private async printEndOfCommand(err: Error | undefined): Promise<void> {
    const commandId = this.id;

    // With `--no-guidance` nothing is emitted, so no Fact is evaluated.
    await endCommand(
      err,
      commandId !== undefined && this.guidanceEnabled
        ? () =>
            emitNextSteps(this, {
              commandId,
              outcome: deriveOutcome(
                (this.ctor as typeof BaseCliRunCommand).isEvaluation,
                err,
                process.exitCode,
              ),
              flags: this.passedFlags,
            })
        : undefined,
      this.feedback,
      this.debug,
    );
  }

  /** Under `--json`, the command's return value is its Command Document. */
  public override logJson(json: unknown): void {
    printCommandDocument(json);
  }

  protected printStackTraces(err: unknown): void {
    if (err instanceof Error) {
      if (err.cause) {
        ux.stderr(
          err.cause instanceof Error
            ? String(err.cause)
            : inspect(err.cause, { depth: 3 }),
        );
      }
      this.printStackTraces(err.cause);
    }
  }

  protected shouldAutoload(): boolean {
    if ('autoload' in this.flags) {
      return this.flags.autoload;
    }

    return this.thymianConfig.autoload ?? true;
  }

  /**
   * The command id as the user types it: its parts joined by the configured
   * topic separator (`sampler check`), the form `--help` shows, rather than
   * the internal colon form (`sampler:check`).
   */
  private get typedId(): string {
    // oclif sets the id on every command it dispatches.
    return toConfiguredId(this.id!, this.config);
  }

  /**
   * Run the `thymian.spec-search` oclif hook to let plugins discover specification files.
   * Returns results grouped by plugin, each containing typed SpecificationInput[].
   */
  private async runSpecSearch(): Promise<ThymianSpecSearchResult[]> {
    const hookResults = await this.config.runHook('thymian.spec-search', {
      cwd: this.flags.cwd,
    });

    const results: ThymianSpecSearchResult[] = [];
    for (const success of hookResults.successes) {
      const result = success.result as ThymianSpecSearchResult;
      if (result.specifications.length > 0) {
        results.push(result);
      }
    }

    return results;
  }

  /**
   * Run the `thymian.traffic-search` oclif hook to let plugins discover traffic files.
   * Returns results grouped by plugin, each containing typed TrafficInput[].
   */
  private async runTrafficSearch(): Promise<ThymianTrafficSearchResult[]> {
    const hookResults = await this.config.runHook('thymian.traffic-search', {
      cwd: this.flags.cwd,
    });

    const results: ThymianTrafficSearchResult[] = [];
    for (const success of hookResults.successes) {
      const result = success.result as ThymianTrafficSearchResult;
      if (result.traffic.length > 0) {
        results.push(result);
      }
    }

    return results;
  }

  /**
   * Apply `-o` flag overrides to the loaded Thymian configuration.
   *
   * Each override targets a specific plugin by name and sets a deeply
   * nested property on its `options` object.  If the plugin entry does
   * not yet exist in the config it will be created.
   */
  protected overridePluginOptions(): void {
    if (!this.flags.option?.length) {
      return;
    }

    for (const override of this.flags.option) {
      this.thymianConfig.plugins[override.pluginName] ??= {};
      const pluginConfig = this.thymianConfig.plugins[override.pluginName]!;
      pluginConfig.options ??= {};
      deepSet(
        pluginConfig.options as Record<string, unknown>,
        override.path,
        override.value,
      );
    }
  }

  /**
   * Maps CLI flags onto plugin options before plugins are registered — the one
   * place where a flag is wired to a specific plugin's config. Add future
   * flag→plugin mappings here. The mapping logic lives in
   * `apply-plugin-options.ts` so it can be unit-tested without a command.
   *
   * Currently: `--sort-reports-by` is forwarded to the reporter plugin (see
   * `applyReporterSortReportsBy` for the flag-wins precedence over `-o`/config
   * and the never-auto-register guard). The terminal renderer receives the flag
   * via a separate channel (`handleWorkflowOutcome`).
   */
  protected applyOptionsToPlugins(): void {
    applyReporterSortReportsBy(
      this.thymianConfig,
      this.flags['sort-reports-by'],
    );
  }

  /**
   * Re-resolve log level considering the config file.
   * Only applies config.logLevel if no explicit flag was set.
   */
  private resolveLogLevelWithConfig(): LogLevel {
    const flagLevel = this.flags['log-level'];

    if (flagLevel && isLogLevel(flagLevel)) {
      return flagLevel;
    }

    if (this.flags.debug) {
      return 'debug';
    }

    if (this.flags.verbose) {
      return 'info';
    }

    if (
      this.thymianConfig.logLevel &&
      isLogLevel(this.thymianConfig.logLevel)
    ) {
      return this.thymianConfig.logLevel;
    }

    return 'warn';
  }

  public setThymian(thymian: Thymian): void {
    this.thymian = thymian;
  }

  protected async loadPluginModule(nameOrPath: string): Promise<ThymianPlugin> {
    const options = this.thymianConfig.plugins[nameOrPath] ?? {};
    const specifier = options.path ?? nameOrPath;

    this.debug('Load plugin module from specifier "%s".', specifier);

    const resolution = resolveUserModule(specifier, { cwd: this.flags.cwd });

    if (!resolution.ok) {
      // Resolution FAILURE: the path resolved cleanly but was refused for what
      // it is — the seam's `reason` is rendered verbatim.
      if (resolution.reason) {
        throw new ThymianBaseError(
          `Cannot load plugin "${specifier}": ${resolution.reason.replace(/\.$/, '')}.`,
          {
            name: 'PluginLoadError',
            suggestions: [
              'Reference a built .js/.mjs/.cjs file or a local .ts file with an explicit extension. Installed packages must ship built JavaScript.',
            ],
            ref: PLUGIN_LOAD_ERROR_REF,
          },
        );
      }

      // Resolution NOT-FOUND: no `reason` — the caller phrases it. Offer the
      // relative-path spelling when a bare, path-like specifier probably meant
      // a local file (there is no cwd-relative fallback).
      const suggestions = [
        'For a local plugin, use a relative path with an explicit extension (e.g. ./my-plugin.ts). For an installed package, check that it is installed.',
      ];
      const localHint = suggestLocalPathSpelling(specifier);

      if (localHint) {
        suggestions.unshift(localHint);
      }

      throw new ThymianBaseError(`Cannot resolve plugin "${specifier}".`, {
        name: 'PluginLoadError',
        suggestions,
        ref: PLUGIN_LOAD_ERROR_REF,
      });
    }

    let rawModule: unknown;

    try {
      rawModule = await loadUserModule(resolution.path);
    } catch (e) {
      this.logger.debug(
        'Failed to load plugin module from "%s": %s',
        resolution.path,
        inspect(e),
      );

      const { reason, suggestions } = describePluginLoadFailure(e);

      throw new ThymianBaseError(
        `Cannot load plugin "${specifier}": ${reason}`,
        {
          name: 'PluginLoadError',
          suggestions,
          ref: PLUGIN_LOAD_ERROR_REF,
          cause: e,
        },
      );
    }

    const module = isRecord(rawModule) ? rawModule : {};

    if (!('default' in module)) {
      throw new ThymianBaseError(
        `Plugin "${specifier}" does not use a default export.`,
        {
          name: 'PluginLoadError',
          suggestions: [EXPORT_DEFAULT_SUGGESTION],
          ref: PLUGIN_LOAD_ERROR_REF,
        },
      );
    }

    const pluginModule = module.default;

    if (!isPlugin(pluginModule)) {
      throw new ThymianBaseError(
        `"${specifier}" does not default export a valid Thymian plugin.`,
        {
          name: 'PluginLoadError',
          suggestions: [
            'The default export must be a Thymian plugin object with a "plugin" function, a "name" string, and a "version" string.',
          ],
          ref: PLUGIN_LOAD_ERROR_REF,
        },
      );
    }

    return pluginModule;
  }

  protected async registerPlugin(nameOrPath: string): Promise<void> {
    const pluginModule = await this.loadPluginModule(nameOrPath);

    const config = this.thymianConfig.plugins[pluginModule.name] ?? {};

    if (typeof config.autoload === 'boolean' && !config.autoload) {
      return;
    }

    this.thymian.register(pluginModule, config.options);
  }

  protected async addPluginsToThymianConfig(): Promise<void> {
    for (const plugin of this.flags.plugin) {
      this.debug('Adding plugin from flag "%s" to Thymian config.', plugin);

      const isPathPlugin = isLocalSpecifier(plugin);

      if (!isPathPlugin) {
        this.debug('Load plugin "%s" as an installed npm package.', plugin);

        const pluginModule = await this.loadPluginModule(plugin);

        this.thymianConfig.plugins[pluginModule.name] ??= {};
      } else {
        this.debug('Load plugin "%s" from a local path.', plugin);

        const pluginModule = await this.loadPluginModule(plugin);

        this.thymianConfig.plugins[pluginModule.name] = {
          ...(this.thymianConfig.plugins[pluginModule.name] ?? {}),
          path: plugin,
        };
      }
    }
  }

  protected async registerPluginsFromConfig(): Promise<void> {
    for (const name of Object.keys(this.thymianConfig.plugins)) {
      await this.registerPlugin(name);
    }
  }

  public shouldSuppressFeedback(): boolean {
    return this.flags['suppress-feedback'];
  }

  /** Write a Guidance message to stderr, unless `--no-guidance` is passed. */
  public guidance(message: string): void {
    writeGuidance(this.guidanceEnabled, message);
  }
}

/**
 * Format a SpecificationInput as `type:location` for display and --spec flag suggestions.
 */
function formatSpecInput(spec: SpecificationInput): string {
  return `${spec.type}:${spec.location}`;
}

/**
 * Format a TrafficInput as `type:location` for display and --traffic flag suggestions.
 */
function formatTrafficInput(traffic: TrafficInput): string {
  return `${traffic.type}:${traffic.location}`;
}
