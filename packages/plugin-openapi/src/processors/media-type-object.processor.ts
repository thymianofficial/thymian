import {
  type Encoding,
  type Parameter,
  type SerializationStyle,
  SerializationStyleBuilder,
  type ThymianSchema,
} from '@thymian/core';
import type { OpenAPIV3_1 as OpenApiV31 } from 'openapi-types';

import { processHeadersObject } from './headers-object.processor.js';
import {
  addExampleToSchema,
  type Draft202012SchemaObject,
  processSchema,
} from './json-schema.processor.js';
import { resolveOpenApiReference } from './openapi-reference-resolver.js';

export function extractSerializationStyle(
  encodingObj: OpenApiV31.EncodingObject,
): SerializationStyle {
  const style = encodingObj.style ?? 'form';
  const explode = encodingObj.explode ?? style === 'form';

  return new SerializationStyleBuilder(
    style as SerializationStyle['style'],
    explode,
  ).build();
}

export function processMediaTypeObject(
  mediaTypeObject: OpenApiV31.MediaTypeObject,
  document: OpenApiV31.Document,
  addEncodings = false,
  isMultipart = false,
): {
  schema?: ThymianSchema;
  examples?: unknown[];
  headers: Record<string, Parameter>;
  encoding?: Encoding;
} {
  const schema = mediaTypeObject.schema
    ? processSchema(mediaTypeObject.schema as Draft202012SchemaObject, {
        document,
      })
    : undefined;

  const examples = collectExamples(mediaTypeObject, document);

  if (schema) {
    examples.forEach((example) => addExampleToSchema(schema, example));
  }

  let headers: Record<string, Parameter> = {};
  if (isMultipart && mediaTypeObject.encoding) {
    Object.values(mediaTypeObject.encoding).forEach((encodingObject) => {
      headers = processHeadersObject(
        encodingObject.headers as Record<
          string,
          OpenApiV31.HeaderObject | OpenApiV31.ReferenceObject
        >,
        document,
      );
    });
  }

  const result: {
    schema?: ThymianSchema;
    examples?: unknown[];
    headers: Record<string, Parameter>;
    encoding?: Encoding;
  } = {
    headers,
    schema,
    ...(examples.length > 0 ? { examples } : {}),
  };

  if (addEncodings) {
    result.encoding = Object.entries(mediaTypeObject.encoding ?? {}).reduce(
      (acc, [propertyName, encodingObj]) => ({
        ...acc,
        [propertyName]: {
          contentType: encodingObj.contentType,
          headers: processHeadersObject(
            encodingObj.headers as Record<
              string,
              OpenApiV31.HeaderObject | OpenApiV31.ReferenceObject
            >,
            document,
          ),
          serializationStyle: extractSerializationStyle(encodingObj),
        },
      }),
      {} as Encoding,
    );
  }

  return result;
}

/**
 * The example values a media type gives, in order: the `examples` entries in
 * key order, then `example`. A `$ref` is resolved; an entry without a `value`
 * (one that has only an `externalValue`) is dropped, since nothing is fetched.
 */
function collectExamples(
  mediaTypeObject: OpenApiV31.MediaTypeObject,
  document: OpenApiV31.Document,
): unknown[] {
  return [
    ...Object.values(mediaTypeObject.examples ?? {}).map(
      (example) =>
        resolveOpenApiReference<OpenApiV31.ExampleObject>(
          example,
          document,
          'example',
        ).value as unknown,
    ),
    mediaTypeObject.example as unknown,
  ].filter((example) => typeof example !== 'undefined');
}
