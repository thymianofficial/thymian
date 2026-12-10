import { realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

import type { LoaderPlugin } from '@scalar/json-magic/bundle';
import { fetchUrls, readFiles } from '@scalar/json-magic/bundle/plugins/node';
import { ThymianBaseError } from '@thymian/core';

/**
 * Limits on what the bundler may load while it resolves a document's `$ref`s. The document the
 * user names (`--spec`) is trusted; what it references is spec content and is not.
 */
export type ExternalRefOptions = {
  /** Directories, beside the working directory, that a file `$ref` may resolve into. Relative entries resolve against the working directory. */
  allowedDirectories?: string[];
  /** Origins (`scheme://host[:port]`) that a URL `$ref` may be fetched from. */
  allowedOrigins?: string[];
  /** Largest file or response body in bytes. */
  maxSize?: number;
  /** Milliseconds one URL `$ref` may take, redirects and body included. */
  timeout?: number;
  /** Redirects one URL `$ref` may follow; each hop must stay on an allowed origin. */
  maxRedirects?: number;
};

export const DEFAULT_MAX_SIZE = 32 * 1024 * 1024;
export const DEFAULT_TIMEOUT = 10_000;
export const DEFAULT_MAX_REDIRECTS = 5;

const REF_NOT_ALLOWED_ERROR_REF =
  'https://thymian.dev/references/errors/openapi-ref-not-allowed-error/';

export function refNotAllowedError(
  message: string,
  suggestions: string[],
  cause?: unknown,
): ThymianBaseError {
  return new ThymianBaseError(message, {
    name: 'OpenAPIRefNotAllowedError',
    ref: REF_NOT_ALLOWED_ERROR_REF,
    suggestions,
    ...(cause === undefined ? {} : { cause }),
  });
}

export function isRefNotAllowedError(
  error: unknown,
): error is ThymianBaseError {
  return (
    error instanceof ThymianBaseError &&
    error.options.name === 'OpenAPIRefNotAllowedError'
  );
}

// Messages are shown in the terminal, so a URL loses its credentials and query string there.
export function redactUrl(value: string): string {
  try {
    const url = new URL(value);
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    const queryStart = value.indexOf('?');
    return queryStart === -1 ? value : value.slice(0, queryStart);
  }
}

function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

async function realpathOrUndefined(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch {
    return undefined;
  }
}

// A relative path is shown with '/', the way a $ref spells it, on every platform.
function displayPath(path: string, cwd: string): string {
  const rel = relative(cwd, path);
  return rel === '' || isAbsolute(rel) ? path : rel.split(sep).join('/');
}

export type ConfinedReadFilesOptions = {
  /** Absolute directories a file may resolve into. */
  allowedRoots: string[];
  maxSize: number;
  /** Only used to shorten paths in messages. */
  cwd: string;
  /** Set when the document being bundled was fetched: it may then not read local files at all. */
  remoteRoot?: string;
};

/**
 * json-magic's `readFiles()` with its `exec` confined: the path, after symlinks are resolved,
 * must lie inside an allowed root, must be a regular file (not a FIFO or a device such as
 * `/dev/zero`), and must not exceed `maxSize`. A refused path throws an
 * `OpenAPIRefNotAllowedError`, which aborts `bundle()`; a missing file stays `{ ok: false }` so the
 * existing missing-reference reporting still applies.
 *
 * `exec` receives the path json-magic already resolved, so `../` traversal, absolute `$ref`s and a
 * `$id` that rebases relative refs are all checked on their final value.
 */
export function confinedReadFiles(
  options: ConfinedReadFilesOptions,
): LoaderPlugin {
  const inner = readFiles();
  const lexicalRoots = options.allowedRoots.map((root) => resolve(root));
  const realRoots = Promise.all(lexicalRoots.map(realpathOrUndefined)).then(
    (roots) => roots.filter((root): root is string => root !== undefined),
  );

  const outsideError = (shown: string) =>
    refNotAllowedError(
      `Refusing to load '${shown}': a $ref may only point to files inside the working directory or the directories allowed in the OpenAPI plugin options.`,
      [
        'Move the referenced file into the project directory.',
        `The working directory is '${options.cwd}'. If that is not your project directory, set it with the --cwd flag (relative --spec paths resolve against it too).`,
        'If the file is trusted, add its directory to "externalRefs.allowedDirectories" in the options of @thymian/plugin-openapi.',
      ],
    );

  return {
    type: 'loader',
    validate: inner.validate,
    exec: async (value) => {
      if (options.remoteRoot !== undefined) {
        throw refNotAllowedError(
          `Refusing to load '${value}': the document fetched from '${redactUrl(options.remoteRoot)}' may not reference local files.`,
          [
            'Reference only URLs from a document that was loaded from a URL, or download the document and its files and load them locally.',
          ],
        );
      }

      // Relative values come from a document without a location (inline content); the bundler
      // hands them to the file system as they are, so they resolve against the process cwd.
      const lexical = resolve(value);
      const shown = displayPath(lexical, options.cwd);

      // Check the path as written first, so a refused path never reveals whether it exists.
      if (!lexicalRoots.some((root) => isWithin(root, lexical))) {
        throw outsideError(shown);
      }

      const real = await realpathOrUndefined(lexical);
      if (real === undefined) {
        return { ok: false };
      }

      if (!(await realRoots).some((root) => isWithin(root, real))) {
        throw outsideError(shown);
      }

      const stats = await stat(real);
      if (!stats.isFile()) {
        throw refNotAllowedError(
          `Refusing to load '${shown}': a $ref may only point to a regular file.`,
          ['Point the $ref at a JSON or YAML file.'],
        );
      }

      if (stats.size > options.maxSize) {
        throw refNotAllowedError(
          `Refusing to load '${shown}': it is ${stats.size} bytes, more than the limit of ${options.maxSize} bytes.`,
          [
            'If the file is trusted, raise "externalRefs.maxSize" in the options of @thymian/plugin-openapi.',
          ],
        );
      }

      return inner.exec(real);
    },
  };
}

export type GuardedFetchUrlsOptions = {
  /** Origins as `URL.origin` gives them. */
  allowedOrigins: string[];
  maxSize: number;
  timeout: number;
  maxRedirects: number;
};

function parseUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

function originNotAllowedError(url: string, redirectedFrom?: string) {
  const origin = parseUrl(url)?.origin ?? redactUrl(url);
  const via =
    redirectedFrom === undefined
      ? ''
      : ` (redirected from '${redactUrl(redirectedFrom)}')`;

  return refNotAllowedError(
    `Refusing to fetch '${redactUrl(url)}'${via}: the origin '${origin}' is not allowed for $refs.`,
    [
      `If the origin is trusted, add "${origin}" to "externalRefs.allowedOrigins" in the options of @thymian/plugin-openapi.`,
    ],
  );
}

async function readLimited(
  response: Response,
  maxSize: number,
  url: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const tooLarge = () =>
    refNotAllowedError(
      `Refusing to load '${redactUrl(url)}': the response is larger than the limit of ${maxSize} bytes.`,
      [
        'If the URL is trusted, raise "externalRefs.maxSize" in the options of @thymian/plugin-openapi.',
      ],
    );

  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxSize) {
    await response.body?.cancel();
    throw tooLarge();
  }

  if (!response.body) {
    return new Uint8Array();
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > maxSize) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/**
 * Fetches `url` only from allowed origins: redirects are followed by hand so every hop is
 * checked, the whole exchange shares one timeout, and the body is read up to `maxSize` bytes.
 */
export async function guardedFetch(
  url: string,
  options: GuardedFetchUrlsOptions,
): Promise<Response> {
  const allowed = new Set(options.allowedOrigins);
  // Credentials in a URL need no check here: fetch() refuses such a URL by itself.
  const isAllowed = (target: URL) =>
    (target.protocol === 'http:' || target.protocol === 'https:') &&
    allowed.has(target.origin);

  const signal = AbortSignal.timeout(options.timeout);
  let current = url;
  let previous: string | undefined;

  try {
    for (let redirects = 0; ; redirects++) {
      const target = parseUrl(current);
      if (!target || !isAllowed(target)) {
        throw originNotAllowedError(current, previous);
      }

      const response = await fetch(target, { redirect: 'manual', signal });
      const location = response.headers.get('location');

      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        if (redirects >= options.maxRedirects) {
          throw refNotAllowedError(
            `Refusing to load '${redactUrl(url)}': it redirects more than ${options.maxRedirects} times.`,
            ['Reference the final URL directly.'],
          );
        }
        previous = current;
        current = new URL(location, target).toString();
        continue;
      }

      const body = await readLimited(response, options.maxSize, current);
      // These statuses may not carry a body, and the Response constructor throws if given one.
      const nullBody = [101, 103, 204, 205, 304].includes(response.status);
      return new Response(nullBody ? null : body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    }
  } catch (error) {
    if (signal.aborted) {
      throw refNotAllowedError(
        `Refusing to load '${redactUrl(url)}': it did not respond within ${options.timeout} ms.`,
        [
          'If the URL is trusted and slow, raise "externalRefs.timeout" in the options of @thymian/plugin-openapi.',
        ],
        error,
      );
    }
    throw error;
  }
}

/**
 * json-magic's `fetchUrls()` with its `fetch` replaced by {@link guardedFetch}. json-magic swallows
 * every fetch error into `{ ok: false }`, so a refusal is remembered per URL and rethrown from
 * `exec`, where it aborts `bundle()`. A disallowed origin is refused before json-magic sees it.
 */
export function guardedFetchUrls(
  options: GuardedFetchUrlsOptions,
): LoaderPlugin {
  const refusals = new Map<string, ThymianBaseError>();

  const inner = fetchUrls({
    fetch: async (input) => {
      const url = String(input);
      try {
        return await guardedFetch(url, options);
      } catch (error) {
        if (isRefNotAllowedError(error)) {
          refusals.set(url, error);
        }
        throw error;
      }
    },
  });

  const allowed = new Set(options.allowedOrigins);

  return {
    type: 'loader',
    validate: inner.validate,
    exec: async (value) => {
      const target = parseUrl(value);
      if (!target || !allowed.has(target.origin)) {
        throw originNotAllowedError(value);
      }

      const result = await inner.exec(value);
      const refusal = refusals.get(value);
      if (refusal) {
        throw refusal;
      }
      return result;
    },
  };
}

/** Normalizes configured origins to `URL.origin`, so `https://example.com/` matches `https://example.com`. */
export function normalizeOrigins(origins: readonly string[]): string[] {
  return origins.map((origin) => {
    const url = parseUrl(origin);
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
      throw new ThymianBaseError(
        `Invalid entry '${origin}' in "externalRefs.allowedOrigins" of @thymian/plugin-openapi: expected an http or https origin such as https://example.com.`,
        { name: 'InvalidPluginOptionsError' },
      );
    }
    return url.origin;
  });
}

