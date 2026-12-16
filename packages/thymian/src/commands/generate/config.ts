import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

import {
  defaultConfig,
  reportFlag,
  specFlag,
  ThymianBaseCommand,
  wrap,
} from '@thymian/common-cli';
import { Flags, ux } from '@thymian/common-cli/oclif';
import { confirm, input, select } from '@thymian/common-cli/prompts';
import { stringify } from '@thymian/common-cli/yaml';
import {
  type ReportInput,
  type SpecificationInput,
  ThymianBaseError,
} from '@thymian/core';
import { searchForOpenApiFiles } from '@thymian/plugin-openapi';

import type {
  ConfiguredInput,
  GenerateConfigPayload,
} from '../../payloads/generate-config.js';

const DEFAULT_CONFIG_FILENAME = 'thymian.config.yaml';

/** A specification or report input as the payload lists it. */
function asPayloadInput({
  type,
  location,
}: SpecificationInput | ReportInput): ConfiguredInput {
  return { type, location: String(location) };
}

export default class GenerateConfig extends ThymianBaseCommand<
  typeof GenerateConfig
> {
  static override description =
    'Generate a Thymian configuration file for one or more API specifications.';

  static override examples = [
    '<%= config.bin %> generate config',
    '<%= config.bin %> generate config --no-interactive',
    '<%= config.bin %> generate config --output my-api.config.yaml',
    '<%= config.bin %> generate config --for-spec openapi:./petstore.yaml',
    '<%= config.bin %> generate config --for-spec openapi:./petstore.yaml --for-spec openapi:./orders.yaml',
    '<%= config.bin %> generate config --for-spec openapi:./petstore.yaml --for-report spectral:./report.json',
    '<%= config.bin %> generate config --for-spec openapi:./petstore.yaml --overwrite --json',
  ];

  static override flags = {
    cwd: Flags.string({
      default: process.cwd(),
      description: 'Set current working directory.',
    }),
    interactive: Flags.boolean({
      default: true,
      allowNo: true,
      description:
        'Run in interactive mode. Use --no-interactive for automation.',
    }),
    output: Flags.string({
      description:
        'Output path for the generated configuration file. Defaults to thymian.config.yaml in the working directory.',
    }),
    overwrite: Flags.boolean({
      allowNo: true,
      description:
        'Replace the configuration file at the output path if it exists (--overwrite), or keep it and write nothing (--no-overwrite). Without it, the command asks for a new path or before overwriting, and with --no-interactive fails.',
    }),
    ['for-spec']: specFlag({
      description:
        'Specification input in the format <type>:<location>. Skips auto-detection and adds each provided specification directly.',
    }),
    ['for-report']: reportFlag({
      description:
        'External report input in the format <type>:<location> (e.g. spectral:./report.json). Adds a reports entry for `thymian report convert`.',
    }),
  };

  public async run(): Promise<GenerateConfigPayload> {
    const cwd = this.flags.cwd;
    const interactive = this.flags.interactive;
    const overwrite = this.flags.overwrite;

    // Determine output path
    let outputPath = this.flags.output
      ? join(cwd, this.flags.output)
      : join(cwd, DEFAULT_CONFIG_FILENAME);

    // --no-overwrite keeps an existing file: there is nothing to configure.
    if (overwrite === false && existsSync(outputPath)) {
      ux.stderr(
        wrap(
          `Kept the existing configuration file ${relative(cwd, outputPath)}; nothing written.`,
        ),
      );

      return { skipped: [outputPath] };
    }

    // Without --for-spec, the specification comes from auto-detection.
    const forSpec = this.flags['for-spec'] ?? [];
    const detectedFiles =
      forSpec.length > 0 ? undefined : await searchForOpenApiFiles(cwd);

    this.refuseMissingInputs(outputPath, detectedFiles);

    // Continuation flow: if default config exists and no explicit output, offer named config
    if (
      !this.flags.output &&
      overwrite === undefined &&
      existsSync(outputPath)
    ) {
      if (interactive) {
        this.log(wrap(`A configuration file already exists at ${outputPath}.`));
        const customPath = await input({
          message:
            'Enter a path for the new configuration file (e.g. my-api.config.yaml):',
        });

        if (!customPath) {
          this.error('No path provided. Aborting.', { exit: 1 });
        }

        outputPath = join(cwd, customPath);
      } else {
        this.error(
          `Configuration file already exists at ${outputPath}. Use --output to specify a different path, or --overwrite / --no-overwrite.`,
          { exit: 1 },
        );
      }
    }

    // Guard against overwriting an existing file at the resolved output path.
    // The default-config-exists case is already handled above; this covers
    // --output pointing to an existing file or an interactive custom path that
    // already exists. --overwrite answers the question up front.
    const exists = existsSync(outputPath);
    if (exists && overwrite === undefined) {
      if (interactive) {
        const confirmed = await confirm({
          message: `File already exists at ${outputPath}. Overwrite?`,
          default: false,
        });

        if (!confirmed) {
          this.error('Aborted to avoid overwriting existing file.', {
            exit: 1,
          });
        }
      } else {
        this.error(
          `File already exists at ${outputPath}. Use a different --output path, remove the existing file, or pass --overwrite / --no-overwrite.`,
          { exit: 1 },
        );
      }
    }

    // Resolve specification: --for-spec flag takes priority over auto-detection
    let selectedSpecs: SpecificationInput[];

    if (!detectedFiles) {
      selectedSpecs = forSpec;
    } else if (interactive) {
      const selectedPath = await this.selectSpecInteractive(detectedFiles);
      selectedSpecs = [{ type: 'openapi', location: selectedPath }];
    } else {
      if (detectedFiles.length === 0) {
        this.error(
          'No OpenAPI/Swagger files detected. Provide a specification manually with --for-spec.',
          { exit: 1 },
        );
      }

      if (detectedFiles.length > 1) {
        // In non-interactive mode with multiple specs, use the first one
        this.log(
          wrap(
            `Multiple specification files detected. Using the first one: ${detectedFiles[0]}`,
          ),
        );
      }

      selectedSpecs = [{ type: 'openapi', location: detectedFiles[0]! }];
    }

    const reports = this.flags['for-report'] ?? [];

    // Build config from defaults; the reports key only appears when requested
    const config = {
      ...defaultConfig,
      specifications: selectedSpecs,
      ...(reports.length > 0 ? { reports } : {}),
    };

    // Generate well-commented YAML
    const yamlContent = this.generateCommentedConfig(
      config,
      selectedSpecs,
      reports,
    );

    await writeFile(outputPath, yamlContent, { encoding: 'utf-8' });

    ux.stderr(
      wrap(
        `${ux.colorize('green', 'Configuration written to')} ${relative(cwd, outputPath)}`,
      ),
    );

    return {
      ...(exists ? { changed: [outputPath] } : { wrote: [outputPath] }),
      specifications: selectedSpecs.map(asPayloadInput),
      reports: reports.map(asPayloadInput),
      ...(detectedFiles ? { detectedSpecifications: detectedFiles } : {}),
    };
  }

  /**
   * Every input a prompt would ask for and no flag supplies: under `--json`
   * it ends the run in one error naming all of their flags. Without `--json`
   * the prompts ask, as they always did. `--no-interactive` asks nothing, so
   * nothing is missing.
   */
  private refuseMissingInputs(
    outputPath: string,
    detectedFiles: string[] | undefined,
  ): void {
    if (!this.jsonEnabled() || !this.flags.interactive) {
      return;
    }

    const outputExists =
      this.flags.overwrite === undefined && existsSync(outputPath);
    const candidates = (detectedFiles ?? []).map(
      (file) => `--for-spec openapi:${file}`,
    );

    const missing = [
      {
        flags: this.flags.output
          ? '--overwrite or --no-overwrite'
          : '--output, --overwrite or --no-overwrite',
        suggestions: [
          ...(this.flags.output
            ? []
            : ['--output <path>, to write a new configuration file']),
          `--overwrite, to replace ${relative(this.flags.cwd, outputPath)}, or --no-overwrite, to keep it`,
        ],
        when: outputExists,
      },
      {
        flags: '--for-spec',
        suggestions: [
          candidates.length > 0
            ? `${candidates.join(' or ')}, the specification to configure`
            : '--for-spec <type>:<location>, the specification to configure',
          ...(candidates.length > 0
            ? [
                `--no-interactive, to configure ${candidates.length > 1 ? 'the first detected specification' : 'the detected specification'}`,
              ]
            : []),
        ],
        when: detectedFiles !== undefined,
      },
    ].filter(({ when }) => when);

    if (missing.length === 0) {
      return;
    }

    throw new ThymianBaseError(
      `Missing ${missing.map(({ flags }) => flags).join(', ')}: under --json, the command asks nothing.`,
      {
        name: 'MissingInputError',
        suggestions: missing.flatMap(({ suggestions }) => suggestions),
      },
    );
  }

  private async selectSpecInteractive(
    detectedFiles: string[],
  ): Promise<string> {
    if (detectedFiles.length === 0) {
      // No files detected — ask for manual entry
      this.log(wrap('No OpenAPI/Swagger specification files detected.'));
      const manualPath = await input({
        message: 'Enter the path to your OpenAPI specification file:',
      });

      if (!manualPath) {
        this.error('No specification path provided. Aborting.', { exit: 1 });
      }

      return manualPath;
    }

    if (detectedFiles.length === 1) {
      // Single file — confirm
      const useDetected = await confirm({
        message: `Detected specification: ${detectedFiles[0]}. Use this file?`,
        default: true,
      });

      if (useDetected) {
        return detectedFiles[0]!;
      }

      // User declined — ask for manual entry
      const manualPath = await input({
        message: 'Enter the path to your OpenAPI specification file:',
      });

      if (!manualPath) {
        this.error('No specification path provided. Aborting.', { exit: 1 });
      }

      return manualPath;
    }

    // Multiple files — selection list
    const selected = await select({
      message: 'Multiple specification files detected. Select one:',
      choices: detectedFiles.map((file) => ({
        name: file,
        value: file,
      })),
    });

    return selected;
  }

  private generateCommentedConfig(
    config: typeof defaultConfig & {
      specifications: SpecificationInput[];
      reports?: ReportInput[];
    },
    specifications: SpecificationInput[],
    reports: ReportInput[],
  ): string {
    const yaml = stringify(config);
    const inputCommentLines = specifications.map(
      (spec) =>
        `# Specification: ${spec.type.replaceAll(/[\n\r]/g, '')}:${String(spec.location).replaceAll(/[\n\r]/g, '')}`,
    );
    inputCommentLines.push(
      ...reports.map(
        (report) =>
          `# Report input: ${report.type.replaceAll(/[\n\r]/g, '')}:${String(report.location).replaceAll(/[\n\r]/g, '')}`,
      ),
    );

    // Prepend a comment header explaining the config
    const header = [
      '# Thymian Configuration',
      '# Generated by `thymian generate config`',
      '#',
      ...inputCommentLines,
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

    return header + yaml;
  }
}
