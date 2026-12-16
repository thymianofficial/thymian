import { BaseCliRunCommand } from '@thymian/common-cli';
import { Args } from '@thymian/common-cli/oclif';
import { constant } from '@thymian/core';

import { loadAndTransform } from '../../../load-openapi.js';
import type { OpenApiLoadPayload } from '../../payloads/openapi-load.js';

export default class Load extends BaseCliRunCommand<typeof Load> {
  static override requiresSpecifications = false;

  static override args = {
    content: Args.string({
      description: 'Path to the OpenAPI or Swagger document to convert.',
      required: true,
      ignoreStdin: false,
    }),
  };
  static override description =
    'Convert an OpenAPI or Swagger document to exported Thymian format JSON.';
  static override examples = [
    '<%= config.bin %> <%= command.id %> openapi.yaml',
  ];

  override async run(): Promise<OpenApiLoadPayload> {
    const [, format] = await loadAndTransform(this.args.content, {
      filter: constant(true),
      cwd: this.flags.cwd,
      logger: this.logger,
      serverInfo: {
        port: 8080,
        host: 'localhost',
        protocol: 'http',
        basePath: '',
      },
    });

    const exported = format.export();

    this.log(JSON.stringify(exported));

    return { format: exported };
  }
}