export type RefLoaderContext = {
  cwd: string;
  /** The document the user named: a file path (absolute), a URL, or inline content. */
  root:
    | { kind: 'file'; path: string }
    | { kind: 'url'; url: string }
    | { kind: 'inline' };
};

/**
 * The two loaders `loadOpenApi` hands to `bundle()`. The root document is always loadable:
 * a root file's directory joins the allowed directories and a root URL's origin the allowed
 * origins. A root URL may not reach local files.
 */
export async function createRefLoaders(
  context: RefLoaderContext,
  options: ExternalRefOptions = {},
): Promise<{ files: LoaderPlugin; urls: LoaderPlugin }> {
  const { cwd, root } = context;
  const maxSize = options.maxSize ?? DEFAULT_MAX_SIZE;

  const allowedRoots = [
    cwd,
    ...(options.allowedDirectories ?? []).map((dir) => resolve(cwd, dir)),
  ];
  if (root.kind === 'file') {
    allowedRoots.push(dirname(root.path));
    // A root reached through a symlink keeps its real directory reachable too.
    const real = await realpathOrUndefined(root.path);
    if (real) {
      allowedRoots.push(dirname(real));
    }
  }

  const allowedOrigins = normalizeOrigins(options.allowedOrigins ?? []);
  if (root.kind === 'url') {
    const origin = parseUrl(root.url)?.origin;
    if (origin) {
      allowedOrigins.push(origin);
    }
  }

  return {
    files: confinedReadFiles({
      allowedRoots,
      maxSize,
      cwd,
      ...(root.kind === 'url' ? { remoteRoot: root.url } : {}),
    }),
    urls: guardedFetchUrls({
      allowedOrigins,
      maxSize,
      timeout: options.timeout ?? DEFAULT_TIMEOUT,
      maxRedirects: options.maxRedirects ?? DEFAULT_MAX_REDIRECTS,
    }),
  };
}
