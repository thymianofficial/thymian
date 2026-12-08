import {
  type HttpRequest,
  type HttpResponse,
  isThymianError,
  ThymianBaseError,
} from '@thymian/core';
import { request } from 'undici';

import { decodeBody } from './decode-body.js';
import type { HttpMethod } from './types.js';

export function isValidHttpMethod(method: string): method is HttpMethod {
  return [
    'GET',
    'POST',
    'PUT',
    'DELETE',
    'PATCH',
    'OPTIONS',
    'HEAD',
    'CONNECT',
    'TRACE',
  ].includes(method.toUpperCase());
}

/**
 * `scheme://host[:port]`, with a default port left out.
 *
 * Spelled out rather than read off `URL.origin`, which is the string `null`
 * for every scheme outside the URL standard's special ones, so two different
 * hosts under such a scheme would compare equal.
 */
function originOf(url: URL): string {
  return `${url.protocol}//${url.host}`;
}

/**
 * The URL a request is sent to, which is always on the request's own origin.
 *
 * `path` comes from the API description and from hooks, and resolving it
 * against the origin lets it choose the host: the URL parser reads a path
 * that starts with `//`, with `/\`, or with either of them split by a TAB or
 * a line break, as naming a host of its own, and an absolute URL replaces the
 * origin outright. The origin is what the user pointed the run at, and what
 * the credentials an `authorize` hook added are meant for, so a request that
 * resolves anywhere else is refused before anything is sent.
 *
 * Compared after parsing, so no spelling of such a path has to be listed here,
 * and an origin written with a default port, a trailing slash or a base path
 * is not refused.
 */
export function resolveRequestUrl(httpRequest: HttpRequest): URL {
  const origin = new URL(httpRequest.origin);
  const url = new URL(httpRequest.path, origin);

  if (originOf(url) !== originOf(origin)) {
    throw new ThymianBaseError(
      `Refused to send ${httpRequest.method.toUpperCase()} request: path ${JSON.stringify(
        httpRequest.path,
      )} resolves to origin ${originOf(url)}, but the request is for origin ${originOf(
        origin,
      )}.`,
      {
        name: 'RequestOriginMismatchError',
        ref: 'https://thymian.dev/references/errors/request-origin-mismatch-error/',
        // Scoped to the one request, so it must not end the run (ADR-0024).
        severity: 'warn',
        suggestions: [
          'Check the path in the API description, and the values its path parameters are given, for a leading "//" or "/\\".',
          'A request to another origin needs that origin on the request itself, not in its path.',
        ],
      },
    );
  }

  return url;
}

/**
 * Whether a request was refused by {@link resolveRequestUrl}, as opposed to
 * any other way dispatching can fail.
 */
export function isRequestOriginMismatchError(error: unknown): boolean {
  return isThymianError(error) && error.name === 'RequestOriginMismatchError';
}

export type HttpRequestDispatchOptions = {
  timeout: number;
};

export async function dispatchHttpRequest(
  httpRequest: HttpRequest,
  options: Partial<HttpRequestDispatchOptions> = {},
): Promise<HttpResponse> {
  const opts = {
    timeout: 5000,
    ...options,
  };

  const method = httpRequest.method.toUpperCase();

  if (!isValidHttpMethod(method)) {
    throw new Error('Invalid HTTP method.');
  }

  const url = resolveRequestUrl(httpRequest);

  const start = performance.now();

  const response = await request(url.toString(), {
    method,
    headers: httpRequest.headers,
    body: decodeBody(httpRequest.body, httpRequest.bodyEncoding),
    bodyTimeout: opts.timeout,
    headersTimeout: opts.timeout,
  });

  const res: HttpResponse = {
    bodyEncoding: '',
    duration: performance.now() - start,
    headers: response.headers,
    statusCode: response.statusCode,
    trailers: response.trailers,
  };

  const body = await response.body.text();

  if (body) {
    res.body = body;
  }

  return res;
}
