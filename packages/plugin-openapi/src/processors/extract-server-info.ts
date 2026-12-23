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

// Normalised like any URL path, but an unresolved placeholder stays readable as `{name}`.
function normalisedPath(path: string, placeholders: string[]): string {
  return placeholders.reduce(
    (normalised, name) =>
      normalised.replaceAll(`%7B${encodeURIComponent(name)}%7D`, `{${name}}`),
    new URL(path, 'http://base').pathname,
  );
}

function quoted(names: string[], format = (name: string) => name): string {
  return names.map((name) => `'${format(name)}'`).join(', ');
}

function variablesThat(names: string[], singular: string, plural: string) {
  return `${names.length > 1 ? 'variables' : 'variable'} ${quoted(names)} ${
    names.length > 1 ? plural : singular
  }`;
}

/** What a server URL left open, and what was assumed in its place. */
class Assumptions {
  /** The URL as a whole: relative, or without a scheme. */
  readonly shape: ('it is relative' | 'it has no scheme')[] = [];
  readonly unresolved: string[] = [];
  readonly placeholders: string[] = [];
  readonly assumed: string[] = [];

  constructor(private readonly server: OpenApiV31.ServerObject) {}

  /** Substitutes the server's variables in one part of its URL. */
  resolve(template: string): { value: string; unresolved: string[] } {
    const unresolved: string[] = [];

    const value = template.replaceAll(VARIABLE, (match, name: string) => {
      const variable = this.server.variables?.[name];
      const resolved = variable?.default ?? variable?.enum?.[0];

      if (resolved === undefined) {
        unresolved.push(name);
        if (!this.unresolved.includes(name)) {
          this.unresolved.push(name);
        }
        return match;
      }

      return resolved;
    });

    return { value, unresolved };
  }

  /** Resolves one part of the URL, or takes the fallback for it and notes that. */
  part<T>(
    template: string,
    label: string,
    fallback: T,
    parse: (value: string) => T,
  ): T {
    const { value, unresolved } = this.resolve(template);

    if (!unresolved.length) {
      return parse(value);
    }

    this.assumed.push(`${label} ${fallback}`);
    return fallback;
  }

  path(template: string): string {
    const { value, unresolved } = this.resolve(template);
    this.placeholders.push(...new Set(unresolved));

    return normalisedPath(value, this.placeholders);
  }

  describe(sourceName: string | undefined): string | undefined {
    if (!this.shape.length && !this.unresolved.length) {
      return undefined;
    }

    const declared = this.unresolved.filter(
      (name) => this.server.variables?.[name] !== undefined,
    );
    const undeclared = this.unresolved.filter(
      (name) => this.server.variables?.[name] === undefined,
    );

    const problems = [
      ...this.shape,
      ...(declared.length
        ? [
            variablesThat(
              declared,
              'has no default or enum',
              'have no default or enum',
            ),
          ]
        : []),
      ...(undeclared.length
        ? [variablesThat(undeclared, 'is not declared', 'are not declared')]
        : []),
    ];
    const remedies = [
      ...(this.shape.length ? ['make the URL absolute'] : []),
      ...(declared.length ? ['set a default for the variable'] : []),
      ...(undeclared.length ? ['declare the variable with a default'] : []),
    ].join(' and ');

    return [
      `Server URL '${this.server.url}' in '${sourceName}': ${problems.join(', ')}.`,
      ...(this.assumed.length ? [`Assuming ${this.assumed.join(', ')}.`] : []),
      ...(this.placeholders.length
        ? [
            `Leaving ${quoted(this.placeholders, (name) => `{${name}}`)} in the path.`,
          ]
        : []),
      `${remedies.charAt(0).toUpperCase()}${remedies.slice(1)}, or pass serverInfo for this input.`,
    ].join(' ');
  }
}

export function extractServerInfo(
  serverObjects: OpenApiV31.ServerObject[] = [],
  defaultInfo: ServerInfo = defaultServerInfo,
  logger: Logger = new NoopLogger(),
  context: ServerInfoContext = {},
): ServerInfo {
  const report = (message: string) =>
    context.fallbackFromUser ? logger.debug(message) : logger.warn(message);

  const localServer =
    serverObjects.find((serverObject) =>
      serverObject.url.includes('localhost'),
    ) ?? serverObjects[0];

  if (!localServer) {
    const { protocol, host, port } = defaultInfo;
    report(
      `'${context.sourceName}' declares no absolute server URL. Assuming ${protocol}://${host}:${port}. Add one to servers, or pass serverInfo for this input.`,
    );

    return { ...defaultInfo };
  }

  const [, scheme, authority, path = ''] =
    URL_PARTS.exec(localServer.url) ?? [];
  const assumptions = new Assumptions(localServer);
  let serverInfo: ServerInfo;

  if (authority === undefined) {
    const { protocol, host, port } = defaultInfo;
    assumptions.shape.push('it is relative');
    assumptions.assumed.push(`origin ${protocol}://${host}:${port}`);

    serverInfo = { protocol, host, port, basePath: assumptions.path(path) };
  } else {
    const [, hostTemplate = '', portTemplate = ''] =
      AUTHORITY_PARTS.exec(authority) ?? [];

    let protocol = defaultInfo.protocol;
    if (scheme === undefined) {
      assumptions.shape.push('it has no scheme');
      assumptions.assumed.push(`protocol ${protocol}`);
    } else {
      protocol = assumptions.part(
        scheme,
        'protocol',
        defaultInfo.protocol,
        (value) => value.toLowerCase() as ServerInfo['protocol'],
      );
    }

    const host = assumptions.part(
      hostTemplate,
      'host',
      defaultInfo.host,
      (value) => normalisedHost(protocol, value),
    );
    const port = assumptions.part(
      portTemplate,
      'port',
      defaultPort(protocol),
      (value) => {
        const declared = parseInt(value);
        return Number.isNaN(declared) ? defaultPort(protocol) : declared;
      },
    );

    serverInfo = { protocol, host, port, basePath: assumptions.path(path) };
  }

  const message = assumptions.describe(context.sourceName);
  if (message) {
    report(message);
  }

  return serverInfo;
}
