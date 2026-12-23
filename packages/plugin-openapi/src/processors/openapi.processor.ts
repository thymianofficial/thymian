import {
  type HttpFilterExpression,
  isNodeType,
  type Logger,
  ThymianFormat,
  type ThymianHttpRequest,
} from '@thymian/core';
import type { OpenAPIV3_1 as OpenApiV31 } from 'openapi-types';

import { httpFilterExpressionToOperationFilter } from '../http-filter-expression-to-operation-filter.js';
import type { LocMapper } from '../loc-mapper/loc-mapper.js';
import { joinUrlPath } from '../url-path.js';
import {
  defaultServerInfo,
  extractServerInfo,
  type ServerInfo,
  type ServerInfoContext,
} from './extract-server-info.js';
import { processLinkObjectParameters } from './link-object.processor.js';
import { resolveOpenApiReference } from './openapi-reference-resolver.js';
import { processParameterObjects } from './parameter-object.processor.js';
import { processRequestBodyObjet } from './request-body-object.processor.js';
import { processResponsesObject } from './responses-object.processor.js';
import { processSecuritySchemes } from './security-scheme-object.processor.js';
import { mergeParameters, type Parameters } from './utils.js';

export type OpenapiV30ParserOptions = ServerInfo;

export type LinkObjectToProcess = {
  linkObj: OpenApiV31.LinkObject;
  name: string;
  responseIds: string[];
};

export const supportedMethods = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
];

/** A logger that lets each identical `warn` or `debug` message through only once. */
function onceLogger(logger: Logger): Logger {
  const seen = new Set<string>();
  const once =
    (level: 'warn' | 'debug') =>
    (formatter: unknown, ...args: unknown[]) => {
      const key = `${level}:${String(formatter)}`;

      if (!seen.has(key)) {
        seen.add(key);
        logger[level](formatter, ...args);
      }
    };

  return Object.assign(Object.create(logger) as Logger, {
    warn: once('warn'),
    debug: once('debug'),
  });
}

/*
https://swagger.io/specification/v3/
 */
export class OpenapiProcessor {
  private readonly linkObjects: LinkObjectToProcess[] = [];

  private readonly securitySchemeToNodeId: Record<string, string> = {};

  private globalSecuritySchemes: string[] = [];

  private sourceName!: string;

  // Server messages repeat for every operation sharing a server: once per document is enough.
  private serverLogger!: Logger;

  constructor(
    private readonly logger: Logger,
    private readonly options: OpenapiV30ParserOptions | undefined,
    private readonly locMapper: LocMapper,
    private readonly format = new ThymianFormat(),
  ) {}

  private serverInfoContext(): ServerInfoContext {
    return {
      sourceName: this.sourceName,
      fallbackFromUser: this.options !== undefined,
    };
  }

  /**
   * The server of one level of the document: its own servers, with the server inherited
   * from the level above as the fallback for what they leave open, or that inherited
   * server as it is when the level declares none.
   */
  private serverInfoOf(
    servers: OpenApiV31.ServerObject[] | undefined,
    inherited: ServerInfo,
  ): ServerInfo {
    return servers?.length
      ? extractServerInfo(
          servers,
          inherited,
          this.serverLogger,
          this.serverInfoContext(),
        )
      : inherited;
  }

  private processLinkObject(linkObjectToProcess: LinkObjectToProcess): void {
    if (!linkObjectToProcess.linkObj.operationId) {
      return;
    }

    const reqs = this.format.graph.filterNodes(
      (id, attributes) =>
        isNodeType(attributes, 'http-request') &&
        attributes.extensions?.openapi?.operationId ===
          linkObjectToProcess.linkObj.operationId,
    );

    linkObjectToProcess.responseIds.forEach((resId) => {
      reqs.forEach((reqId) => {
        if (
          this.format.graph.hasNode(resId) &&
          this.format.graph.hasNode(reqId)
        ) {
          this.format.addHttpLink(resId, reqId, {
            ...processLinkObjectParameters(
              linkObjectToProcess.linkObj.parameters,
              this.format.getNode(reqId) as ThymianHttpRequest,
            ),
            sourceName: this.sourceName,
          });
        }
      });
    });
  }

