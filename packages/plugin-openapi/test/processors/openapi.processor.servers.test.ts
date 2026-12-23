import { constant, NoopLogger } from '@thymian/core';
import type { OpenAPIV3_1 as OpenApiV31 } from 'openapi-types';
import { describe, expect, it, vitest } from 'vitest';

import { NoopLocMapper } from '../../src/loc-mapper/noop-loc-mapper.js';
import type { ServerInfo } from '../../src/processors/extract-server-info.js';
import { OpenapiProcessor } from '../../src/processors/openapi.processor.js';

const responses = { '200': { description: 'OK' } };

// OpenAPI requires `default`, but real documents leave it out.
const withoutDefault = {} as OpenApiV31.ServerVariableObject;

function documentWith(
  servers: OpenApiV31.ServerObject[] | undefined,
  paths: OpenApiV31.PathsObject = { '/pets': { get: { responses } } },
): OpenApiV31.Document {
  return {
    openapi: '3.1.0',
    info: { title: 'Pets', version: '1.0.0' },
    ...(servers ? { servers } : {}),
    paths,
  };
}

function process(document: OpenApiV31.Document, serverInfo?: ServerInfo) {
  const logger = new NoopLogger();
  const warn = vitest.spyOn(logger, 'warn');
  const debug = vitest.spyOn(logger, 'debug');

  const origins = new OpenapiProcessor(logger, serverInfo, new NoopLocMapper())
    .process(document, constant(true))
    .getThymianHttpTransactions()
    .map(({ thymianReq: { protocol, host, port, path } }) => ({
      protocol,
      host,
      port,
      path,
    }));

  const messages = (spy: typeof warn) =>
    spy.mock.calls.map((args) => String((args as unknown[])[0]));

  return {
    origins,
    warnings: messages(warn),
    // The processor logs other debug lines too; only the server messages matter here.
    debugs: messages(debug).filter((m) => /server URL/i.test(m)),
  };
}

