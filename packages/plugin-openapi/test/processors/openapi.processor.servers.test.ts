import {
  constant,
  type HttpFilterExpression,
  NoopLogger,
  path,
  protocol,
} from '@thymian/core';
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

function process(
  document: OpenApiV31.Document,
  serverInfo?: ServerInfo,
  filter: HttpFilterExpression = constant(true),
) {
  const logger = new NoopLogger();
  const warn = vitest.spyOn(logger, 'warn');
  const debug = vitest.spyOn(logger, 'debug');

  const origins = new OpenapiProcessor(logger, serverInfo, new NoopLocMapper())
    .process(document, filter)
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

describe('OpenapiProcessor: path item servers', () => {
  it("gives the path item's operations its server, base path included", () => {
    const { origins, warnings } = process(
      documentWith([{ url: 'http://api.example.com/v1' }], {
        '/pets': {
          servers: [{ url: 'https://pets.example.com/v2' }],
          get: { responses },
        },
        '/owners': { get: { responses } },
      }),
    );

    expect(origins).toStrictEqual([
      {
        protocol: 'https',
        host: 'pets.example.com',
        port: 443,
        path: '/v2/pets',
      },
      {
        protocol: 'http',
        host: 'api.example.com',
        port: 80,
        path: '/v1/owners',
      },
    ]);
    expect(warnings).toStrictEqual([]);
  });

  it("lets an operation's own servers override its path item's", () => {
    const { origins } = process(
      documentWith([{ url: 'http://api.example.com/v1' }], {
        '/pets': {
          servers: [{ url: 'https://pets.example.com/v2' }],
          get: {
            servers: [{ url: 'https://read.example.com/v3' }],
            responses,
          },
        },
      }),
    );

    expect(origins).toStrictEqual([
      {
        protocol: 'https',
        host: 'read.example.com',
        port: 443,
        path: '/v3/pets',
      },
    ]);
  });

  it("gives a path item with an empty servers list the document's server, silently", () => {
    const { origins, warnings } = process(
      documentWith([{ url: 'https://api.example.com/v1' }], {
        '/pets': { servers: [], get: { responses } },
      }),
    );

    expect(origins).toStrictEqual([
      {
        protocol: 'https',
        host: 'api.example.com',
        port: 443,
        path: '/v1/pets',
      },
    ]);
    expect(warnings).toStrictEqual([]);
  });

  it("takes what a path item's server URL leaves open from the document's server", () => {
    const { origins, warnings } = process(
      documentWith([{ url: 'https://api.example.com/v1' }], {
        '/pets': {
          servers: [
            {
              url: 'https://{tenant}.example.com/v2',
              variables: { tenant: withoutDefault },
            },
          ],
          get: { responses },
        },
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
      "Server URL 'https://{tenant}.example.com/v2' in 'Pets': variable 'tenant' has no default or enum. Assuming host api.example.com. Set a default for the variable, or pass serverInfo for this input.",
    ]);
  });

  it("takes the document's origin for a relative path item server", () => {
    const { origins, warnings } = process(
      documentWith([{ url: 'https://api.example.com/v1' }], {
        '/pets': { servers: [{ url: '/v2' }], get: { responses } },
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

  it("takes the path item's origin, not the document's, for a relative operation server", () => {
    const { origins, warnings } = process(
      documentWith([{ url: 'http://api.example.com/v1' }], {
        '/pets': {
          servers: [{ url: 'https://pets.example.com/v2' }],
          get: { servers: [{ url: '/v3' }], responses },
        },
      }),
    );

    expect(origins).toStrictEqual([
      {
        protocol: 'https',
        host: 'pets.example.com',
        port: 443,
        path: '/v3/pets',
      },
    ]);
    expect(warnings).toStrictEqual([
      "Server URL '/v3' in 'Pets': it is relative. Assuming origin https://pets.example.com:443. Make the URL absolute, or pass serverInfo for this input.",
    ]);
  });

  it("takes what an operation's server URL leaves open from its path item's server", () => {
    const { origins, warnings } = process(
      documentWith([{ url: 'http://api.example.com/v1' }], {
        '/pets': {
          servers: [{ url: 'https://pets.example.com/v2' }],
          get: {
            servers: [
              {
                url: 'https://{region}.example.com/v3',
                variables: { region: withoutDefault },
              },
            ],
            responses,
          },
        },
      }),
    );

    expect(origins).toStrictEqual([
      {
        protocol: 'https',
        host: 'pets.example.com',
        port: 443,
        path: '/v3/pets',
      },
    ]);
    expect(warnings).toStrictEqual([
      "Server URL 'https://{region}.example.com/v3' in 'Pets': variable 'region' has no default or enum. Assuming host pets.example.com. Set a default for the variable, or pass serverInfo for this input.",
    ]);
  });

  describe('a broken path item server is reported even when no transaction uses it', () => {
    const brokenPathItem = (operationServers?: OpenApiV31.ServerObject[]) =>
      documentWith([{ url: 'https://api.example.com/v1' }], {
        '/pets': {
          servers: [{ url: '/v2' }],
          get: { servers: operationServers, responses },
        },
      });
    const warning =
      "Server URL '/v2' in 'Pets': it is relative. Assuming origin https://api.example.com:443. Make the URL absolute, or pass serverInfo for this input.";

    it('when every operation declares its own server', () => {
      const { warnings } = process(
        brokenPathItem([{ url: 'https://read.example.com' }]),
      );

      expect(warnings).toStrictEqual([warning]);
    });

    it('when the filter excludes every operation', () => {
      const { origins, warnings } = process(
        brokenPathItem(),
        undefined,
        path('/elsewhere'),
      );

      expect(origins).toStrictEqual([]);
      expect(warnings).toStrictEqual([warning]);
    });
  });

  it('reports a broken server URL shared by several path items once', () => {
    const shared = [{ url: '/v2' }];
    const { origins, warnings } = process(
      documentWith([{ url: 'https://api.example.com/v1' }], {
        '/pets': { servers: shared, get: { responses } },
        '/owners': { servers: shared, get: { responses } },
      }),
    );

    expect(origins).toHaveLength(2);
    expect(warnings).toStrictEqual([
      "Server URL '/v2' in 'Pets': it is relative. Assuming origin https://api.example.com:443. Make the URL absolute, or pass serverInfo for this input.",
    ]);
  });

  it('reports a broken server URL shared by the document and a path item once', () => {
    const shared = [
      {
        url: 'https://api.example.com:{port}/v1',
        variables: { port: withoutDefault },
      },
    ];
    const { origins, warnings } = process(
      documentWith(shared, {
        '/pets': { servers: shared, get: { responses } },
      }),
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

  it('logs a broken path item server at debug when serverInfo was passed', () => {
    const { warnings, debugs } = process(
      documentWith([{ url: 'https://api.example.com/v1' }], {
        '/pets': { servers: [{ url: '/v2' }], get: { responses } },
      }),
      { protocol: 'http', host: 'staging.internal', port: 8080, basePath: '' },
    );

    expect(warnings).toStrictEqual([]);
    expect(debugs).toStrictEqual([
      "Server URL '/v2' in 'Pets': it is relative. Assuming origin https://api.example.com:443. Make the URL absolute, or pass serverInfo for this input.",
    ]);
  });

  it('takes the servers of a referenced path item', () => {
    const document: OpenApiV31.Document = {
      ...documentWith([{ url: 'http://api.example.com/v1' }], {
        '/pets': { $ref: '#/components/pathItems/Pets' },
      }),
      components: {
        pathItems: {
          Pets: {
            servers: [{ url: 'https://pets.example.com/v2' }],
            get: { responses },
          },
        },
      },
    };

    expect(process(document).origins).toStrictEqual([
      {
        protocol: 'https',
        host: 'pets.example.com',
        port: 443,
        path: '/v2/pets',
      },
    ]);
  });

  it('ignores servers written next to a path item $ref, like every field there', () => {
    const document: OpenApiV31.Document = {
      ...documentWith([{ url: 'http://api.example.com/v1' }], {
        '/pets': {
          $ref: '#/components/pathItems/Pets',
          servers: [{ url: 'https://beside.example.com' }],
        } as OpenApiV31.PathItemObject,
      }),
      components: { pathItems: { Pets: { get: { responses } } } },
    };

    expect(process(document).origins).toStrictEqual([
      { protocol: 'http', host: 'api.example.com', port: 80, path: '/v1/pets' },
    ]);
  });

  describe('the filter sees the server the operation gets', () => {
    // The document says http, one path item https, one operation https.
    const document = documentWith([{ url: 'http://api.example.com/v1' }], {
      '/pets': {
        servers: [{ url: 'https://pets.example.com/v2' }],
        get: { responses },
      },
      '/owners': {
        get: { servers: [{ url: 'https://owners.example.com/v3' }], responses },
        post: { responses },
      },
    });

    it('selects by protocol the operations that end up on https', () => {
      expect(
        process(document, undefined, protocol('https')).origins,
      ).toStrictEqual([
        {
          protocol: 'https',
          host: 'pets.example.com',
          port: 443,
          path: '/v2/pets',
        },
        {
          protocol: 'https',
          host: 'owners.example.com',
          port: 443,
          path: '/v3/owners',
        },
      ]);
    });

    it('selects by protocol the operation that stays on http', () => {
      expect(
        process(document, undefined, protocol('http')).origins,
      ).toStrictEqual([
        {
          protocol: 'http',
          host: 'api.example.com',
          port: 80,
          path: '/v1/owners',
        },
      ]);
    });

    it('does not select by protocol an operation that ends up on http under an https document', () => {
      const reverse = documentWith([{ url: 'https://api.example.com/v1' }], {
        '/pets': {
          servers: [{ url: 'http://pets.example.com/v2' }],
          get: { responses },
        },
        '/owners': {
          get: {
            servers: [{ url: 'http://owners.example.com/v3' }],
            responses,
          },
        },
      });

      expect(
        process(reverse, undefined, protocol('https')).origins,
      ).toStrictEqual([]);
    });

    it('reports a broken operation server even when the filter excludes the operation', () => {
      const { origins, warnings } = process(
        documentWith([{ url: 'https://api.example.com/v1' }], {
          '/pets': { get: { servers: [{ url: '/v2' }], responses } },
        }),
        undefined,
        path('/elsewhere'),
      );

      expect(origins).toStrictEqual([]);
      expect(warnings).toStrictEqual([
        "Server URL '/v2' in 'Pets': it is relative. Assuming origin https://api.example.com:443. Make the URL absolute, or pass serverInfo for this input.",
      ]);
    });

    it('matches a path filter against the base path the operation gets', () => {
      expect(
        process(document, undefined, path('/v2/pets')).origins,
      ).toStrictEqual([
        {
          protocol: 'https',
          host: 'pets.example.com',
          port: 443,
          path: '/v2/pets',
        },
      ]);
      expect(
        process(document, undefined, path('/v1/pets')).origins,
      ).toStrictEqual([]);
    });
  });
});