  private processOperationObject(
    operationObject: OpenApiV31.OperationObject,
    document: OpenApiV31.Document,
    params: Parameters,
    method: string,
    path: string,
    operationServerInfo: ServerInfo,
  ): void {
    if (operationObject.deprecated) {
      this.logger.debug(
        `Operation with id "${
          operationObject.operationId ?? '(no operationId provided)'
        }" is deprecated but still used by Thymian.`,
      );
    }

    const parameters = mergeParameters(
      params,
      processParameterObjects(operationObject.parameters, document),
    );

    const requests = processRequestBodyObjet(
      operationObject.requestBody
        ? resolveOpenApiReference<OpenApiV31.RequestBodyObject>(
            operationObject.requestBody,
            document,
            'request body',
          )
        : undefined,
      parameters,
      this.locMapper,
      {
        host: operationServerInfo.host,
        port: operationServerInfo.port,
        protocol: operationServerInfo.protocol,
        operationId: operationObject.operationId,
        method,
        path: joinUrlPath(operationServerInfo.basePath, path),
        pathTemplate: path,
        sourceName: this.sourceName,
      },
      document,
    );
    const responsesAndLinks = processResponsesObject(
      operationObject.responses,
      parameters,
      document,
    );

    const sourceLocation = this.locMapper.locationForOperation(path, method);

    const securitySchemes = this.globalSecuritySchemes.length
      ? this.globalSecuritySchemes
      : operationObject.security?.length
        ? operationObject.security
            .map((sec) => Object.keys(sec)[0]!)
            .filter(Boolean)
        : [];

    for (const req of requests) {
      const reqId = this.format.addRequest({
        sourceName: this.sourceName,
        ...req,
      });

      for (const { responses, links } of responsesAndLinks) {
        const responseIds: string[] = [];
        for (const res of responses) {
          const [resId] = this.format.addResponseToRequest(
            reqId,
            {
              ...res,
              sourceLocation,
              sourceName: this.sourceName,
            },
            {
              sourceLocation,
              sourceName: this.sourceName,
            },
          );

          responseIds.push(resId);

          securitySchemes.forEach((scheme) => {
            if (typeof this.securitySchemeToNodeId[scheme] === 'string') {
              this.format.addEdge(reqId, this.securitySchemeToNodeId[scheme], {
                type: 'is-secured',
                sourceName: this.sourceName,
              });
            }
          });
        }

        links.forEach(({ name, linkObj }) => {
          this.linkObjects.push({
            name,
            linkObj,
            responseIds,
          });
        });
      }
    }
  }

  public process(
    document: OpenApiV31.Document,
    filter: HttpFilterExpression,
    sourceName: string = document.info.title,
  ): ThymianFormat {
    this.sourceName = sourceName;
    this.serverLogger = onceLogger(this.logger);
    const filterFn = httpFilterExpressionToOperationFilter(filter);

    const securitySchemes = processSecuritySchemes(
      (document.components?.securitySchemes as Record<
        string,
        OpenApiV31.SecuritySchemeObject | OpenApiV31.ReferenceObject
      >) ?? {},
      document,
    );

    securitySchemes.forEach((scheme) => {
      this.securitySchemeToNodeId[scheme.extensions.openapi.schemeName] =
        this.format.addSecurityScheme({
          ...scheme,
          sourceName: this.sourceName,
        });
    });

    document.security?.forEach((security) => {
      const name = Object.keys(security)[0];

      if (name) {
        this.globalSecuritySchemes.push(name);
      }
    });

    const serverInfo = extractServerInfo(
      document.servers,
      this.options ?? defaultServerInfo,
      this.serverLogger,
      this.serverInfoContext(),
    );

    for (const [path, pathItem] of Object.entries(document.paths ?? {})) {
      if (typeof pathItem === 'undefined') {
        continue;
      }

      const resolvedPathItem =
        resolveOpenApiReference<OpenApiV31.PathItemObject>(
          pathItem,
          document,
          'path item',
        );

      const parameters = processParameterObjects(
        resolvedPathItem.parameters,
        document,
      );

      // Extracted even if no operation inherits it, so a broken one is always reported.
      const pathItemServerInfo = this.serverInfoOf(
        resolvedPathItem.servers,
        serverInfo,
      );

      for (const [method, op] of Object.entries(resolvedPathItem)) {
        if (!supportedMethods.includes(method)) {
          continue;
        }

        const operation = op as OpenApiV31.OperationObject;

        const operationParameters = processParameterObjects(
          operation.parameters,
          document,
        );

        const allParameters = mergeParameters(parameters, operationParameters);

        // The filter sees the server the operation's transactions get.
        const operationServerInfo = this.serverInfoOf(
          operation.servers,
          pathItemServerInfo,
        );

        if (
          filterFn({
            document,
            method,
            params: allParameters,
            path,
            operationObject: operation,
            serverInfo: operationServerInfo,
          })
        ) {
          this.processOperationObject(
            operation,
            document,
            allParameters,
            method,
            path,
            operationServerInfo,
          );
        }
      }
    }

    this.linkObjects.forEach((linkToProcess) =>
      this.processLinkObject(linkToProcess),
    );

    return this.format;
  }
}

export type OperationObjectFilterFn = (
  operationObject: OpenApiV31.OperationObject,
  document: OpenApiV31.Document,
) => boolean;
