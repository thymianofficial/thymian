import { describe, expect, it } from 'vitest';

import {
  type ApiKeySecurityScheme,
  type HttpRequest,
  type HttpResponse,
  type PartialBy,
  type SerializedThymianFormat,
  ThymianFormat,
  type ThymianHttpRequest,
  type ThymianHttpResponse,
} from '../../src/index.js';

function setSourceOnAllElements(
  exported: SerializedThymianFormat,
  path: string,
) {
  for (const element of [...exported.nodes, ...exported.edges]) {
    if (!element.attributes) {
      throw new Error('exported element has no attributes');
    }
    element.attributes.sourceName = path;
    element.attributes.sourceLocation = { path };
  }
}

type TransactionFixture = [
  PartialBy<ThymianHttpRequest, 'label' | 'sourceName'>,
  PartialBy<ThymianHttpResponse, 'label' | 'sourceName'>,
];

describe('ThymianFormat', () => {
  const transactions: [TransactionFixture, ...TransactionFixture[]] = [
    [
      {
        type: 'http-request',
        host: 'localhost',
        port: 8080,
        protocol: 'http',
        path: '/hello',
        method: 'get',
        headers: {
          'x-api-key': {
            required: true,
            schema: {
              type: 'string',
            },
            style: {
              explode: false,
              style: 'label',
            },
          },
        },
        queryParameters: {},
        cookies: {},
        pathParameters: {},
        mediaType: '',
        label: '',
      },
      {
        type: 'http-response',
        headers: {},
        mediaType: 'text/plain',
        statusCode: 200,
      },
    ],
  ];

  it('should be identical for identical sources', () => {
    const format1 = new ThymianFormat();
    const format2 = new ThymianFormat();

    for (const transaction of transactions) {
      format1.addHttpTransaction(transaction[0], transaction[1], '');
      format2.addHttpTransaction(transaction[0], transaction[1], '');
    }

    expect(format1.export()).toMatchObject(format2.export());
  });

  it('should not be identically for different sources', () => {
    const format1 = new ThymianFormat();
    const format2 = new ThymianFormat();

    for (const transaction of transactions) {
      format1.addHttpTransaction(transaction[0], transaction[1], '');
      format2.addHttpTransaction(
        transaction[0],
        {
          ...transaction[1],
          mediaType: 'application/json',
        },
        '',
      );
    }

    expect(format1.export()).not.toMatchObject(format2.export());
  });

  it('should produce same hash for identical sources', () => {
    const format1 = new ThymianFormat();
    const format2 = new ThymianFormat();

    for (const transaction of transactions) {
      format1.addHttpTransaction(transaction[0], transaction[1], '');
      format2.addHttpTransaction(transaction[0], transaction[1], '');
    }

    expect(format1.toHash()).toBe(format2.toHash());
  });

  it('should not produce same hash for different sources', () => {
    const format1 = new ThymianFormat();
    const format2 = new ThymianFormat();

    for (const transaction of transactions) {
      format1.addHttpTransaction(transaction[0], transaction[1], '');
      format2.addHttpTransaction(
        transaction[0],
        {
          ...transaction[1],
          mediaType: 'application/json',
        },
        '',
      );
    }

    expect(format1.toHash()).not.toBe(format2.toHash());
  });

  describe('fromHttpTransactions', () => {
    it('should create a valid ThymianFormat graph for given HTTP transactions', () => {
      const transactions: [HttpRequest, HttpResponse][] = [
        [
          { origin: 'https://api.example.com', path: '/users', method: 'GET' },
          {
            statusCode: 200,
            headers: {},
            body: '[]',
            trailers: {},
            duration: 50,
          },
        ],
        [
          { origin: 'https://api.example.com', path: '/posts', method: 'POST' },
          {
            statusCode: 201,
            headers: {},
            body: '{}',
            trailers: {},
            duration: 75,
          },
        ],
      ];

      const thymianFormat = ThymianFormat.fromHttpTransactions(
        transactions,
        '',
      );
      expect(thymianFormat).toBeInstanceOf(ThymianFormat);

      const httpTransactions = thymianFormat.getThymianHttpTransactions();
      expect(httpTransactions.length).toBe(2);
    });

    it('should handle invalid transactions gracefully', () => {
      const transactions = [
        // Missing response in a transaction
        [
          { origin: 'https://api.example.com', path: '/users', method: 'GET' },
          null,
        ],
      ];

      expect(() =>
        ThymianFormat.fromHttpTransactions(
          transactions as [HttpRequest, HttpResponse][],
          '',
        ),
      ).toThrow();
    });
  });

  describe('matchTransaction', () => {
    function createParameterizedFormat() {
      const format = new ThymianFormat();
      const [, , transactionId] = format.addHttpTransaction(
        {
          type: 'http-request',
          host: 'api.example.com',
          port: 443,
          protocol: 'https',
          path: '/users/{id}',
          method: 'GET',
          headers: {},
          queryParameters: {},
          cookies: {},
          pathParameters: {
            id: {
              required: true,
              schema: {
                type: 'integer',
              },
              style: {
                explode: false,
                style: 'simple',
              },
            },
          },
          mediaType: '',
          label: '',
        },
        {
          type: 'http-response',
          headers: {
            'content-type': {
              required: true,
              schema: {
                type: 'string',
              },
              style: {
                explode: false,
                style: 'simple',
              },
            },
          },
          mediaType: 'application/json',
          statusCode: 200,
        },
        'test-source',
      );

      return { format, transactionId };
    }

    it('should match a transaction by templated path while keeping other constraints', () => {
      const { format, transactionId } = createParameterizedFormat();

      const result = format.matchTransaction(
        {
          origin: 'https://api.example.com',
          path: '/users/not-a-number',
          method: 'get',
          headers: {},
        },
        {
          statusCode: 200,
          headers: {
            'content-type': 'application/json',
          },
          trailers: {},
          duration: 42,
        },
      );

      expect(result).toBeDefined();
      expect(result?.[0]).toBe(transactionId);
    });

    it('should still match exact paths', () => {
      const { format, transactionId } = createParameterizedFormat();

      const result = format.matchTransaction(
        {
          origin: 'https://api.example.com',
          path: '/users/{id}',
          method: 'get',
          headers: {},
        },
        {
          statusCode: 200,
          headers: {
            'content-type': 'application/json',
          },
          trailers: {},
          duration: 42,
        },
      );

      expect(result).toBeDefined();
      expect(result?.[0]).toBe(transactionId);
    });

    it('should not match a transaction when the method differs', () => {
      const { format } = createParameterizedFormat();

      const result = format.matchTransaction(
        {
          origin: 'https://api.example.com',
          path: '/users/123',
          method: 'post',
          headers: {},
        },
        {
          statusCode: 200,
          headers: {
            'content-type': 'application/json',
          },
          trailers: {},
          duration: 42,
        },
      );

      expect(result).toBeUndefined();
    });

    it('should ignore charset parameter', () => {
      const format = new ThymianFormat();

      const [, , transactionId] = format.addHttpTransaction(
        {
          cookies: {},
          headers: {},
          host: 'localhost',
          label: '',
          mediaType: '',
          method: 'get',
          path: '/api/users',
          pathParameters: {},
          port: 3000,
          protocol: 'http',
          queryParameters: {},
          sourceName: '',
          type: 'http-request',
        },
        {
          headers: {},
          label: '',
          mediaType: 'application/json',
          sourceName: '',
          statusCode: 200,
          type: 'http-response',
          schema: { type: 'object', properties: { name: { type: 'string' } } },
        },
        '',
      );

      const [matchedTransactionID] =
        format.matchTransaction(
          {
            method: 'get',
            origin: 'http://localhost:3000',
            path: '/api/users',
            headers: {},
            body: undefined,
          },
          {
            statusCode: 200,
            headers: {
              'content-type': 'application/json; charset=utf-8',
            },
            body: '{"name": "matthyk"}',
            bodyEncoding: undefined,
            trailers: {},
            duration: 0,
          },
        ) ?? [];

      expect(matchedTransactionID).toEqual(transactionId);
    });

    it('should match a transaction with a different origin when it is the only candidate', () => {
      const { format, transactionId } = createParameterizedFormat();

      const result = format.matchTransaction(
        {
          origin: 'https://other.example.com',
          path: '/users/123',
          method: 'get',
          headers: {},
        },
        {
          statusCode: 200,
          headers: {
            'content-type': 'application/json',
          },
          trailers: {},
          duration: 42,
        },
      );

      expect(result).toBeDefined();
      expect(result?.[0]).toBe(transactionId);
    });

    it('should not match a transaction when the response status differs', () => {
      const { format } = createParameterizedFormat();

      const result = format.matchTransaction(
        {
          origin: 'https://api.example.com',
          path: '/users/123',
          method: 'get',
          headers: {},
        },
        {
          statusCode: 404,
          headers: {
            'content-type': 'application/json',
          },
          trailers: {},
          duration: 42,
        },
      );

      expect(result).toBeUndefined();
    });

    it('should not match a transaction when the request media type differs', () => {
      const format = new ThymianFormat();
      format.addHttpTransaction(
        {
          type: 'http-request',
          host: 'api.example.com',
          port: 443,
          protocol: 'https',
          path: '/users/{id}',
          method: 'POST',
          headers: {},
          queryParameters: {},
          cookies: {},
          pathParameters: {},
          mediaType: 'application/json',
          label: '',
        },
        {
          type: 'http-response',
          headers: {},
          mediaType: 'application/json',
          statusCode: 200,
        },
        'test-source',
      );

      const result = format.matchTransaction(
        {
          origin: 'https://api.example.com',
          path: '/users/123',
          method: 'post',
          headers: {
            'content-type': 'text/plain',
          },
          body: 'hello',
        },
        {
          statusCode: 200,
          headers: {
            'content-type': 'application/json',
          },
          trailers: {},
          duration: 42,
        },
      );

      expect(result).toBeUndefined();
    });

    it('should not match a transaction when the response media type differs', () => {
      const { format } = createParameterizedFormat();

      const result = format.matchTransaction(
        {
          origin: 'https://api.example.com',
          path: '/users/123',
          method: 'get',
          headers: {},
        },
        {
          statusCode: 200,
          headers: {
            'content-type': 'text/plain',
          },
          trailers: {},
          duration: 42,
        },
      );

      expect(result).toBeUndefined();
    });

    it('should not match when origin fallback produces multiple candidates', () => {
      const format = new ThymianFormat();

      format.addHttpTransaction(
        {
          type: 'http-request',
          host: 'api-a.example.com',
          port: 443,
          protocol: 'https',
          path: '/users/{id}',
          method: 'GET',
          headers: {},
          queryParameters: {},
          cookies: {},
          pathParameters: {},
          mediaType: '',
          label: '',
        },
        {
          type: 'http-response',
          headers: {},
          mediaType: 'application/json',
          statusCode: 200,
        },
        'test-source-a',
      );

      format.addHttpTransaction(
        {
          type: 'http-request',
          host: 'api-b.example.com',
          port: 443,
          protocol: 'https',
          path: '/users/{id}',
          method: 'GET',
          headers: {},
          queryParameters: {},
          cookies: {},
          pathParameters: {},
          mediaType: '',
          label: '',
        },
        {
          type: 'http-response',
          headers: {},
          mediaType: 'application/json',
          statusCode: 200,
        },
        'test-source-b',
      );

      const result = format.matchTransaction(
        {
          origin: 'https://other.example.com',
          path: '/users/123',
          method: 'get',
          headers: {},
        },
        {
          statusCode: 200,
          headers: {
            'content-type': 'application/json',
          },
          trailers: {},
          duration: 42,
        },
      );

      expect(result).toBeUndefined();
    });
  });

  describe('resolveTransaction', () => {
    type RequestNode = PartialBy<ThymianHttpRequest, 'label' | 'sourceName'>;
    type ResponseNode = PartialBy<ThymianHttpResponse, 'label' | 'sourceName'>;

    function requestNode(overrides: Partial<RequestNode> = {}): RequestNode {
      return {
        type: 'http-request',
        host: 'api.example.com',
        port: 443,
        protocol: 'https',
        path: '/v2/clock',
        method: 'post',
        headers: {},
        queryParameters: {},
        cookies: {},
        pathParameters: {},
        mediaType: 'application/json',
        ...overrides,
      };
    }

    function responseNode(
      statusCode: number | 'default',
      mediaType = 'application/json',
    ): ResponseNode {
      return { type: 'http-response', headers: {}, mediaType, statusCode };
    }

    function observedRequest(
      overrides: Partial<HttpRequest> = {},
    ): HttpRequest {
      return {
        origin: 'https://api.example.com',
        path: '/v2/clock',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        ...overrides,
      };
    }

    function observedResponse(
      statusCode: number,
      contentType = 'application/json',
    ): HttpResponse {
      return {
        statusCode,
        headers: { 'content-type': contentType },
        trailers: {},
        duration: 1,
      };
    }

    it('resolves a fully documented pair to its transaction', () => {
      const format = new ThymianFormat();
      const [reqId, resId, transactionId] = format.addHttpTransaction(
        requestNode(),
        responseNode(200),
        'src',
      );

      expect(
        format.resolveTransaction(observedRequest(), observedResponse(200)),
      ).toEqual({
        kind: 'matched',
        transactionId,
        requestId: reqId,
        responseId: resId,
      });
    });

    it('reports an unknown operation when no request node matches', () => {
      const format = new ThymianFormat();
      format.addHttpTransaction(requestNode(), responseNode(200), 'src');

      expect(
        format.resolveTransaction(
          observedRequest({ method: 'DELETE' }),
          observedResponse(200),
        ),
      ).toEqual({ kind: 'unknown-operation' });
      expect(
        format.resolveTransaction(
          observedRequest({ path: '/v2/unknown' }),
          observedResponse(200),
        ),
      ).toEqual({ kind: 'unknown-operation' });
    });

    it('reports an undocumented status with the documented statuses in numeric order', () => {
      const format = new ThymianFormat();
      const [reqId] = format.addHttpTransaction(
        requestNode(),
        responseNode(404),
        'src',
      );
      format.addHttpTransaction(requestNode(), responseNode(200), 'src');
      format.addHttpTransaction(
        requestNode(),
        responseNode(200, 'text/plain'),
        'src',
      );
      format.addHttpTransaction(requestNode(), responseNode(201), 'src');

      expect(
        format.resolveTransaction(observedRequest(), observedResponse(500)),
      ).toEqual({
        kind: 'undocumented-response',
        requestId: reqId,
        undocumented: 'status',
        documentedStatuses: [200, 201, 404],
      });
    });

    it('validates a response that only default covers against default', () => {
      const format = new ThymianFormat();
      format.addHttpTransaction(requestNode(), responseNode(200), 'src');
      const [reqId, resId, transactionId] = format.addHttpTransaction(
        requestNode(),
        responseNode('default'),
        'src',
      );

      expect(
        format.resolveTransaction(observedRequest(), observedResponse(503)),
      ).toEqual({
        kind: 'matched',
        transactionId,
        requestId: reqId,
        responseId: resId,
      });
    });

    it('treats response declarations that differ only in parameters as a tie', () => {
      const format = new ThymianFormat();
      const [reqId] = format.addHttpTransaction(
        requestNode(),
        responseNode(200),
        'src',
      );
      format.addResponseToRequest(reqId, {
        type: 'http-response',
        headers: {},
        mediaType: 'application/json; charset=utf-8',
        statusCode: 200,
        sourceName: 'src',
      });

      expect(
        format.resolveTransaction(observedRequest(), observedResponse(200)),
      ).toEqual({ kind: 'unknown-operation' });
    });

    it('does not fall back to default when a documented status misses the media type', () => {
      const format = new ThymianFormat();
      const [reqId] = format.addHttpTransaction(
        requestNode(),
        responseNode(400, 'application/problem+json'),
        'src',
      );
      format.addHttpTransaction(
        requestNode(),
        responseNode('default', 'text/html'),
        'src',
      );

      expect(
        format.resolveTransaction(
          observedRequest(),
          observedResponse(400, 'text/html'),
        ),
      ).toEqual({
        kind: 'undocumented-response',
        requestId: reqId,
        undocumented: 'media-type',
        statusCode: 400,
        documentedMediaTypes: ['application/problem+json'],
      });
    });

    it('reports a media-type miss against default with the media types default documents', () => {
      const format = new ThymianFormat();
      const [reqId] = format.addHttpTransaction(
        requestNode(),
        responseNode('default', 'application/problem+json'),
        'src',
      );

      expect(
        format.resolveTransaction(
          observedRequest(),
          observedResponse(500, 'text/html'),
        ),
      ).toEqual({
        kind: 'undocumented-response',
        requestId: reqId,
        undocumented: 'media-type',
        statusCode: 'default',
        documentedMediaTypes: ['application/problem+json'],
      });
    });

    it('resolves the operation by its concrete path before a template that documents the observed status', () => {
      const format = new ThymianFormat();
      const [concreteReqId] = format.addHttpTransaction(
        requestNode({ method: 'get', mediaType: '', path: '/users/me' }),
        responseNode(200),
        'src',
      );
      format.addHttpTransaction(
        requestNode({ method: 'get', mediaType: '', path: '/users/{id}' }),
        responseNode(404),
        'src',
      );

      expect(
        format.resolveTransaction(
          observedRequest({ method: 'GET', path: '/users/me', headers: {} }),
          observedResponse(404),
        ),
      ).toEqual({
        kind: 'undocumented-response',
        requestId: concreteReqId,
        undocumented: 'status',
        documentedStatuses: [200],
      });
    });

    it('resolves the operation through the relaxed origin tier for an undocumented response', () => {
      const format = new ThymianFormat();
      const [reqId] = format.addHttpTransaction(
        requestNode(),
        responseNode(200),
        'src',
      );

      expect(
        format.resolveTransaction(
          observedRequest({ origin: 'https://other.example.com' }),
          observedResponse(418),
        ),
      ).toMatchObject({ kind: 'undocumented-response', requestId: reqId });
    });

    it('treats ambiguous operations at a tier as unknown', () => {
      const format = new ThymianFormat();
      format.addHttpTransaction(
        requestNode({ host: 'a.example.com' }),
        responseNode(200),
        'src',
      );
      format.addHttpTransaction(
        requestNode({ host: 'b.example.com' }),
        responseNode(200),
        'src',
      );

      expect(
        format.resolveTransaction(
          observedRequest({ origin: 'https://other.example.com' }),
          observedResponse(418),
        ),
      ).toEqual({ kind: 'unknown-operation' });
    });

    it('treats two documented responses fitting the pair as no match, as before staged matching', () => {
      const format = new ThymianFormat();
      format.addHttpTransaction(
        requestNode(),
        responseNode(200, 'application/json'),
        'src',
      );
      format.addHttpTransaction(requestNode(), responseNode(200, '*/*'), 'src');

      expect(
        format.resolveTransaction(observedRequest(), observedResponse(200)),
      ).toEqual({ kind: 'unknown-operation' });
    });

    it('keeps matchTransaction to full matches only', () => {
      const format = new ThymianFormat();
      format.addHttpTransaction(requestNode(), responseNode(200), 'src');

      expect(
        format.matchTransaction(observedRequest(), observedResponse(500)),
      ).toBeUndefined();
    });

    describe('request media type (Undocumented Request)', () => {
      function sent(contentType: string | undefined, body = '{}') {
        return observedRequest({
          headers: contentType ? { 'content-type': contentType } : {},
          body,
        });
      }

      it('reports an undocumented request media type with the request nodes and their documented media types', () => {
        const format = new ThymianFormat();
        const [jsonReqId] = format.addHttpTransaction(
          requestNode(),
          responseNode(200),
          'src',
        );
        const [xmlReqId] = format.addHttpTransaction(
          requestNode({ mediaType: 'application/xml' }),
          responseNode(200),
          'src',
        );

        expect(
          format.resolveTransaction(sent('text/plain'), observedResponse(415)),
        ).toEqual({
          kind: 'undocumented-request',
          requestIds: [jsonReqId, xmlReqId],
          documentedMediaTypes: ['application/json', 'application/xml'],
        });
        expect(
          format.matchTransaction(sent('text/plain'), observedResponse(200)),
        ).toBeUndefined();
      });

      it('does not fall through to a template that documents the media type', () => {
        const format = new ThymianFormat();
        const [concreteReqId] = format.addHttpTransaction(
          requestNode({ path: '/users/me' }),
          responseNode(200),
          'src',
        );
        format.addHttpTransaction(
          requestNode({ path: '/users/{id}', mediaType: 'text/plain' }),
          responseNode(200),
          'src',
        );

        expect(
          format.resolveTransaction(
            { ...sent('text/plain'), path: '/users/me' },
            observedResponse(200),
          ),
        ).toEqual({
          kind: 'undocumented-request',
          requestIds: [concreteReqId],
          documentedMediaTypes: ['application/json'],
        });
      });

      it('resolves overlapping media-type ranges to the most specific declaration', () => {
        const format = new ThymianFormat();
        format.addHttpTransaction(
          requestNode({ mediaType: '*/*' }),
          responseNode(200),
          'src',
        );
        format.addHttpTransaction(
          requestNode({ mediaType: 'application/*' }),
          responseNode(200),
          'src',
        );
        const [jsonReqId, jsonResId, jsonTransactionId] =
          format.addHttpTransaction(requestNode(), responseNode(200), 'src');
        const [anyReqId] = format.graph.filterNodes(
          (_, node) => node.type === 'http-request' && node.mediaType === '*/*',
        );

        expect(
          format.resolveTransaction(
            sent('application/json'),
            observedResponse(200),
          ),
        ).toEqual({
          kind: 'matched',
          transactionId: jsonTransactionId,
          requestId: jsonReqId,
          responseId: jsonResId,
        });
        expect(
          format.resolveTransaction(sent('text/plain'), observedResponse(200)),
        ).toMatchObject({ kind: 'matched', requestId: anyReqId });
      });

      it('ranks a subtype range over the full range', () => {
        const format = new ThymianFormat();
        format.addHttpTransaction(
          requestNode({ mediaType: '*/*' }),
          responseNode(200),
          'src',
        );
        const [applicationReqId] = format.addHttpTransaction(
          requestNode({ mediaType: 'application/*' }),
          responseNode(200),
          'src',
        );

        expect(
          format.resolveTransaction(
            sent('application/xml'),
            observedResponse(200),
          ),
        ).toMatchObject({ kind: 'matched', requestId: applicationReqId });
      });

      it('treats a tie between equally specific declarations as no match', () => {
        const format = new ThymianFormat();
        format.addHttpTransaction(
          requestNode({ mediaType: 'application/*', description: 'one' }),
          responseNode(200),
          'src',
        );
        format.addHttpTransaction(
          requestNode({ mediaType: 'application/*', description: 'two' }),
          responseNode(200),
          'src',
        );
        format.addHttpTransaction(
          requestNode({ mediaType: '*/*' }),
          responseNode(200),
          'src',
        );

        expect(
          format.resolveTransaction(
            sent('application/json'),
            observedResponse(200),
          ),
        ).toEqual({ kind: 'unknown-operation' });
      });

      it('compares a declared media type by its lowercased type/subtype', () => {
        for (const declared of [
          'application/json; charset=utf-8',
          'Application/JSON',
        ]) {
          const format = new ThymianFormat();
          const [reqId] = format.addHttpTransaction(
            requestNode({ mediaType: declared }),
            responseNode(200),
            'src',
          );

          for (const contentType of [
            'application/json',
            'application/json; charset=utf-8',
          ]) {
            expect(
              format.resolveTransaction(
                sent(contentType),
                observedResponse(200),
              ),
            ).toMatchObject({ kind: 'matched', requestId: reqId });
          }
        }
      });

      it('treats request declarations that differ only in parameters as a tie', () => {
        const format = new ThymianFormat();
        format.addHttpTransaction(requestNode(), responseNode(200), 'src');
        format.addHttpTransaction(
          requestNode({ mediaType: 'application/json; charset=utf-8' }),
          responseNode(200),
          'src',
        );

        expect(
          format.resolveTransaction(
            sent('application/json'),
            observedResponse(200),
          ),
        ).toEqual({ kind: 'unknown-operation' });
      });

      it('keeps a method and path ambiguous across origins unknown, even when only one documents the media type', () => {
        const format = new ThymianFormat();
        format.addHttpTransaction(
          requestNode({ host: 'a.example.com' }),
          responseNode(200),
          'src',
        );
        format.addHttpTransaction(
          requestNode({ host: 'b.example.com', mediaType: 'text/plain' }),
          responseNode(200),
          'src',
        );

        expect(
          format.resolveTransaction(
            { ...sent('text/plain'), origin: 'https://other.example.com' },
            observedResponse(200),
          ),
        ).toEqual({ kind: 'unknown-operation' });
      });

      it('matches a request without a body to the first declared optional request body', () => {
        const format = new ThymianFormat();
        format.addHttpTransaction(
          requestNode({ mediaType: 'application/xml', bodyRequired: true }),
          responseNode(200),
          'src',
        );
        const [jsonReqId] = format.addHttpTransaction(
          requestNode({ bodyRequired: false }),
          responseNode(200),
          'src',
        );
        format.addHttpTransaction(
          requestNode({ mediaType: 'text/plain', bodyRequired: false }),
          responseNode(200),
          'src',
        );

        for (const request of [
          observedRequest({ headers: {} }),
          observedRequest({ headers: { 'content-type': 'image/png' } }),
          observedRequest({ headers: {}, body: '' }),
        ]) {
          expect(
            format.resolveTransaction(request, observedResponse(200)),
          ).toMatchObject({ kind: 'matched', requestId: jsonReqId });
        }
      });

      it('reports a request with a body where no request body is declared as undocumented', () => {
        const format = new ThymianFormat();
        const [reqId] = format.addHttpTransaction(
          requestNode({ mediaType: '' }),
          responseNode(200),
          'src',
        );

        for (const contentType of ['application/json', undefined]) {
          expect(
            format.resolveTransaction(sent(contentType), observedResponse(200)),
          ).toEqual({
            kind: 'undocumented-request',
            requestIds: [reqId],
            documentedMediaTypes: [],
          });
        }
        expect(
          format.resolveTransaction(
            sent('application/json', ''),
            observedResponse(200),
          ),
        ).toMatchObject({ kind: 'matched', requestId: reqId });
      });

      it('matches a request with a body only to a declared request body', () => {
        const format = new ThymianFormat();
        format.addHttpTransaction(
          requestNode({ mediaType: '' }),
          responseNode(200),
          'src',
        );
        const [jsonReqId] = format.addHttpTransaction(
          requestNode({ bodyRequired: true }),
          responseNode(200),
          'src',
        );

        expect(
          format.resolveTransaction(sent('text/plain'), observedResponse(415)),
        ).toEqual({
          kind: 'undocumented-request',
          requestIds: [expect.any(String), jsonReqId],
          documentedMediaTypes: ['application/json'],
        });
      });

      it('reports a request with a body but no Content-Type as undocumented', () => {
        const format = new ThymianFormat();
        const [reqId] = format.addHttpTransaction(
          requestNode({ bodyRequired: false }),
          responseNode(200),
          'src',
        );

        expect(
          format.resolveTransaction(sent(undefined), observedResponse(400)),
        ).toEqual({
          kind: 'undocumented-request',
          requestIds: [reqId],
          documentedMediaTypes: ['application/json'],
        });
      });

      it('matches a request without a body by its Content-Type when the request body is required', () => {
        const format = new ThymianFormat();
        const [reqId] = format.addHttpTransaction(
          requestNode({ bodyRequired: true }),
          responseNode(200),
          'src',
        );

        expect(
          format.resolveTransaction(
            sent('application/json', ''),
            observedResponse(200),
          ),
        ).toMatchObject({ kind: 'matched', requestId: reqId });
        expect(
          format.resolveTransaction(
            sent('text/plain', ''),
            observedResponse(415),
          ),
        ).toEqual({
          kind: 'undocumented-request',
          requestIds: [reqId],
          documentedMediaTypes: ['application/json'],
        });
      });

      it('matches a request without a body or Content-Type to the first declared node when the request body is required', () => {
        const format = new ThymianFormat();
        const [jsonReqId] = format.addHttpTransaction(
          requestNode({ bodyRequired: true }),
          responseNode(200),
          'src',
        );
        format.addHttpTransaction(
          requestNode({ mediaType: 'application/xml', bodyRequired: true }),
          responseNode(200),
          'src',
        );

        expect(
          format.resolveTransaction(sent(undefined, ''), observedResponse(400)),
        ).toMatchObject({
          kind: 'undocumented-response',
          requestId: jsonReqId,
        });
      });
    });
  });

  describe('filter', () => {
    it('should filter transactions based on expression', () => {
      const format = new ThymianFormat();
      format.addHttpTransaction(
        { ...transactions[0][0], method: 'get' },
        transactions[0][1],
        'source1',
      );
      format.addHttpTransaction(
        { ...transactions[0][0], method: 'post' },
        transactions[0][1],
        'source1',
      );

      const filtered = format.filter({
        type: 'method',
        method: 'get',
        kind: 'request',
      });

      expect(filtered).toBeInstanceOf(ThymianFormat);
      expect(filtered.getThymianHttpTransactions().length).toBe(1);
      expect(filtered.getThymianHttpTransactions()[0]?.thymianReq.method).toBe(
        'get',
      );
    });

    it('should filter using callback function', () => {
      const format = new ThymianFormat();
      format.addHttpTransaction(
        { ...transactions[0][0], method: 'get' },
        transactions[0][1],
        'source1',
      );
      format.addHttpTransaction(
        { ...transactions[0][0], method: 'post' },
        transactions[0][1],
        'source1',
      );

      const filtered = format.filter((transaction) => {
        return transaction.thymianReq.method === 'get';
      });

      expect(filtered.getThymianHttpTransactions().length).toBe(1);
    });

    it('should remove orphaned nodes after filtering', () => {
      const format = new ThymianFormat();
      const [reqId1] = format.addHttpTransaction(
        { ...transactions[0][0], method: 'get' },
        transactions[0][1],
        'source1',
      );
      const [reqId2] = format.addHttpTransaction(
        { ...transactions[0][0], method: 'post' },
        transactions[0][1],
        'source1',
      );

      const filtered = format.filter({
        type: 'method',
        method: 'get',
        kind: 'request',
      });

      expect(filtered.graph.hasNode(reqId1)).toBe(true);
      expect(filtered.graph.hasNode(reqId2)).toBe(false);
    });

    it('should return empty format when no transactions match', () => {
      const format = new ThymianFormat();
      format.addHttpTransaction(
        { ...transactions[0][0], method: 'get' },
        transactions[0][1],
        'source1',
      );

      const filtered = format.filter({
        type: 'method',
        method: 'delete',
        kind: 'request',
      });

      expect(filtered.getThymianHttpTransactions().length).toBe(0);
    });

    it('should return new ThymianFormat instance', () => {
      const format = new ThymianFormat();
      format.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        'source1',
      );

      const filtered = format.filter({
        type: 'method',
        method: 'get',
        kind: 'request',
      });

      expect(filtered).not.toBe(format);
      expect(filtered).toBeInstanceOf(ThymianFormat);
    });
  });

  describe('getThymianHttpRequestsWithResponses', () => {
    it('should return requests with their responses', () => {
      const format = new ThymianFormat();
      format.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        'source1',
      );

      const result = format.getThymianHttpRequestsWithResponses();

      expect(result.length).toBe(1);
      expect(result[0]?.[0]).toMatchObject(
        expect.objectContaining({ type: 'http-request' }),
      );
      expect(result[0]?.[1].length).toBe(1);
      expect(result[0]?.[1][0]).toMatchObject(
        expect.objectContaining({ type: 'http-response' }),
      );
    });

    it('should include request and response IDs', () => {
      const format = new ThymianFormat();
      format.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        'source1',
      );

      const result = format.getThymianHttpRequestsWithResponses();

      expect(result[0]?.[2]).toBeDefined();
      expect(result[0]?.[3]).toHaveLength(1);
      expect(typeof result[0]?.[2]).toBe('string');
      expect(typeof result[0]?.[3][0]).toBe('string');
    });

    it('should return empty array for empty format', () => {
      const format = new ThymianFormat();
      const result = format.getThymianHttpRequestsWithResponses();

      expect(result).toEqual([]);
    });
  });

  describe('getThymianHttpRequestsWithIds', () => {
    it('should return requests with their IDs', () => {
      const format = new ThymianFormat();
      format.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        'source1',
      );

      const result = format.getThymianHttpRequestsWithIds();

      expect(result.length).toBe(1);
      expect(result[0]?.[0]).toMatchObject(
        expect.objectContaining({ type: 'http-request' }),
      );
      expect(typeof result[0]?.[1]).toBe('string');
    });

    it('should return empty array for empty format', () => {
      const format = new ThymianFormat();
      const result = format.getThymianHttpRequestsWithIds();

      expect(result).toEqual([]);
    });
  });

  describe('getThymianHttpRequests', () => {
    it('should return all HTTP requests', () => {
      const format = new ThymianFormat();
      format.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        'source1',
      );
      format.addHttpTransaction(
        { ...transactions[0][0], method: 'post' },
        transactions[0][1],
        'source1',
      );

      const result = format.getThymianHttpRequests();

      expect(result.length).toBe(2);
      result.forEach((req) => {
        expect(req.type).toBe('http-request');
      });
    });

    it('should return empty array for empty format', () => {
      const format = new ThymianFormat();
      const result = format.getThymianHttpRequests();

      expect(result).toEqual([]);
    });
  });

  describe('getThymianHttpTransactionById', () => {
    it('should return transaction by ID', () => {
      const format = new ThymianFormat();
      const [, , transactionId] = format.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        'source1',
      );

      const result = format.getThymianHttpTransactionById(transactionId);

      expect(result).toBeDefined();
      expect(result?.transactionId).toBe(transactionId);
      expect(result?.thymianReq.type).toBe('http-request');
      expect(result?.thymianRes.type).toBe('http-response');
    });

    it('should return undefined for non-existent ID', () => {
      const format = new ThymianFormat();
      const result = format.getThymianHttpTransactionById('non-existent-id');

      expect(result).toBeUndefined();
    });
  });

  describe('toHash', () => {
    it('should generate consistent hash for same format', () => {
      const format = new ThymianFormat();
      format.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        'source1',
      );

      const hash1 = format.toHash();
      const hash2 = format.toHash();

      expect(hash1).toBe(hash2);
    });

    it('should generate different hashes for different formats', () => {
      const format1 = new ThymianFormat();
      format1.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        'source1',
      );

      const format2 = new ThymianFormat();
      format2.addHttpTransaction(
        { ...transactions[0][0], method: 'post' },
        transactions[0][1],
        'source1',
      );

      expect(format1.toHash()).not.toBe(format2.toHash());
    });

    it('should ignore labels, source names, and source locations', () => {
      const format1 = new ThymianFormat();
      const [reqId1, resId1, transactionId1] = format1.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        '/Users/alice/project/openapi.yaml',
      );

      format1.graph.setNodeAttribute(reqId1, 'label', 'Alice request label');
      format1.graph.setNodeAttribute(resId1, 'label', 'Alice response label');
      format1.graph.setNodeAttribute(reqId1, 'sourceLocation', {
        path: '/Users/alice/project/openapi.yaml',
        position: { line: 1, column: 2, offset: 3 },
      });
      format1.graph.setNodeAttribute(resId1, 'sourceLocation', {
        path: '/Users/alice/project/openapi.yaml',
        position: { line: 4, column: 5, offset: 6 },
      });
      format1.graph.setEdgeAttribute(
        transactionId1,
        'label',
        'Alice transaction label',
      );
      format1.graph.setEdgeAttribute(transactionId1, 'sourceLocation', {
        path: '/Users/alice/project/openapi.yaml',
        position: { line: 7, column: 8, offset: 9 },
      });

      const format2 = new ThymianFormat();
      const [reqId2, resId2, transactionId2] = format2.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        'C:\\Users\\bob\\project\\openapi.yaml',
      );

      format2.graph.setNodeAttribute(reqId2, 'label', 'Bob request label');
      format2.graph.setNodeAttribute(resId2, 'label', 'Bob response label');
      format2.graph.setNodeAttribute(reqId2, 'sourceLocation', {
        path: 'C:\\Users\\bob\\project\\openapi.yaml',
        position: { line: 10, column: 11, offset: 12 },
      });
      format2.graph.setNodeAttribute(resId2, 'sourceLocation', {
        path: 'C:\\Users\\bob\\project\\openapi.yaml',
        position: { line: 13, column: 14, offset: 15 },
      });
      format2.graph.setEdgeAttribute(
        transactionId2,
        'label',
        'Bob transaction label',
      );
      format2.graph.setEdgeAttribute(transactionId2, 'sourceLocation', {
        path: 'C:\\Users\\bob\\project\\openapi.yaml',
        position: { line: 16, column: 17, offset: 18 },
      });

      expect(format1.toHash()).toBe(format2.toHash());
      expect(format1.export().attributes.hash).toBe(
        format2.export().attributes.hash,
      );
    });

    it('should generate stable IDs for labels, source names, and source locations', () => {
      const format1 = new ThymianFormat();
      const ids1 = format1.addHttpTransaction(
        {
          ...transactions[0][0],
          label: 'Request label A',
          sourceLocation: { path: '/Users/alice/project/openapi.yaml' },
        },
        {
          ...transactions[0][1],
          label: 'Response label A',
          sourceLocation: { path: '/Users/alice/project/openapi.yaml' },
        },
        '/Users/alice/project/openapi.yaml',
      );

      const format2 = new ThymianFormat();
      const ids2 = format2.addHttpTransaction(
        {
          ...transactions[0][0],
          label: 'Request label B',
          sourceLocation: { path: 'C:\\Users\\bob\\project\\openapi.yaml' },
        },
        {
          ...transactions[0][1],
          label: 'Response label B',
          sourceLocation: { path: 'C:\\Users\\bob\\project\\openapi.yaml' },
        },
        'C:\\Users\\bob\\project\\openapi.yaml',
      );

      expect(ids1).toStrictEqual(ids2);
    });

    it('should recursively ignore labels, source names, and source locations', () => {
      const format1 = new ThymianFormat();
      format1.addRequest({
        ...transactions[0][0],
        sourceName: 'source1',
        extensions: {
          metadata: {
            sourceName: '/Users/alice/project/openapi.yaml',
            sourceLocation: { path: '/Users/alice/project/openapi.yaml' },
            label: 'Alice metadata label',
          },
        },
      });

      const format2 = new ThymianFormat();
      format2.addRequest({
        ...transactions[0][0],
        sourceName: 'source2',
        extensions: {
          metadata: {
            sourceName: 'C:\\Users\\bob\\project\\openapi.yaml',
            sourceLocation: { path: 'C:\\Users\\bob\\project\\openapi.yaml' },
            label: 'Bob metadata label',
          },
        },
      });

      expect(format1.toHash()).toBe(format2.toHash());
    });

    it('should ignore source attribution on imported formats', () => {
      const format = new ThymianFormat();
      format.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        '/Users/alice/project/openapi.yaml',
      );

      const exported1 = format.export();
      const exported2 = structuredClone(exported1);

      setSourceOnAllElements(exported1, '/Users/alice/project/openapi.yaml');
      setSourceOnAllElements(
        exported2,
        'C:\\Users\\bob\\project\\openapi.yaml',
      );

      expect(ThymianFormat.import(exported1).toHash()).toBe(
        ThymianFormat.import(exported2).toHash(),
      );
    });

    it('should include security schemes and HTTP links in semantic hashes', () => {
      const format1 = new ThymianFormat();
      const [reqId1, resId1] = format1.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        '/Users/alice/project/openapi.yaml',
      );
      const scheme1: PartialBy<ApiKeySecurityScheme, 'label'> = {
        type: 'security-scheme',
        scheme: 'api-key',
        in: 'header',
        sourceName: '/Users/alice/project/openapi.yaml',
        sourceLocation: { path: '/Users/alice/project/openapi.yaml' },
      };
      const securityId1 = format1.addSecurityScheme(scheme1);
      format1.addEdge(reqId1, securityId1, {
        type: 'is-secured',
        sourceName: '/Users/alice/project/openapi.yaml',
        sourceLocation: { path: '/Users/alice/project/openapi.yaml' },
      });
      format1.addHttpLink(resId1, reqId1, {
        sourceName: '/Users/alice/project/openapi.yaml',
        sourceLocation: { path: '/Users/alice/project/openapi.yaml' },
      });

      const format2 = new ThymianFormat();
      const [reqId2, resId2] = format2.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        'C:\\Users\\bob\\project\\openapi.yaml',
      );
      const scheme2: PartialBy<ApiKeySecurityScheme, 'label'> = {
        type: 'security-scheme',
        scheme: 'api-key',
        in: 'header',
        sourceName: 'C:\\Users\\bob\\project\\openapi.yaml',
        sourceLocation: { path: 'C:\\Users\\bob\\project\\openapi.yaml' },
      };
      const securityId2 = format2.addSecurityScheme(scheme2);
      format2.addEdge(reqId2, securityId2, {
        type: 'is-secured',
        sourceName: 'C:\\Users\\bob\\project\\openapi.yaml',
        sourceLocation: { path: 'C:\\Users\\bob\\project\\openapi.yaml' },
      });
      format2.addHttpLink(resId2, reqId2, {
        sourceName: 'C:\\Users\\bob\\project\\openapi.yaml',
        sourceLocation: { path: 'C:\\Users\\bob\\project\\openapi.yaml' },
      });

      expect(format1.toHash()).toBe(format2.toHash());

      const format3 = new ThymianFormat();
      const [reqId3] = format3.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        '/Users/alice/project/openapi.yaml',
      );
      const scheme3: PartialBy<ApiKeySecurityScheme, 'label'> = {
        type: 'security-scheme',
        scheme: 'api-key',
        in: 'query',
        sourceName: '/Users/alice/project/openapi.yaml',
      };
      const securityId3 = format3.addSecurityScheme(scheme3);
      format3.addEdge(reqId3, securityId3, {
        type: 'is-secured',
        sourceName: '/Users/alice/project/openapi.yaml',
      });

      expect(format1.toHash()).not.toBe(format3.toHash());
    });
  });

  describe('import with sourceName', () => {
    it('should set sourceName on nodes when not present in import', () => {
      const format1 = new ThymianFormat();
      format1.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        'original',
      );

      const exported = format1.export();
      const format2 = ThymianFormat.import(exported, 'new-source');

      const requests = format2.getThymianHttpRequests();
      requests.forEach((req) => {
        expect(req.sourceName).toBe('original');
      });
    });

    it('should preserve existing sourceName in import', () => {
      const format1 = new ThymianFormat();
      format1.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        'source1',
      );

      const exported = format1.export();
      const format2 = ThymianFormat.import(exported);

      const requests = format2.getThymianHttpRequests();
      requests.forEach((req) => {
        expect(req.sourceName).toBe('source1');
      });
    });
  });

  describe('addNode with deterministic IDs', () => {
    it('should not create duplicate nodes with same content', () => {
      const format = new ThymianFormat();
      const node = {
        type: 'http-request' as const,
        host: 'localhost',
        port: 8080,
        protocol: 'http' as const,
        path: '/test',
        method: 'get',
        headers: {},
        queryParameters: {},
        cookies: {},
        pathParameters: {},
        mediaType: '',
        label: 'GET http://localhost:8080/test',
        sourceName: 'source1',
      };

      const id1 = format.addNode(node);
      const id2 = format.addNode(node);

      expect(id1).toBe(id2);
      expect(format.graph.order).toBe(1);
    });

    it('should throw error when throwIfExists is true', () => {
      const format = new ThymianFormat();
      const node = {
        type: 'http-request' as const,
        host: 'localhost',
        port: 8080,
        protocol: 'http' as const,
        path: '/test',
        method: 'get',
        headers: {},
        queryParameters: {},
        cookies: {},
        pathParameters: {},
        mediaType: '',
        label: 'GET http://localhost:8080/test',
        sourceName: 'source1',
      };

      format.addNode(node);

      expect(() =>
        format.addNode(node, undefined, { throwIfExists: true }),
      ).toThrow();
    });
  });

  describe('addEdge with deterministic IDs', () => {
    it('should not create duplicate edges with same content', () => {
      const format = new ThymianFormat();
      const [reqId, resId] = format.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        'source1',
      );

      const edge = {
        type: 'http-link' as const,
        sourceName: 'source1',
      };

      const edgeId1 = format.addEdge(reqId, resId, edge);
      const edgeId2 = format.addEdge(reqId, resId, edge);

      expect(edgeId1).toBe(edgeId2);
    });

    it('should throw error when throwIfExists is true', () => {
      const format = new ThymianFormat();
      const [reqId, resId] = format.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        'source1',
      );

      const edge = {
        type: 'http-link' as const,
        sourceName: 'source1',
      };

      format.addEdge(reqId, resId, edge);

      expect(() =>
        format.addEdge(reqId, resId, edge, { throwIfExists: true }),
      ).toThrow();
    });
  });

  describe('addResponseToRequest', () => {
    it('should create unique response nodes for identical responses on different requests', () => {
      const format = new ThymianFormat();

      const request1: PartialBy<ThymianHttpRequest, 'label' | 'sourceName'> = {
        type: 'http-request',
        host: 'localhost',
        port: 8080,
        protocol: 'http',
        path: '/endpoint-a',
        method: 'get',
        headers: {},
        queryParameters: {},
        cookies: {},
        pathParameters: {},
        mediaType: '',
      };

      const request2: PartialBy<ThymianHttpRequest, 'label' | 'sourceName'> = {
        type: 'http-request',
        host: 'localhost',
        port: 8080,
        protocol: 'http',
        path: '/endpoint-b',
        method: 'get',
        headers: {},
        queryParameters: {},
        cookies: {},
        pathParameters: {},
        mediaType: '',
      };

      const identicalResponse: PartialBy<
        ThymianHttpResponse,
        'label' | 'sourceName'
      > = {
        type: 'http-response',
        headers: {},
        mediaType: '',
        statusCode: 200,
        description: 'OK',
      };

      const reqId1 = format.addRequest({ ...request1, sourceName: 'source1' });
      const reqId2 = format.addRequest({ ...request2, sourceName: 'source1' });

      const [resId1] = format.addResponseToRequest(reqId1, {
        ...identicalResponse,
        sourceName: 'source1',
      });
      const [resId2] = format.addResponseToRequest(reqId2, {
        ...identicalResponse,
        sourceName: 'source1',
      });

      // Response IDs should be different even though response content is identical
      expect(resId1).not.toBe(resId2);

      // Both response nodes should exist in the graph
      expect(format.graph.hasNode(resId1)).toBe(true);
      expect(format.graph.hasNode(resId2)).toBe(true);

      // Total nodes should be 4 (2 requests + 2 responses)
      expect(format.graph.order).toBe(4);
    });

    it('should throw error when adding response to non-existent request', () => {
      const format = new ThymianFormat();

      const response: PartialBy<ThymianHttpResponse, 'label'> = {
        type: 'http-response',
        headers: {},
        mediaType: '',
        statusCode: 200,
        sourceName: 'source1',
      };

      expect(() => {
        format.addResponseToRequest('non-existent-request-id', response);
      }).toThrow();
    });

    it('should return both response ID and transaction ID', () => {
      const format = new ThymianFormat();

      const request: PartialBy<ThymianHttpRequest, 'label'> = {
        type: 'http-request',
        host: 'localhost',
        port: 8080,
        protocol: 'http',
        path: '/test',
        method: 'get',
        headers: {},
        queryParameters: {},
        cookies: {},
        pathParameters: {},
        mediaType: '',
        sourceName: 'source1',
      };

      const response: PartialBy<ThymianHttpResponse, 'label'> = {
        type: 'http-response',
        headers: {},
        mediaType: '',
        statusCode: 200,
        sourceName: 'source1',
      };

      const reqId = format.addRequest(request);
      const [resId, transactionId] = format.addResponseToRequest(
        reqId,
        response,
      );

      // Should return valid IDs
      expect(typeof resId).toBe('string');
      expect(typeof transactionId).toBe('string');
      expect(resId.length).toBeGreaterThan(0);
      expect(transactionId.length).toBeGreaterThan(0);

      // Response and transaction should exist in graph
      expect(format.graph.hasNode(resId)).toBe(true);
      expect(format.graph.hasEdge(transactionId)).toBe(true);

      // Transaction should connect request to response
      const [sourceId, targetId] = format.graph.extremities(transactionId);
      expect(sourceId).toBe(reqId);
      expect(targetId).toBe(resId);
    });
  });

  describe('addHttpTransaction', () => {
    it('should create transaction using addResponseToRequest internally', () => {
      const format = new ThymianFormat();

      const request: PartialBy<ThymianHttpRequest, 'label' | 'sourceName'> = {
        type: 'http-request',
        host: 'localhost',
        port: 8080,
        protocol: 'http',
        path: '/test',
        method: 'post',
        headers: {},
        queryParameters: {},
        cookies: {},
        pathParameters: {},
        mediaType: 'application/json',
      };

      const response: PartialBy<ThymianHttpResponse, 'label' | 'sourceName'> = {
        type: 'http-response',
        headers: {},
        mediaType: 'application/json',
        statusCode: 201,
      };

      const [reqId, resId, transactionId] = format.addHttpTransaction(
        request,
        response,
        'test-source',
      );

      // All IDs should be valid
      expect(typeof reqId).toBe('string');
      expect(typeof resId).toBe('string');
      expect(typeof transactionId).toBe('string');

      // All nodes and edges should exist
      expect(format.graph.hasNode(reqId)).toBe(true);
      expect(format.graph.hasNode(resId)).toBe(true);
      expect(format.graph.hasEdge(transactionId)).toBe(true);

      // Verify the transaction connects request to response
      const transaction = format.getThymianHttpTransactionById(transactionId);
      expect(transaction).toBeDefined();
      expect(transaction?.thymianReqId).toBe(reqId);
      expect(transaction?.thymianResId).toBe(resId);
    });

    it('should properly inherit sourceName in response when using addHttpTransaction', () => {
      const format = new ThymianFormat();

      const [reqId, resId] = format.addHttpTransaction(
        transactions[0][0],
        transactions[0][1],
        'custom-source',
      );

      const req = format.getNode<ThymianHttpRequest>(reqId);
      const res = format.getNode<ThymianHttpResponse>(resId);

      expect(req?.sourceName).toBe('custom-source');
      expect(res?.sourceName).toBe('custom-source');
    });
  });
});