describe('OpenapiProcessor: server URLs', () => {
  it('keeps the declared scheme and host and takes the scheme default port when the port variable is unresolved', () => {
    const { origins, warnings } = process(
      documentWith([
        {
          url: 'https://api.example.com:{port}/v1',
          variables: { port: withoutDefault },
        },
      ]),
    );

    expect(origins).toStrictEqual([
      {
        protocol: 'https',
        host: 'api.example.com',
        port: 443,
        path: '/v1/pets',
      },
    ]);
    expect(warnings).toStrictEqual([
      "Server URL 'https://api.example.com:{port}/v1' in 'Pets': variable 'port' has no default or enum. Assuming port 443. Set a default for the variable, or pass serverInfo for this input.",
    ]);
  });

  it('takes the protocol from the fallback and keeps the declared host when the scheme variable is unresolved', () => {
    const { origins, warnings } = process(
      documentWith([
        {
          url: '{scheme}://api.example.com/v1',
          variables: { scheme: withoutDefault },
        },
      ]),
    );

    expect(origins).toStrictEqual([
      { protocol: 'http', host: 'api.example.com', port: 80, path: '/v1/pets' },
    ]);
    expect(warnings).toStrictEqual([
      "Server URL '{scheme}://api.example.com/v1' in 'Pets': variable 'scheme' has no default or enum. Assuming protocol http. Set a default for the variable, or pass serverInfo for this input.",
    ]);
  });

  it('takes the host from the fallback when the host variable is unresolved', () => {
    const { origins, warnings } = process(
      documentWith([
        {
          url: 'https://{tenant}.example.com/v1',
          variables: { tenant: withoutDefault },
        },
      ]),
    );

    expect(origins).toStrictEqual([
      { protocol: 'https', host: 'localhost', port: 443, path: '/v1/pets' },
    ]);
    expect(warnings).toStrictEqual([
      "Server URL 'https://{tenant}.example.com/v1' in 'Pets': variable 'tenant' has no default or enum. Assuming host localhost. Set a default for the variable, or pass serverInfo for this input.",
    ]);
  });

  it('leaves an unresolved path variable as a readable placeholder', () => {
    const { origins, warnings } = process(
      documentWith([
        {
          url: 'https://api.example.com/{version}',
          variables: { version: withoutDefault },
        },
      ]),
    );

    expect(origins).toStrictEqual([
      {
        protocol: 'https',
        host: 'api.example.com',
        port: 443,
        path: '/{version}/pets',
      },
    ]);
    expect(warnings).toStrictEqual([
      "Server URL 'https://api.example.com/{version}' in 'Pets': variable 'version' has no default or enum. Leaving '{version}' in the path. Set a default for the variable, or pass serverInfo for this input.",
    ]);
  });

  it('keeps the base path of a relative server URL and takes the origin from the fallback', () => {
    const { origins, warnings } = process(documentWith([{ url: '/v1' }]));

    expect(origins).toStrictEqual([
      { protocol: 'http', host: 'localhost', port: 8080, path: '/v1/pets' },
    ]);
    expect(warnings).toStrictEqual([
      "Server URL '/v1' in 'Pets': it is relative. Assuming origin http://localhost:8080. Make the URL absolute, or pass serverInfo for this input.",
    ]);
  });

  it.each([
    ['absent', undefined],
    ['empty', []],
  ])('reports the whole fallback when servers is %s', (_, servers) => {
    const { origins, warnings } = process(documentWith(servers));

    expect(origins).toStrictEqual([
      { protocol: 'http', host: 'localhost', port: 8080, path: '/pets' },
    ]);
    expect(warnings).toStrictEqual([
      "'Pets' declares no absolute server URL. Assuming http://localhost:8080. Add one to servers, or pass serverInfo for this input.",
    ]);
  });

  it('reports a variable the server does not declare as unresolved', () => {
    const { origins, warnings } = process(
      documentWith([{ url: 'https://api.example.com:{port}/v1' }]),
    );

    expect(origins).toStrictEqual([
      {
        protocol: 'https',
        host: 'api.example.com',
        port: 443,
        path: '/v1/pets',
      },
    ]);
    expect(warnings).toStrictEqual([
      "Server URL 'https://api.example.com:{port}/v1' in 'Pets': variable 'port' is not declared. Assuming port 443. Declare the variable with a default, or pass serverInfo for this input.",
    ]);
  });

  it.each([
    [
      'an empty default',
      {
        url: 'https://api.example.com{prefix}',
        variables: { prefix: { default: '' } },
      },
      { protocol: 'https', host: 'api.example.com', port: 443, path: '/pets' },
    ],
    [
      'the first enum member',
      {
        url: 'https://{region}.example.com/v1',
        variables: {
          region: {
            enum: ['eu', 'us'],
          } as unknown as OpenApiV31.ServerVariableObject,
        },
      },
      {
        protocol: 'https',
        host: 'eu.example.com',
        port: 443,
        path: '/v1/pets',
      },
    ],
    [
      'no variables',
      { url: 'http://localhost:3000/api' },
      { protocol: 'http', host: 'localhost', port: 3000, path: '/api/pets' },
    ],
  ])(
    'stays quiet when a server URL resolves through %s',
    (_, server, origin) => {
      const { origins, warnings } = process(documentWith([server]));

      expect(origins).toStrictEqual([origin]);
      expect(warnings).toStrictEqual([]);
    },
  );

  it("falls back to the document's origin for an unparseable operation-level server", () => {
    const { origins, warnings } = process(
      documentWith([{ url: 'https://api.example.com/v1' }], {
        '/pets': {
          get: {
            servers: [
              {
                url: 'https://{tenant}.example.com',
                variables: { tenant: withoutDefault },
              },
            ],
            responses,
          },
        },
        '/owners': { get: { responses } },
      }),
    );

    expect(origins).toStrictEqual([
      { protocol: 'https', host: 'api.example.com', port: 443, path: '/pets' },
      {
        protocol: 'https',
        host: 'api.example.com',
        port: 443,
        path: '/v1/owners',
      },
    ]);
    expect(warnings).toStrictEqual([
      "Server URL 'https://{tenant}.example.com' in 'Pets': variable 'tenant' has no default or enum. Assuming host api.example.com. Set a default for the variable, or pass serverInfo for this input.",
    ]);
  });

  it('reports a broken server shared by many operations once per document', () => {
    const servers = [
      {
        url: 'https://{tenant}.example.com',
        variables: { tenant: withoutDefault },
      },
    ];

    const { warnings } = process(
      documentWith([{ url: 'https://api.example.com' }], {
        '/pets': { get: { servers, responses }, post: { servers, responses } },
        '/owners': { get: { servers, responses } },
      }),
    );

    expect(warnings).toHaveLength(1);
  });

  it("logs at debug only when the fallback is the person's own serverInfo", () => {
    const own: ServerInfo = {
      protocol: 'https',
      host: 'staging.internal',
      port: 8443,
      basePath: '',
    };

    const { origins, warnings, debugs } = process(documentWith(undefined), own);

    expect(origins).toStrictEqual([
      {
        protocol: 'https',
        host: 'staging.internal',
        port: 8443,
        path: '/pets',
      },
    ]);
    expect(warnings).toStrictEqual([]);
    expect(debugs).toStrictEqual([
      "'Pets' declares no absolute server URL. Assuming https://staging.internal:8443. Add one to servers, or pass serverInfo for this input.",
    ]);
  });

  it('keeps a host the URL parser rejects as declared instead of failing the load', () => {
    const { origins } = process(
      documentWith([{ url: 'https://api_example com/v1' }]),
    );

    expect(origins).toStrictEqual([
      {
        protocol: 'https',
        host: 'api_example com',
        port: 443,
        path: '/v1/pets',
      },
    ]);
  });

  it('takes the scheme default port when the declared port is not a number', () => {
    const { origins } = process(
      documentWith([{ url: 'https://api.example.com:https/v1' }]),
    );

    expect(origins).toStrictEqual([
      {
        protocol: 'https',
        host: 'api.example.com',
        port: 443,
        path: '/v1/pets',
      },
    ]);
  });

  it('resolves the variables of a relative server URL and reports the unresolved ones', () => {
    const { origins, warnings } = process(
      documentWith([
        {
          url: '/{version}/{tenant}',
          variables: { version: { default: 'v2' }, tenant: withoutDefault },
        },
      ]),
    );

    expect(origins).toStrictEqual([
      {
        protocol: 'http',
        host: 'localhost',
        port: 8080,
        path: '/v2/{tenant}/pets',
      },
    ]);
    expect(warnings).toStrictEqual([
      "Server URL '/{version}/{tenant}' in 'Pets': it is relative, variable 'tenant' has no default or enum. Assuming origin http://localhost:8080. Leaving '{tenant}' in the path. Make the URL absolute and set a default for the variable, or pass serverInfo for this input.",
    ]);
  });

  it("takes the document's origin for a relative operation-level server", () => {
    const { origins, warnings } = process(
      documentWith([{ url: 'https://api.example.com/v1' }], {
        '/pets': { get: { servers: [{ url: '/v2' }], responses } },
      }),
    );

    expect(origins).toStrictEqual([
      {
        protocol: 'https',
        host: 'api.example.com',
        port: 443,
        path: '/v2/pets',
      },
    ]);
    expect(warnings).toStrictEqual([
      "Server URL '/v2' in 'Pets': it is relative. Assuming origin https://api.example.com:443. Make the URL absolute, or pass serverInfo for this input.",
    ]);
  });

  it('keeps the declared host of a server URL without a scheme', () => {
    const { origins, warnings } = process(
      documentWith([{ url: '//api.example.com/v1' }]),
    );

    expect(origins).toStrictEqual([
      { protocol: 'http', host: 'api.example.com', port: 80, path: '/v1/pets' },
    ]);
    expect(warnings).toStrictEqual([
      "Server URL '//api.example.com/v1' in 'Pets': it has no scheme. Assuming protocol http. Make the URL absolute, or pass serverInfo for this input.",
    ]);
  });

  it('keeps braces the document itself percent-encoded', () => {
    const { origins } = process(
      documentWith([{ url: 'https://api.example.com/a%7Bb%7D' }]),
    );

    expect(origins).toStrictEqual([
      {
        protocol: 'https',
        host: 'api.example.com',
        port: 443,
        path: '/a%7Bb%7D/pets',
      },
    ]);
  });
});
