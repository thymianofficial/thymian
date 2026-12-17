import type { Config } from '@oclif/core';
import type {
  ReportInput,
  SpecificationInput,
  TrafficInput,
} from '@thymian/core';

import type { ThymianPluginConfiguration } from '../thymian-config.js';

/** What a Discovery is: the kind of file or tool `init` found. */
export type DiscoveryKind = 'openapi' | 'har' | 'spectral-ruleset';

/**
 * A file or tool in the project that `thymian init` found and that a plugin
 * can put to use.
 */
export type Discovery = {
  /** The package name of the plugin that can use it. */
  plugin: string;
  kind: DiscoveryKind;
  /** Relative to the working directory, `/`-separated. */
  location: string;
  /** One line, for display. */
  description: string;
};

/**
 * Something left to do after `init`, in the two shapes of a Next Step: a
 * command to run and why, or a manual step.
 */
export type InitSuggestion =
  | { kind: 'command'; command: string; why: string }
  | { kind: 'manual'; text: string };

export type ThymianInitDiscoverOptions = {
  cwd: string;
};

/** What the user chose before the configure phase runs. */
export type ThymianInitSelection = {
  /** The package names of the selected plugins, in the fixed plugin order. */
  plugins: string[];
  /** The selected rule-set packages. */
  ruleSets: string[];
};

export type ThymianInitConfigureOptions = {
  cwd: string;
  /** When false, the phase must not prompt: `runPrompts` throws. */
  interactive: boolean;
  /** Every plugin's Discoveries, not only this plugin's own. */
  discoveries: Discovery[];
  selection: ThymianInitSelection;
};

/** A plugin's part of the config, and what is left to do for it. */
export type ThymianInitConfigureResult<
  T extends Record<PropertyKey, unknown> = Record<PropertyKey, unknown>,
> = {
  pluginName: string;
  configuration: ThymianPluginConfiguration<T>;
  specifications?: SpecificationInput[];
  traffic?: TrafficInput[];
  reports?: ReportInput[];
  suggestions: InitSuggestion[];
};

export type ThymianInitAfterWriteOptions = {
  cwd: string;
  /** When false, the phase must not prompt: `runPrompts` throws. */
  interactive: boolean;
  /** The config files `init` wrote, relative to cwd. */
  configPaths: string[];
};

export type ThymianInitAfterWriteResult = {
  suggestions: InitSuggestion[];
  /** The files the phase wrote, relative to cwd. */
  filesWritten: string[];
};

/**
 * A plugin's part in `thymian init`, in three phases. A plugin implements any
 * subset of them; `init` runs each phase over the plugins in a fixed order.
 *
 * - `discover` runs for every installed plugin. It must not prompt and must
 *   not write.
 * - `configure` runs only for selected plugins. It may prompt, through
 *   `runPrompts` only.
 * - `afterWrite` runs only for selected plugins, once the config is on disk.
 *   It may prompt and write files, but never installs packages.
 */
export type ThymianInitPhases = {
  discover?: (options: ThymianInitDiscoverOptions) => Promise<Discovery[]>;
  configure?: (
    options: ThymianInitConfigureOptions,
  ) => Promise<ThymianInitConfigureResult>;
  afterWrite?: (
    options: ThymianInitAfterWriteOptions,
  ) => Promise<ThymianInitAfterWriteResult>;
};

/**
 * The `thymian.init` oclif hook: returns the plugin's init phases, which
 * `init` then calls itself, one plugin after the other. `config` is the
 * running CLI's oclif config, through which a phase can run a command.
 */
export type ThymianInitHook = (options: {
  config: Config;
}) => Promise<ThymianInitPhases>;
