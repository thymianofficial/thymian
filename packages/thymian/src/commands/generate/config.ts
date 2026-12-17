import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

import {
  defaultConfig,
  reportFlag,
  specFlag,
  ThymianBaseCommand,
  trafficFlag,
  wrap,
} from '@thymian/common-cli';
import { Flags, ux } from '@thymian/common-cli/oclif';
import { stringify } from '@thymian/common-cli/yaml';
import type {
  ReportInput,
  SpecificationInput,
  TrafficInput,
} from '@thymian/core';

import { configHeader } from '../../config-header.js';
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
    ['for-traffic']: trafficFlag({
      description:
        'Traffic input in the format <type>:<location> (e.g. har:./traffic.har). Adds a traffic entry for `thymian analyze`; repeat it for several.',
      helpGroup: undefined,
    }),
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
      traffic,
      ...(reports.length > 0 ? { reports } : {}),
    };

    await writeFile(
      outputPath,
      configHeader('thymian generate config', {
        specifications,
        traffic,
        reports,
      }) + stringify(config),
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
}
