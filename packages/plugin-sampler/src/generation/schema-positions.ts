import { isRecord } from '@thymian/core';

/**
 * Where a schema nests another schema, by the shape of the position. Every
 * preparation pass walks through {@link mapSubschemas}, which reads this
 * table, so adding a keyword here is the one edit that teaches all of them.
 * Two walks do not: `reflectExamples` decides for itself which edges carry
 * examples, and `toDraft07` rewrites `$ref` blindly, literals included, for
 * the reason its comment gives.
 *
 * A walk has to be keyword-aware rather than a blind key filter: `id` is a
 * name keyword in a SCHEMA position and an ordinary property NAME inside
 * `properties`, so filtering every key called `id` deletes the `id` property
 * from every body that has one. That is not hypothetical — it is what the first
 * version of the type path's keyword strip did, and the type surface it
 * produced was clean TypeScript describing the wrong object.
 *
 * The table is a whitelist: every other key holds a literal (`default`,
 * `const`, `enum`, `example(s)`) or something unknown (`dependencies`, `xml`,
 * `x-*`), and is never walked.
 */
const NESTED_SCHEMA = {
  /** Positions holding exactly one schema. */
  single: [
    'additionalItems',
    'additionalProperties',
    'contains',
    'else',
    'if',
    'items',
    'not',
    'propertyNames',
    'then',
    'unevaluatedItems',
    'unevaluatedProperties',
  ],
  /** Positions holding an array of schemas. */
  list: ['allOf', 'anyOf', 'oneOf', 'prefixItems'],
  /** Positions holding a name-to-schema map, where the KEY is not a keyword. */
  map: [
    '$defs',
    'definitions',
    'dependentSchemas',
    'patternProperties',
    'properties',
  ],
} as const;

/**
 * A copy of `node` with `fn` applied to each of its immediate subschemas, at
 * every position the position table names. It does not recurse: a pass does
 * its own rewrite of a node, where it sees the siblings, and recurses by
 * handing itself in as `fn`.
 *
 * A node that is not an object (`true`, `false`, an array) is returned as is.
 */
export function mapSubschemas<T>(node: T, fn: (schema: unknown) => unknown): T {
  if (!isRecord(node)) {
    return node;
  }

  const out: Record<string, unknown> = { ...node };

  for (const keyword of NESTED_SCHEMA.single) {
    if (keyword in out) {
      out[keyword] = fn(out[keyword]);
    }
  }

  for (const keyword of NESTED_SCHEMA.list) {
    const branches = out[keyword];

    if (Array.isArray(branches)) {
      out[keyword] = branches.map((branch) => fn(branch));
    }
  }

  for (const keyword of NESTED_SCHEMA.map) {
    const members = out[keyword];

    if (isRecord(members)) {
      out[keyword] = Object.fromEntries(
        Object.entries(members).map(([name, member]) => [name, fn(member)]),
      );
    }
  }

  return out as T;
}
