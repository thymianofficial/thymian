import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { type HttpRequest, serializeRequest } from '@thymian/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { dispatchHttpRequest, resolveRequestUrl } from '../src/dispatch.js';

type Listener = {
  origin: string;
  host: string;
  /** Request targets and Authorization headers this listener was sent. */
  received: { url: string; authorization: string | undefined }[];
  close: () => Promise<void>;
};

/** A loopback HTTP server on an ephemeral port that records what reaches it. */
async function listen(): Promise<Listener> {
  const received: Listener['received'] = [];

  const server: Server = createServer((req, res) => {
    received.push({
      url: req.url ?? '',
      authorization: req.headers.authorization,
    });
    res.end('ok');
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    origin: `http://${host}`,
    host,
    received,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections();
      }),
  };
}

const AUTHORIZATION = 'Bearer dispatch-test-token';

describe('dispatchHttpRequest', () => {
  /** The origin the request names: the only host a request may reach. */
  let target: Listener;
  /** A second host, which a path must never be able to select. */
  let other: Listener;

  beforeEach(async () => {
    [target, other] = await Promise.all([listen(), listen()]);
  });

  afterEach(async () => {
    await Promise.all([target.close(), other.close()]);
  });

  function requestFor(path: string, origin = target.origin): HttpRequest {
    return {
      origin,
      path,
      method: 'GET',
      headers: { authorization: AUTHORIZATION },
    };
  }

  it('sends a request with an ordinary path to the request origin', async () => {
    const response = await dispatchHttpRequest(requestFor('/marker?a=1'));

    expect(response.statusCode).toBe(200);
    expect(target.received).toEqual([
      { url: '/marker?a=1', authorization: AUTHORIZATION },
    ]);
    expect(other.received).toEqual([]);
  });

  /**
   * The WHATWG URL parser reads each of these as naming a host of its own: a
   * backslash counts as a slash in an http(s) URL, and TAB, LF and CR are
   * removed before parsing, so the first three start with `//` by the time
   * the parser decides what the reference is relative to. The fourth is not a
   * relative reference at all.
   */
  it.each([
    ['a backslash after the leading slash', (host: string) => `/\\${host}/x`],
    ['a TAB between two slashes', (host: string) => `/\t/${host}/x`],
    ['two leading slashes', (host: string) => `//${host}/x`],
    ['an absolute URL', (host: string) => `http://${host}/x`],
  ])(
    'refuses a path with %s that resolves to another host',
    async (_, pathTo) => {
      const path = pathTo(other.host);

      await expect(dispatchHttpRequest(requestFor(path))).rejects.toMatchObject(
        {
          name: 'RequestOriginMismatchError',
          options: { severity: 'warn' },
        },
      );

      expect(other.received).toEqual([]);
      expect(target.received).toEqual([]);
    },
  );

  it('names the path and both origins in the refusal', async () => {
    const path = `/\\${other.host}/x`;

    const error: unknown = await dispatchHttpRequest(requestFor(path)).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(Error);

    const { message } = error as Error;

    expect(message).toContain(JSON.stringify(path));
    expect(message).toContain(target.origin);
    expect(message).toContain(other.origin);
  });

  /**
   * The second way a description produces such a path: the path template is
   * harmless, and expanding a path parameter to the empty string is what puts
   * two slashes at the front. Serialized by core, as the test pipeline does,
   * so this fails if core's output for such a template ever stops being
   * refused here.
   */
  it('refuses a path that an empty path parameter turned into another host', async () => {
    const request = serializeRequest({
      requestTemplate: {
        origin: target.origin,
        // The TAB keeps the port from being read as a `:param` placeholder;
        // the URL parser drops it.
        path: `/{x}/${other.host.replace(':', ':\t')}/y`,
        pathParameters: { x: '' },
        method: 'GET',
        query: {},
        authorize: true,
        headers: { authorization: AUTHORIZATION },
        cookies: {},
      },
    });

    expect(request.path.startsWith('//')).toBe(true);

    await expect(dispatchHttpRequest(request)).rejects.toMatchObject({
      name: 'RequestOriginMismatchError',
    });

    expect(other.received).toEqual([]);
    expect(target.received).toEqual([]);
  });

  /**
   * The check compares where the URL resolves to, not how the origin or the
   * path is spelled — so none of these spellings of the target is refused.
   */
  it.each([
    ['a trailing slash', (origin: string) => `${origin}/`],
    [
      'an upper-case scheme',
      (origin: string) => origin.replace('http', 'HTTP'),
    ],
    ['a base path', (origin: string) => `${origin}/base`],
  ])('sends to an origin written with %s', async (_, spell) => {
    const response = await dispatchHttpRequest(
      requestFor('/marker', spell(target.origin)),
    );

    expect(response.statusCode).toBe(200);
    expect(target.received).toEqual([
      { url: '/marker', authorization: AUTHORIZATION },
    ]);
  });

  it('sends a path that names the request origin itself', async () => {
    await dispatchHttpRequest(requestFor(`//${target.host}/marker`));

    expect(target.received).toEqual([
      { url: '/marker', authorization: AUTHORIZATION },
    ]);
  });
});

/** Parsing only: nothing here opens a connection. */
describe('resolveRequestUrl', () => {
  const request = (origin: string, path: string): HttpRequest => ({
    origin,
    path,
    method: 'GET',
  });

  it.each([
    ['http://api.test:80', '/a', 'http://api.test/a'],
    ['http://api.test', '/a', 'http://api.test/a'],
    ['https://api.test:443', '/a?b=c', 'https://api.test/a?b=c'],
    ['https://API.test', '/a', 'https://api.test/a'],
    ['http://api.test:8080', '/a', 'http://api.test:8080/a'],
  ])('resolves %s and %s to %s', (origin, path, expected) => {
    expect(resolveRequestUrl(request(origin, path)).href).toBe(expected);
  });

  it.each([
    ['another host', 'http://api.test:8080', '/\\other.test/a'],
    ['another port', 'http://api.test:8080', '//api.test:8081/a'],
    ['the default port', 'http://api.test:8080', '//api.test/a'],
    ['another scheme', 'http://api.test', 'https://api.test/a'],
  ])('refuses a path that resolves to %s', (_, origin, path) => {
    expect(() => resolveRequestUrl(request(origin, path))).toThrowError(
      expect.objectContaining({ name: 'RequestOriginMismatchError' }),
    );
  });
});
