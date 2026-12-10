import {
  constant,
  type HttpFilterExpression,
  type SerializedThymianFormat,
  type SpecValidationResult,
  ThymianFormat,
  type ThymianNode,
  type ThymianPlugin,
} from '@thymian/core';
import type { OpenAPI } from 'openapi-types';

import { loadAndTransform, validateOpenApi } from './load-openapi.js';
import type { ServerInfo } from './processors/extract-server-info.js';
import type { ExternalRefOptions } from './ref-loaders.js';

export type { ExternalRefOptions } from './ref-loaders.js';

export type OpenApiPluginOptions = {
  externalRefs?: ExternalRefOptions;
};

declare module '@thymian/core' {
  interface ThymianHttpRequest {
    extensions: {
      openapi: {
        operationId?: string;
      };
    };
  }

  interface SecurityScheme {
    extensions: {
      openapi: {
        schemeName: string;
      };
    };
  }

  interface ThymianFormat {
    getNodeByExtension(
      extensionName: 'openapi',
      values: { operationId: string },
    ): ThymianNode | undefined;
  }

  interface ThymianEvents {
    'openapi.document': {
      document: OpenAPI.Document;
      filePath?: string;
    };
  }

  interface ThymianActions {
    'openapi.transform': {
      event: {
        filter?: HttpFilterExpression;
        content: string;
      };
      response: SerializedThymianFormat;
    };
  }
}

export const defaultServerInfo: ServerInfo = {
  port: 8080,
  host: 'localhost',
  protocol: 'http',
  basePath: '',
};

export const openApiPlugin: ThymianPlugin<OpenApiPluginOptions> = {
  name: '@thymian/plugin-openapi',
  version: '0.x',
  options: {
    type: 'object',
    nullable: true,
    properties: {
      externalRefs: {
        type: 'object',
        nullable: true,
        additionalProperties: false,
        description:
          'Limits on the files and URLs a $ref in an OpenAPI document may load. The document passed with --spec is always loaded; these limits apply to what it references.',
        properties: {
          allowedDirectories: {
            type: 'array',
            nullable: true,
            items: { type: 'string' },
            description:
              'Directories a file $ref may resolve into, besides the working directory and the directory of the referencing --spec file. Relative entries resolve against the working directory. Defaults to [].',
          },
          allowedOrigins: {
            type: 'array',
            nullable: true,
            items: { type: 'string' },
            description:
              'Origins (scheme://host[:port]) a URL $ref may be fetched from, besides the origin of a --spec URL. Every redirect must stay on an allowed origin. Defaults to [], so URL $refs are refused.',
          },
          maxSize: {
            type: 'integer',
            minimum: 1,
            nullable: true,
            description:
              'Largest referenced file or response body in bytes. Defaults to 33554432 (32 MiB).',
          },
          timeout: {
            type: 'integer',
            minimum: 1,
            nullable: true,
            description:
              'Milliseconds a URL $ref may take, redirects and body included. Defaults to 10000.',
          },
          maxRedirects: {
            type: 'integer',
            minimum: 0,
            nullable: true,
            description: 'Redirects a URL $ref may follow. Defaults to 5.',
          },
        },
      },
    },
  },
  plugin: async (emitter, logger, opts) => {
    const externalRefs = opts.externalRefs ?? {};

    emitter.onAction('openapi.transform', async ({ content, filter }, ctx) => {
      const [, thymianFormat] = await loadAndTransform(content, {
        logger,
        serverInfo: defaultServerInfo,
        cwd: opts.cwd,
        filter: filter ?? constant(true),
        externalRefs,
      });

      ctx.reply(thymianFormat.export());
    });

    emitter.onAction(
      'core.format.load',
      async ({ inputs, validateSpecs }, ctx) => {
        let format = new ThymianFormat();

        const descriptions = inputs.length
          ? inputs
              .filter((input) => input.type === 'openapi')
              .map((input) => ({
                source: String(input.location),
                sourceName:
                  typeof input.options?.['sourceName'] === 'string'
                    ? input.options['sourceName']
                    : undefined,
                serverInfo:
                  typeof input.options?.['serverInfo'] === 'object' &&
                  input.options['serverInfo'] !== null
                    ? (input.options['serverInfo'] as ServerInfo)
                    : undefined,
              }))
          : [];

        if (descriptions.length === 0) {
          ctx.reply(format.export());
          return;
        }

        for (const description of descriptions) {
          const [document, thymianFormat, filePath] = await loadAndTransform(
            description.source,
            {
              logger,
              format,
              serverInfo: description.serverInfo ?? defaultServerInfo,
              sourceName: description.sourceName,
              cwd: opts.cwd,
              filter: constant(true),
              validateSpecs,
              externalRefs,
            },
          );
          format = thymianFormat;

          emitter.emit('openapi.document', {
            document,
            filePath,
          });
        }

        ctx.reply(format.export());
      },
    );

    emitter.onAction('core.validate-specs', async ({ inputs }, ctx) => {
      const descriptions = inputs
        .filter((input) => input.type === 'openapi')
        .map((input) => ({
          source: String(input.location),
          sourceName:
            typeof input.options?.['sourceName'] === 'string'
              ? input.options['sourceName']
              : undefined,
        }));

      if (descriptions.length === 0) {
        ctx.reply([]);
        return;
      }

      const results: SpecValidationResult[] = [];

      for (const description of descriptions) {
        results.push(
          await validateOpenApi(description.source, {
            cwd: opts.cwd,
            logger,
            sourceName: description.sourceName,
            externalRefs,
          }),
        );
      }

      ctx.reply(results);
    });
  },
};

export default openApiPlugin;

export { searchForOpenApiFiles } from './search-for-openapi-files.js';
