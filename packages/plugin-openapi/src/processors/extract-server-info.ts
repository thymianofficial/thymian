import { type Logger, NoopLogger } from '@thymian/core';
import type { OpenAPIV3_1 as OpenApiV31 } from 'openapi-types';

export type ServerInfo = {
  port: number;
  host: string;
  protocol: 'http' | 'https';
  basePath: string;
};

export const defaultServerInfo: ServerInfo = {
  basePath: '',
  host: 'localhost',
  port: 8080,
  protocol: 'http',
};

export type ServerInfoContext = {
  /** Name of the document the servers come from, as messages show it. */
  sourceName?: string;
  /** The fallback is the person's own `serverInfo`, so assuming it is no surprise. */
  fallbackFromUser?: boolean;
};

const VARIABLE = /\{(.*?)}/g;
// scheme, authority and path of a URL template, RFC 3986 appendix B
const URL_PARTS = /^(?:([^:/?#]+):)?(?:\/\/([^/?#]*))?([^?#]*)/;
const AUTHORITY_PARTS = /^(\[[^\]]*]|[^:]*)(?::(.*))?$/;

function defaultPort(protocol: ServerInfo['protocol']): number {
  return protocol === 'https' ? 443 : 80;
}

// The parser lowercases and punycodes a host; one it rejects stays as the document wrote it.
function normalisedHost(protocol: string, host: string): string {
  try {
    return new URL(`${protocol}://${host}`).hostname;
  } catch {
    return host;
  }
}

// Normalised like any URL path, but a placeholder stays readable as `{name}`.
function normalisedPath(path: string): string {
  return new URL(path, 'http://base').pathname
    .replaceAll('%7B', '{')
    .replaceAll('%7D', '}');
}

function resolveVariables(
  template: string,
  server: OpenApiV31.ServerObject,
  unresolved: Set<string>,
): { value: string; complete: boolean } {
  let complete = true;

  const value = template.replaceAll(VARIABLE, (match, variable: string) => {
    const resolved =
      server.variables?.[variable]?.default ??
      server.variables?.[variable]?.enum?.[0];

    if (resolved === undefined) {
      unresolved.add(variable);
      complete = false;
      return match;
    }

    return resolved;
  });

  return { value, complete };
}

export function extractServerInfo(
  serverObjects: OpenApiV31.ServerObject[] = [],
  defaultInfo: ServerInfo = defaultServerInfo,
  logger: Logger = new NoopLogger(),
  context: ServerInfoContext = {},
): ServerInfo {
  const localServer =
    serverObjects.find((serverObject) =>
      serverObject.url.includes('localhost'),
    ) ?? serverObjects[0];

  const log = context.fallbackFromUser ? logger.debug : logger.warn;
  const reportNoAbsoluteUrl = () => {
    const { protocol, host, port } = defaultInfo;

    log.call(
      logger,
      `'${context.sourceName}' declares no absolute server URL. Assuming ${protocol}://${host}:${port}. Add one to servers, or pass serverInfo for this input.`,
    );
  };

  if (!localServer) {
    reportNoAbsoluteUrl();
    return { ...defaultInfo };
  }

  const [, scheme = '', authority, path = ''] =
    URL_PARTS.exec(localServer.url) ?? [];

  if (!scheme || authority === undefined) {
    reportNoAbsoluteUrl();

    return {
      ...defaultInfo,
      basePath: normalisedPath(
        resolveVariables(localServer.url, localServer, new Set()).value,
      ),
    };
  }

  const [, hostTemplate = '', portTemplate = ''] =
    AUTHORITY_PARTS.exec(authority) ?? [];

  const unresolved = new Set<string>();
  const assumed: string[] = [];

  const resolvedScheme = resolveVariables(scheme, localServer, unresolved);
  let protocol = resolvedScheme.value.toLowerCase() as ServerInfo['protocol'];
  if (!resolvedScheme.complete) {
    protocol = defaultInfo.protocol;
    assumed.push(`protocol ${protocol}`);
  }

  const resolvedHost = resolveVariables(hostTemplate, localServer, unresolved);
  let host = defaultInfo.host;
  if (resolvedHost.complete) {
    host = normalisedHost(protocol, resolvedHost.value);
  } else {
    assumed.push(`host ${host}`);
  }

  const resolvedPort = resolveVariables(portTemplate, localServer, unresolved);
  const declaredPort = parseInt(resolvedPort.value);
  let port = Number.isNaN(declaredPort) ? defaultPort(protocol) : declaredPort;
  if (!resolvedPort.complete) {
    port = defaultPort(protocol);
    assumed.push(`port ${port}`);
  }

  const pathVariables = new Set<string>();
  const resolvedPath = resolveVariables(path, localServer, pathVariables);
  pathVariables.forEach((name) => unresolved.add(name));
  const basePath = normalisedPath(resolvedPath.value);

  if (unresolved.size > 0) {
    const declared = [...unresolved].filter(
      (name) => localServer.variables?.[name] !== undefined,
    );
    const undeclared = [...unresolved].filter(
      (name) => localServer.variables?.[name] === undefined,
    );
    const variables = (names: string[], singular: string, plural: string) =>
      names.length
        ? `${names.length > 1 ? 'variables' : 'variable'} ${names
            .map((name) => `'${name}'`)
            .join(', ')} ${names.length > 1 ? plural : singular}`
        : '';
    const problems = [
      variables(declared, 'has no default or enum', 'have no default or enum'),
      variables(undeclared, 'is not declared', 'are not declared'),
    ].filter(Boolean);
    const remedy = undeclared.length
      ? 'Declare the variable with a default'
      : 'Set a default for the variable';

    log.call(
      logger,
      `Server URL '${localServer.url}' in '${context.sourceName}': ${problems.join(', ')}.${
        assumed.length ? ` Assuming ${assumed.join(', ')}.` : ''
      }${
        pathVariables.size
          ? ` Leaving ${[...pathVariables].map((name) => `'{${name}}'`).join(', ')} in the path.`
          : ''
      } ${remedy}, or pass serverInfo for this input.`,
    );
  }

  return { protocol, host, port, basePath };
}
