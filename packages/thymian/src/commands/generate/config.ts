import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

import {
  defaultConfig,
  parseTrafficFlag,
  reportFlag,
  specFlag,
  ThymianBaseCommand,
  wrap,
} from '@thymian/common-cli';
import { Flags, ux } from '@thymian/common-cli/oclif';
import { stringify } from '@thymian/common-cli/yaml';
import type {
  ReportInput,
  SpecificationInput,
  TrafficInput,
} from '@thymian/core';

import type {
  ConfiguredInput,
  GenerateConfigPayload,
} from '../../payloads/generate-config.js';

const DEFAULT_CONFIG_FILENAME = 'thymian.config.yaml';

type Input = SpecificationInput | TrafficInput | ReportInput;

/** An input as the payload lists it. */
function asPayloadInput({ type, location }: Input): ConfiguredInput {
  return { type, location: String(location) };
}

/** An input as the header comment names it, on one line. */
function asCommentValue({ type, location }: Input): string {
  return `${type}:${String(location)}`.replaceAll(/[\n\r]/g, '');
}

export default class GenerateConfig extends ThymianBaseCommand<
  typeof GenerateConfig
> {
  static override description =
    'Write a Thymian configuration file from the specifications, traffic and reports you pass. It asks nothing and searches nothing; for a guided setup, use `thymian init`.';

  static override examples = [
    '<%= config.bin %> generate config --for-spec openapi:./petstore.yaml',
    '<%= config.bin %> generate config --for-spec openapi:./petstore.yaml --for-spec openapi:./orders.yaml',
    '<%= config.bin %> generate config --for-spec openapi:./petstore.yaml --for-traffic har:./recording.har',
    '<%= config.bin %> generate config --for-spec openapi:./petstore.yaml --for-report spectral:./report.json',
    '<%= config.bin %> generate config --for-spec openapi:./petstore.yaml --output my-api.config.yaml --force',
  ];

  static override flags = {
    cwd: Flags.string({
      default: process.cwd(),
      description: 'Set current working directory.',
    }),
    output: Flags.string({
      description:
        'Output path for the generated configuration file. Defaults to thymian.config.yaml in the working directory.',
    }),
    force: Flags.boolean({
      default: false,
      description:
        'Overwrite the configuration file at the output path if it exists. Without it, the command fails and writes nothing.',
    }),
    ['for-spec']: specFlag({
      description:
        'Specification input in the format <type>:<location> (e.g. openapi:./petstore.yaml). Required; repeat it for several specifications.',
    }),
    ['for-traffic']: Flags.custom<TrafficInput>({
      description:
        'Traffic input in the format <type>:<location> (e.g. har:./traffic.har). Adds a traffic entry for `thymian analyze`; repeat it for several.',
      multiple: true,
      helpValue: 'type:location',
      parse: async (input) => parseTrafficFlag(input),
    })(),
    ['for-report']: reportFlag({
      description:
        'External report input in the format <type>:<location> (e.g. spectral:./report.json). Adds a reports entry for `thymian report convert`.',
    }),
  };

  public async run(): Promise<GenerateConfigPayload> {
    const { cwd, force } = this.flags;
    const specifications = this.flags['for-spec'] ?? [];
    const traffic = this.flags['for-traffic'] ?? [];
    const reports = this.flags['for-report'] ?? [];

    if (specifications.length === 0) {
      this.error(
        'Missing --for-spec: generate config writes only the specifications you pass.',
        {
          exit: 1,
          suggestions: [
            'Pass --for-spec <type>:<location>, e.g. --for-spec openapi:./openapi.yaml',
            'Or run `thymian init` for a guided setup that finds your specifications.',
          ],
        },
      );
    }

    const outputPath = join(cwd, this.flags.output ?? DEFAULT_CONFIG_FILENAME);
    const exists = existsSync(outputPath);

    if (exists && !force) {
      this.error(
        `Configuration file already exists at ${relative(cwd, outputPath)}; pass --force to overwrite it.`,
        {
          exit: 1,
          suggestions: [
            '--force, to overwrite it',
            '--output <path>, to write a new configuration file',
          ],
        },
      );
    }

    const config = {
      ...defaultConfig,
      specifications,
      ...(traffic.length > 0 ? { traffic } : {}),
      ...(reports.length > 0 ? { reports } : {}),
    };

    await writeFile(
      outputPath,
      this.header(specifications, traffic, reports) + stringify(config),
      { encoding: 'utf-8' },
    );

    ux.stderr(
      wrap(
        `${ux.colorize('green', 'Configuration written to')} ${relative(cwd, outputPath)}`,
      ),
    );

    return {
      ...(exists ? { changed: [outputPath] } : { wrote: [outputPath] }),
      specifications: specifications.map(asPayloadInput),
      traffic: traffic.map(asPayloadInput),
      reports: reports.map(asPayloadInput),
    };
  }

  /** The comment header that explains the configuration file. */
  private header(
    specifications: SpecificationInput[],
    traffic: TrafficInput[],
    reports: ReportInput[],
  ): string {
    return [
      '# Thymian Configuration',
      '# Generated by `thymian generate config`',
      '#',
      ...specifications.map(
        (spec) => `# Specification: ${asCommentValue(spec)}`,
      ),
      ...traffic.map((entry) => `# Traffic: ${asCommentValue(entry)}`),
      ...reports.map((report) => `# Report input: ${asCommentValue(report)}`),
      '#',
      '# Each `ruleSets` entry may be a bare package name (which uses that',
      "# package's `recommended` profile — the curated, noise-tuned defaults)",
      '# or an object `{ name, profile }` to opt into `strict` (spec-faithful',
      '# shipped defaults) or `minimal`.',
      '#',
      '# For documentation, see: https://thymian.dev/references/configuration/',
      '#',
      '# Run `thymian lint` to validate your API specification.',
      '# Run `thymian test` to test a live API against the specification.',
      ...(reports.length > 0
        ? [
            '# Run `thymian report convert` to import the configured external reports.',
          ]
        : []),
      '#',
      '',
    ].join('\n');
  }
}
