import { describe, expect, it } from 'vitest';

import type { ThymianHttpResponse } from '../../../src/format/nodes/http-response.node.js';
import {
  validateBodyForResponse,
  validateJsonBody,
} from '../../../src/http-testing/validate/validate-body.js';

describe('validateJsonBody', () => {
  it('validates payloads against self-contained $defs schemas', () => {
    const response: ThymianHttpResponse = {
      type: 'http-response',
      label: '200 OK',
      sourceName: 'test-source',
      headers: {},
      mediaType: 'application/json',
      statusCode: 200,
      schema: {
        type: 'object',
        required: ['user'],
        properties: {
          user: {
            $ref: '#/$defs/User',
          },
        },
        $defs: {
          User: {
            type: 'object',
            required: ['name'],
            properties: {
              name: { type: 'string' },
            },
          },
        },
      },
    };

    expect(validateJsonBody('{"user":{"name":"Ada"}}', response)).toStrictEqual(
      [
        {
          type: 'assertion-success',
          message: 'Valid response body.',
          timestamp: expect.any(Number),
        },
      ],
    );
  });

  it('reports invalid payloads for self-contained $defs schemas', () => {
    const response: ThymianHttpResponse = {
      type: 'http-response',
      label: '200 OK',
      sourceName: 'test-source',
      headers: {},
      mediaType: 'application/json',
      statusCode: 200,
      schema: {
        type: 'object',
        required: ['user'],
        properties: {
          user: {
            $ref: '#/$defs/User',
          },
        },
        $defs: {
          User: {
            type: 'object',
            required: ['name'],
            properties: {
              name: { type: 'string' },
              age: { type: 'integer' },
            },
          },
        },
      },
    };

    expect(validateJsonBody('{"user":{}}', response)).toStrictEqual([
      {
        type: 'assertion-failure',
        message: 'property "user.name" is required',
        timestamp: expect.any(Number),
      },
    ]);
  });

  it('emits one assertion-failure per schema error', () => {
    const response: ThymianHttpResponse = {
      type: 'http-response',
      label: '200 OK',
      sourceName: 'test-source',
      headers: {},
      mediaType: 'application/json',
      statusCode: 200,
      schema: {
        type: 'object',
        required: ['name', 'email'],
        properties: {
          name: { type: 'string' },
          email: { type: 'string' },
        },
      },
    };

    // The payload is missing both required properties → two distinct errors.
    const results = validateJsonBody('{}', response);

    expect(results).toHaveLength(2);
    expect(results.every((r) => r.type === 'assertion-failure')).toBe(true);
    expect(results.map((r) => r.message)).toEqual(
      expect.arrayContaining([
        'property "name" is required',
        'property "email" is required',
      ]),
    );
  });

  it('reports the expected constraint and actual value for a type mismatch', () => {
    const response: ThymianHttpResponse = {
      type: 'http-response',
      label: '200 OK',
      sourceName: 'test-source',
      headers: {},
      mediaType: 'application/json',
      statusCode: 200,
      schema: {
        type: 'object',
        properties: {
          age: { type: 'integer' },
        },
      },
    };

    expect(validateJsonBody('{"age":1.2}', response)).toStrictEqual([
      {
        type: 'assertion-failure',
        message: 'property "age" must be integer',
        expected: 'integer',
        actual: 1.2,
        timestamp: expect.any(Number),
      },
    ]);
  });

  it('supports recursive schemas without circular in-memory references', () => {
    const response: ThymianHttpResponse = {
      type: 'http-response',
      label: '200 OK',
      sourceName: 'test-source',
      headers: {},
      mediaType: 'application/json',
      statusCode: 200,
      schema: {
        $ref: '#/$defs/Node',
        $defs: {
          Node: {
            type: 'object',
            required: ['name'],
            properties: {
              name: { type: 'string' },
              child: { $ref: '#/$defs/Node' },
            },
          },
        },
      },
    };

    expect(
      validateJsonBody('{"name":"root","child":{"name":"leaf"}}', response),
    ).toStrictEqual([
      {
        type: 'assertion-success',
        message: 'Valid response body.',
        timestamp: expect.any(Number),
      },
    ]);
  });

  it('reports invalid JSON as a single assertion-failure', () => {
    const response: ThymianHttpResponse = {
      type: 'http-response',
      label: '200 OK',
      sourceName: 'test-source',
      headers: {},
      mediaType: 'application/json',
      statusCode: 200,
      schema: { type: 'object' },
    };

    expect(validateJsonBody('{not json', response)).toStrictEqual([
      {
        type: 'assertion-failure',
        message: 'Response body is not valid JSON.',
        timestamp: expect.any(Number),
      },
    ]);
  });

  it('tolerates the OpenAPI xml keyword instead of failing to compile', () => {
    const response: ThymianHttpResponse = {
      type: 'http-response',
      label: '200 OK',
      sourceName: 'test-source',
      headers: {},
      mediaType: 'application/json',
      statusCode: 200,
      schema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            xml: { name: 'animal' },
          },
        },
      } as ThymianHttpResponse['schema'],
    };

    expect(validateJsonBody('{"name":"Ada"}', response)).toStrictEqual([
      {
        type: 'assertion-success',
        message: 'Valid response body.',
        timestamp: expect.any(Number),
      },
    ]);
  });

  it('reports a schema that fails to compile as a defect of the API description', () => {
    const response: ThymianHttpResponse = {
      type: 'http-response',
      label: '200 OK',
      sourceName: 'test-source',
      headers: {},
      mediaType: 'application/json',
      statusCode: 200,
      schema: {
        type: 'object',
        properties: {
          duration: {
            type: 'number',
            'x-precision': 2,
          },
        },
      } as ThymianHttpResponse['schema'],
    };

    expect(validateJsonBody('{"duration":1.5}', response)).toStrictEqual([
      {
        type: 'assertion-failure',
        assertion: 'schema-compilation',
        message:
          'The response schema in the API description document could not be compiled: strict mode: unknown keyword: "x-precision"',
        timestamp: expect.any(Number),
      },
    ]);
  });
});

describe('validateBodyForResponse', () => {
  function responseOf(mediaType: string): ThymianHttpResponse {
    return {
      type: 'http-response',
      label: '200 OK',
      sourceName: 'test-source',
      headers: {},
      mediaType,
      statusCode: 200,
    };
  }

  it.each(['text/html', 'application/xml', 'application/octet-stream'])(
    'skips a %s body, naming the media type and Thymian as the limit',
    (mediaType) => {
      expect(
        validateBodyForResponse('hello', responseOf(mediaType)),
      ).toStrictEqual([
        {
          type: 'skip',
          message: `Skipped: Thymian cannot validate ${mediaType} response bodies yet.`,
          timestamp: expect.any(Number),
        },
      ]);
    },
  );

  it('keeps the informational result when the response documents no content', () => {
    expect(validateBodyForResponse('hello', responseOf(''))).toStrictEqual([
      {
        type: 'info',
        message: 'Non JSON response body cannot be validated.',
        timestamp: expect.any(Number),
        details: '',
      },
    ]);
  });

  it('yields nothing for an empty body', () => {
    expect(
      validateBodyForResponse(undefined, responseOf('text/html')),
    ).toStrictEqual([]);
  });
});
