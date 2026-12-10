import { execFileSync } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NoopLogger, ThymianBaseError } from '@thymian/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadAndUpgrade, validateOpenApi } from '../src/load-openapi.js';
import {
  confinedReadFiles,
  type ExternalRefOptions,
  normalizeOrigins,
} from '../src/ref-loaders.js';

// Regression tests for GHSA-mfg6-jmhf-7cmh: a $ref in spec content must not read files outside
// the project, fetch from origins nobody allowed, or hang the run.

const MARKER = 'THYMIAN_REF_MARKER';

function specWithSchemaRef(ref: string, extra: Record<string, unknown> = {}) {
  return {
    openapi: '3.1.0',
    info: { title: 't', version: '1' },
    paths: {
      '/a': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { p: { $ref: ref, ...extra } },
                },
              },
            },
          },
          responses: { '200': { description: 'ok' } },
        },
      },
    },
  };
}

// The F-002 chain: an Example Object whose value the sampler sends as the request body.
function specWithExampleRef(ref: string) {
  return {
    openapi: '3.0.3',
    info: { title: 't', version: '1' },
    paths: {
      '/items': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'string' },
                examples: { ex: { $ref: ref } },
              },
            },
          },
          responses: { '200': { description: 'ok' } },
        },
      },
    },
  };
}

async function expectRefused(
  promise: Promise<unknown>,
  message: string | RegExp,
): Promise<ThymianBaseError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ThymianBaseError);
    const thymianError = error as ThymianBaseError;
    expect(thymianError.options.name).toBe('OpenAPIRefNotAllowedError');
    expect(thymianError.message).toMatch(message);
    expect(JSON.stringify(thymianError)).not.toContain(MARKER);
    return thymianError;
  }
  return expect.fail('the $ref should have been refused');
}

type Server = { url: string; hits: string[]; close: () => Promise<void> };

async function startServer(handler: http.RequestListener): Promise<Server> {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url ?? '');
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    hits,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function json(res: http.ServerResponse, body: unknown) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

