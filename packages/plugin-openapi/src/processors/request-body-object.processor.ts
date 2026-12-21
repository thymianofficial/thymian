import { type PartialBy, type ThymianHttpRequest } from '@thymian/core';
import type { OpenAPIV3_1 as OpenApiV31 } from 'openapi-types';

import type { LocMapper } from '../loc-mapper/loc-mapper.js';
import { processMediaTypeObject } from './media-type-object.processor.js';
import type { Parameters } from './utils.js';

export function processRequestBodyObjet(
  requestBodyObject: OpenApiV31.RequestBodyObject | undefined,
  parameters: Parameters,
  locMapper: LocMapper,
  context: {
    path: string;
    pathTemplate: string;
    operationId?: string;
    method: string;
    host: string;
    port: number;
    protocol: 'http' | 'https';
    sourceName: string;
  },
  document: OpenApiV31.Document,
): PartialBy<ThymianHttpRequest, 'label' | 'sourceName'>[] {
  if (!requestBodyObject) {
    return [
      {
        type: 'http-request',
        host: context.host,
        port: context.port,
        protocol: context.protocol,
        path: context.path,
        method: context.method,
        mediaType: '',
        extensions: {
          openapi: {
            operationId: context.operationId,
          },
        },
        ...parameters,
      },
    ];
  }

  // Every declared media type is a request node, multipart and form ones
  // included: a recorded upload must match the Operation that documents it.
  // Neither is validated or sampled yet — the request-body rule skips them and
  // the sampler leaves a body it cannot generate to a `defineSample` hook — so
  // the `encoding` the description gives is kept for whoever does.
  return Object.entries(requestBodyObject.content ?? {}).map(
    ([mediaType, mediaTypeObject]) => {
      const isMultipart = /^multipart\/.*/i.test(mediaType);
      // Matched on the essence, as multipart is: a description may spell the
      // form media type with parameters or in another case.
      const addEncoding =
        /^application\/x-www-form-urlencoded\s*(;|$)/i.test(mediaType) ||
        isMultipart;

      const { schema, examples, encoding } = processMediaTypeObject(
        mediaTypeObject,
        document,
        addEncoding,
        isMultipart,
      );

      const sourceLocation = locMapper.locationForOperation(
        context.pathTemplate,
        context.method,
      );

      return {
        type: 'http-request',
        host: context.host,
        port: context.port,
        protocol: context.protocol,
        path: context.path,
        method: context.method,
        description: requestBodyObject.description,
        bodyRequired: requestBodyObject.required ?? false,
        body: schema,
        ...(examples ? { bodyExamples: examples } : {}),
        mediaType,
        ...(encoding ? { encoding } : {}),
        extensions: {
          openapi: {
            operationId: context.operationId,
          },
        },
        sourceLocation,
        queryParameters: parameters.queryParameters,
        cookies: parameters.cookies,
        pathParameters: parameters.pathParameters,
        headers: {
          ...parameters.headers,
          // ...headers, TODO
        },
      } satisfies PartialBy<ThymianHttpRequest, 'label' | 'sourceName'>;
    },
  );
}
