import type { OpenAPIV3_1 } from 'openapi-types';
import { describe, expect, it, vi } from 'vitest';

import type { LocMapper } from '../../src/loc-mapper/loc-mapper.js';
import { processRequestBodyObjet } from '../../src/processors/request-body-object.processor.js';
import type { Parameters } from '../../src/processors/utils.js';

const emptyDocument: OpenAPIV3_1.Document = {
  openapi: '3.1.0',
  info: {
    title: 'Test API',
    version: '1.0.0',
  },
  paths: {},
};

class MockLocMapper implements LocMapper {
  locationForOperation = vi.fn();
}

describe('processRequestBodyObjet', () => {
  const mockLocMapper = new MockLocMapper();
  const mockParameters: Parameters = {
    headers: {},
    cookies: {},
    pathParameters: {},
    queryParameters: {},
  };
  const baseContext = {
    path: '/test',
    pathTemplate: '/test',
    method: 'get',
    host: 'localhost',
    port: 8080,
    protocol: 'http' as const,
    sourceName: 'test',
  };

  it('returns a default http-request when requestBodyObject is undefined', () => {
    const result = processRequestBodyObjet(
      undefined,
      mockParameters,
      mockLocMapper,
      baseContext,
      emptyDocument,
    );

    expect(result).toEqual([
      {
        type: 'http-request',
        host: 'localhost',
        port: 8080,
        protocol: 'http',
        path: '/test',
        method: 'get',
        mediaType: '',
        extensions: {
          openapi: {
            operationId: undefined,
          },
        },
        ...mockParameters,
      },
    ]);
  });

  it('processes a valid requestBodyObject with a single supported media type', () => {
    const mockRequestBodyObject: OpenAPIV3_1.RequestBodyObject = {
      required: true,
      content: {
        'application/json': {
          schema: { type: 'object', properties: { key: { type: 'string' } } },
        },
      },
      description: 'Test body object',
    };

    const result = processRequestBodyObjet(
      mockRequestBodyObject,
      mockParameters,
      mockLocMapper,
      {
        ...baseContext,
        operationId: 'testOperation',
      },
      emptyDocument,
    );

    expect(result).toEqual([
      {
        type: 'http-request',
        host: 'localhost',
        port: 8080,
        protocol: 'http',
        path: '/test',
        method: 'get',
        description: 'Test body object',
        bodyRequired: true,
        body: { type: 'object', properties: { key: { type: 'string' } } },
        mediaType: 'application/json',
        extensions: {
          openapi: {
            operationId: 'testOperation',
          },
        },
        location: undefined,
        queryParameters: mockParameters.queryParameters,
        cookies: mockParameters.cookies,
        pathParameters: mockParameters.pathParameters,
        headers: mockParameters.headers,
      },
    ]);
  });

  it('yields one request node per media type, multipart and form ones included', () => {
    const mockRequestBodyObject: OpenAPIV3_1.RequestBodyObject = {
      required: true,
      content: {
        'application/json': { schema: { type: 'object' } },
        'multipart/form-data': {
          schema: {
            type: 'object',
            properties: {
              file: { type: 'string', contentMediaType: 'image/png' },
              tags: { type: 'array', items: { type: 'string' } },
            },
          },
          encoding: {
            file: { contentType: 'image/png' },
            tags: { style: 'form', explode: true },
          },
        },
        'multipart/mixed': { schema: { type: 'object' } },
        'application/x-www-form-urlencoded': {
          schema: {
            type: 'object',
            properties: { name: { type: 'string' } },
          },
          encoding: { name: { style: 'form', explode: false } },
        },
      },
    };

    const result = processRequestBodyObjet(
      mockRequestBodyObject,
      mockParameters,
      mockLocMapper,
      baseContext,
      emptyDocument,
    );

    expect(result.map((node) => node.mediaType)).toEqual([
      'application/json',
      'multipart/form-data',
      'multipart/mixed',
      'application/x-www-form-urlencoded',
    ]);
    expect(result.every((node) => node.bodyRequired)).toBe(true);

    const [json, formData, mixed, urlEncoded] = result;

    expect(json?.encoding).toBeUndefined();
    expect(formData?.encoding).toEqual({
      file: {
        contentType: 'image/png',
        headers: {},
        serializationStyle: { style: 'form', explode: true },
      },
      tags: {
        contentType: undefined,
        headers: {},
        serializationStyle: { style: 'form', explode: true },
      },
    });
    expect(mixed?.encoding).toEqual({});
    expect(urlEncoded?.encoding).toEqual({
      name: {
        contentType: undefined,
        headers: {},
        serializationStyle: { style: 'form', explode: false },
      },
    });
  });

  it.each([
    'application/x-www-form-urlencoded; charset=utf-8',
    'Application/X-WWW-Form-Urlencoded',
  ])('keeps the encoding of a form body spelled %s', (mediaType) => {
    const [node] = processRequestBodyObjet(
      {
        content: {
          [mediaType]: {
            schema: {
              type: 'object',
              properties: { name: { type: 'string' } },
            },
            encoding: { name: { style: 'form', explode: false } },
          },
        },
      },
      mockParameters,
      mockLocMapper,
      baseContext,
      emptyDocument,
    );

    expect(node?.mediaType).toBe(mediaType);
    expect(node?.encoding).toEqual({
      name: {
        contentType: undefined,
        headers: {},
        serializationStyle: { style: 'form', explode: false },
      },
    });
  });

  it('looks up the location by path template and method', () => {
    mockLocMapper.locationForOperation.mockReturnValueOnce({
      path: '/specs/paths/test.yaml',
      position: {
        line: 10,
        column: 5,
        offset: 105,
      },
    });

    const mockRequestBodyObject: OpenAPIV3_1.RequestBodyObject = {
      content: {
        'application/json': {
          schema: { type: 'object', properties: { key: { type: 'string' } } },
        },
      },
    };

    const context = {
      ...baseContext,
      path: '/api/v1/test',
      pathTemplate: '/test',
    };

    const result = processRequestBodyObjet(
      mockRequestBodyObject,
      mockParameters,
      mockLocMapper,
      context,
      emptyDocument,
    );

    expect(mockLocMapper.locationForOperation).toHaveBeenCalledWith(
      '/test',
      'get',
    );
    expect(result[0]?.sourceLocation).toEqual({
      path: '/specs/paths/test.yaml',
      position: {
        line: 10,
        column: 5,
        offset: 105,
      },
    });
  });

  describe('body examples', () => {
    const documentWithExamples: OpenAPIV3_1.Document = {
      ...emptyDocument,
      components: {
        examples: {
          Falcon: { value: { name: 'falcon' } },
        },
      },
    };

    function bodyExamplesOf(
      mediaTypeObject: OpenAPIV3_1.MediaTypeObject,
      document = documentWithExamples,
    ) {
      const [node] = processRequestBodyObjet(
        { content: { 'application/json': mediaTypeObject } },
        mockParameters,
        mockLocMapper,
        baseContext,
        document,
      );

      return node;
    }

    it('resolves the examples in key order and drops one with only an externalValue', () => {
      const node = bodyExamplesOf({
        examples: {
          referenced: { $ref: '#/components/examples/Falcon' },
          external: { externalValue: 'https://example.com/dragon.json' },
          inline: { value: { name: 'dragon' } },
        },
      });

      expect(node?.body).toBeUndefined();
      expect(node?.bodyExamples).toEqual([
        { name: 'falcon' },
        { name: 'dragon' },
      ]);
    });

    it('takes an example alone', () => {
      expect(bodyExamplesOf({ example: '<launch/>' })?.bodyExamples).toEqual([
        '<launch/>',
      ]);
    });

    it('puts the examples entries before the example', () => {
      const node = bodyExamplesOf({
        example: { name: 'starship' },
        examples: { inline: { value: { name: 'dragon' } } },
      });

      expect(node?.bodyExamples).toEqual([
        { name: 'dragon' },
        { name: 'starship' },
      ]);
    });

    it('leaves the field out when there is no usable example', () => {
      const node = bodyExamplesOf({
        examples: {
          external: { externalValue: 'https://example.com/dragon.json' },
        },
      });

      expect(node).not.toHaveProperty('bodyExamples');
    });

    it('fills the field alongside a schema, which keeps its examples', () => {
      const node = bodyExamplesOf({
        schema: { type: 'object' },
        examples: { referenced: { $ref: '#/components/examples/Falcon' } },
        example: { name: 'starship' },
      });

      expect(node?.bodyExamples).toEqual([
        { name: 'falcon' },
        { name: 'starship' },
      ]);
      expect(node?.body).toMatchObject({
        type: 'object',
        examples: [{ name: 'falcon' }, { name: 'starship' }],
      });
    });
  });

  it('returns an empty array when requestBodyObject.content is empty', () => {
    const mockRequestBodyObject: OpenAPIV3_1.RequestBodyObject = {
      content: {},
    };

    const result = processRequestBodyObjet(
      mockRequestBodyObject,
      mockParameters,
      mockLocMapper,
      baseContext,
      emptyDocument,
    );

    expect(result).toEqual([]);
  });
});