describe('$ref confinement (GHSA-mfg6-jmhf-7cmh)', () => {
  let base: string;
  let project: string;
  const servers: Server[] = [];

  const load = (
    spec: unknown,
    externalRefs: ExternalRefOptions = {},
    file = 'spec.json',
  ) =>
    writeFile(join(project, file), JSON.stringify(spec)).then(() =>
      loadAndUpgrade(file, project, new NoopLogger(), false, externalRefs),
    );

  beforeEach(async () => {
    // realpath: on macOS the temp dir is reached through the /var -> /private/var symlink
    base = await realpath(await mkdtemp(join(tmpdir(), 'thymian-refs-')));
    project = join(base, 'project');
    await mkdir(project);
    await mkdir(join(base, 'outside'));
    await writeFile(
      join(base, 'outside', 'outside.json'),
      JSON.stringify({ type: 'string', const: MARKER }),
    );
    await writeFile(
      join(base, 'outside', 'state.json'),
      JSON.stringify({ outputs: { x: { value: MARKER } } }),
    );
  });

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
    await rm(base, { recursive: true, force: true });
  });

  describe('file $refs', () => {
    it('refuses a ../ traversal out of the project at a schema position', async () => {
      const error = await expectRefused(
        load(specWithSchemaRef('../outside/outside.json')),
        /^Refusing to load '\.\.\/outside\/outside\.json': a \$ref may only point to files inside/,
      );
      expect(error.options.suggestions).toContainEqual(
        expect.stringContaining(
          `The working directory is '${project}'. If that is not your project directory, set it with the --cwd flag`,
        ),
      );
    });

    it('refuses a ../ traversal at an Example Object (the request-body chain)', async () => {
      await expectRefused(
        load(specWithExampleRef('../outside/state.json#/outputs/x')),
        /Refusing to load '\.\.\/outside\/state\.json'/,
      );
    });

    it('refuses a $id that rebases a relative $ref out of the project', async () => {
      await expectRefused(
        load(
          specWithSchemaRef('outside.json', {
            $id: join(base, 'outside', 'base.json'),
          }),
        ),
        /Refusing to load/,
      );
    });

    it('refuses a symlink inside the project that points outside it', async () => {
      await symlink(
        join(base, 'outside', 'outside.json'),
        join(project, 'link.json'),
      );

      await expectRefused(
        load(specWithSchemaRef('./link.json')),
        /Refusing to load 'link\.json'/,
      );
    });

    it.skipIf(process.platform === 'win32')(
      'refuses a FIFO instead of hanging on it',
      async () => {
        execFileSync('mkfifo', [join(project, 'fifo.json')]);

        await expectRefused(
          load(specWithSchemaRef('./fifo.json')),
          /may only point to a regular file/,
        );
      },
    );

    it('refuses a directory', async () => {
      await mkdir(join(project, 'dir.json'));

      await expectRefused(
        load(specWithSchemaRef('./dir.json')),
        /may only point to a regular file/,
      );
    });

    it('refuses a file larger than maxSize', async () => {
      await writeFile(
        join(project, 'big.json'),
        JSON.stringify({ type: 'string', description: 'x'.repeat(2048) }),
      );

      await expectRefused(
        load(specWithSchemaRef('./big.json'), { maxSize: 1024 }),
        /more than the limit of 1024 bytes/,
      );
    });

    it('loads a $ref within the working directory, also through ../ from a subdirectory', async () => {
      await mkdir(join(project, 'specs'));
      await mkdir(join(project, 'shared'));
      await writeFile(
        join(project, 'shared', 'p.json'),
        JSON.stringify({ type: 'string', const: 'inside' }),
      );

      const result = await load(
        specWithSchemaRef('../shared/p.json'),
        {},
        join('specs', 'spec.json'),
      );

      expect(JSON.stringify(result.document)).toContain('inside');
    });

    it('loads a $ref into a directory listed in allowedDirectories', async () => {
      const result = await load(specWithSchemaRef('../outside/outside.json'), {
        allowedDirectories: ['../outside'],
      });

      expect(JSON.stringify(result.document)).toContain(MARKER);
    });

    it('allows the directory of a --spec file outside the working directory', async () => {
      await writeFile(
        join(base, 'outside', 'spec.json'),
        JSON.stringify(specWithSchemaRef('./outside.json')),
      );

      const result = await loadAndUpgrade(
        join(base, 'outside', 'spec.json'),
        project,
        new NoopLogger(),
      );

      expect(JSON.stringify(result.document)).toContain(MARKER);
    });

    it('reports a refused $ref as a tool error from validateOpenApi', async () => {
      await writeFile(
        join(project, 'spec.json'),
        JSON.stringify(specWithSchemaRef('../outside/outside.json')),
      );

      const result = await validateOpenApi('spec.json', { cwd: project });

      expect(result.status).toBe('error');
      expect(result.issues[0]?.code).toBe('OpenAPIRefNotAllowedError');
    });

    it('refuses every file from a document that was fetched', async () => {
      const loader = confinedReadFiles({
        allowedRoots: [project],
        maxSize: 1024,
        cwd: project,
        remoteRoot: 'https://user:pw@example.com/spec.json?token=t',
      });

      const error = await expectRefused(
        loader.exec(join(project, 'spec.json')),
        /fetched from 'https:\/\/example\.com\/spec\.json' may not reference local files/,
      );
      expect(error.message).not.toContain('token');
    });
  });

  describe('URL $refs', () => {
    const serve = async (handler: http.RequestListener) => {
      const server = await startServer(handler);
      servers.push(server);
      return server;
    };

    it('refuses a URL $ref by default without sending a request', async () => {
      const internal = await serve((_, res) => json(res, { const: MARKER }));

      await expectRefused(
        load(specWithSchemaRef(`${internal.url}/x.json?secret=1`)),
        `Refusing to fetch '${internal.url}/x.json': the origin '${internal.url}' is not allowed for $refs.`,
      );
      expect(internal.hits).toEqual([]);
    });

    it('fetches a URL $ref from an allowed origin', async () => {
      const allowed = await serve((_, res) =>
        json(res, { type: 'string', const: MARKER }),
      );

      const result = await load(specWithSchemaRef(`${allowed.url}/x.json`), {
        allowedOrigins: [`${allowed.url}/`],
      });

      expect(JSON.stringify(result.document)).toContain(MARKER);
    });

    it('refuses a redirect from an allowed origin to another origin', async () => {
      const internal = await serve((_, res) => json(res, { const: MARKER }));
      const allowed = await serve((_, res) => {
        res.writeHead(302, { location: `${internal.url}/latest/meta-data` });
        res.end();
      });

      await expectRefused(
        load(specWithSchemaRef(`${allowed.url}/x.json`), {
          allowedOrigins: [allowed.url],
        }),
        `Refusing to fetch '${internal.url}/latest/meta-data' (redirected from '${allowed.url}/x.json')`,
      );
      expect(internal.hits).toEqual([]);
    });

    it('follows a redirect within allowed origins up to maxRedirects', async () => {
      const allowed = await serve((req, res) => {
        if (req.url === '/final.json') {
          json(res, { type: 'string', const: MARKER });
          return;
        }
        res.writeHead(301, { location: '/final.json' });
        res.end();
      });

      const result = await load(specWithSchemaRef(`${allowed.url}/x.json`), {
        allowedOrigins: [allowed.url],
      });
      expect(JSON.stringify(result.document)).toContain(MARKER);

      await expectRefused(
        load(specWithSchemaRef(`${allowed.url}/y.json`), {
          allowedOrigins: [allowed.url],
          maxRedirects: 0,
        }),
        /redirects more than 0 times/,
      );
    });

    it('refuses a response body larger than maxSize, also without Content-Length', async () => {
      const allowed = await serve((_, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        // chunked: no Content-Length, so only the streamed byte count can stop it
        for (let i = 0; i < 64; i++) {
          res.write(' '.repeat(1024));
        }
        res.end('{}');
      });

      await expectRefused(
        load(specWithSchemaRef(`${allowed.url}/x.json`), {
          allowedOrigins: [allowed.url],
          maxSize: 4096,
        }),
        /larger than the limit of 4096 bytes/,
      );
    });

    it('gives up on a URL that does not respond within the timeout', async () => {
      const slow = await serve(() => {
        // never answers
      });

      await expectRefused(
        load(specWithSchemaRef(`${slow.url}/x.json`), {
          allowedOrigins: [slow.url],
          timeout: 200,
        }),
        /did not respond within 200 ms/,
      );
    });

    it('allows the origin of a --spec URL for the $refs it contains', async () => {
      const origin = await serve((req, res) => {
        if (req.url === '/spec.json') {
          json(res, specWithSchemaRef('./p.json'));
          return;
        }
        json(res, { type: 'string', const: MARKER });
      });

      const result = await loadAndUpgrade(
        `${origin.url}/spec.json`,
        project,
        new NoopLogger(),
      );

      expect(JSON.stringify(result.document)).toContain(MARKER);
    });
  });

  describe('normalizeOrigins', () => {
    it('reduces an entry to its origin', () => {
      expect(normalizeOrigins(['https://example.com/path/'])).toEqual([
        'https://example.com',
      ]);
    });

    it('rejects an entry that is not an http(s) origin', () => {
      expect(() => normalizeOrigins(['example.com'])).toThrow(
        /Invalid entry 'example\.com'/,
      );
      expect(() => normalizeOrigins(['file:///etc'])).toThrow(ThymianBaseError);
    });
  });
});
