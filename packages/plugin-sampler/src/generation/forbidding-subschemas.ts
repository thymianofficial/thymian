import { isRecord } from '@thymian/core';

import { mapSubschemas } from './schema-positions.js';

/**
 * The keywords where the boolean form of a forbidding subschema changes what
 * the consumers produce.
 */
const FORBIDDING_SUBSCHEMA_KEYWORDS = new Set([
  'additionalProperties',
  'items',
]);

/**
 * Restores the boolean form of a forbidding subschema where consumers misread
 * its object form.
 *
 * `false` reaches the sampler as `{ not: {} }`, which is the correct JSON
 * Schema for it (`plugin-openapi`'s `normalizeSchema` turns every boolean
 * schema into its object form). Two consumers misread a forbidding subschema
 * at two keywords, since both treat any object there as a value schema:
 *
 * - `additionalProperties`: `openapi-sampler` invents `property1`,
 *   `property2`, which the same schema forbids; the type emitter emits
 *   `[k: string]: { [k: string]: unknown }`, an index signature that every
 *   declared property then fails to satisfy — `TS2411`.
 * - `items`: `openapi-sampler` produces `[null]` where only `[]` is valid; the
 *   type emitter emits `{ [k: string]: unknown }[]` where `never[]` is correct.
 *
 * Handed the boolean, both produce a closed object or a closed array.
 *
 * Only a forbidding subschema at these keywords is rewritten, and never the
 * root, which the emitter cannot take as a boolean. A forbidding subschema
 * elsewhere means `never`, which the emitter is free to render however it
 * likes.
 *
 * `items` beside a non-empty `prefixItems` is dropped: the emitter ignores
 * `prefixItems` and would type the whole array from `items` (`never[]`);
 * `openapi-sampler` reads `prefixItems` first either way.
 *
 * The walk follows the schema positions of {@link mapSubschemas}: a property
 * or definition named `items` keeps its schema, and a literal value (`default`,
 * `example`, …) is never rewritten.
 */
export function forbiddingSubschemasToBoolean(input: unknown): unknown {
  if (!isRecord(input)) {
    return input;
  }

  const node: Record<string, unknown> = { ...input };

  if (
    Array.isArray(node['prefixItems']) &&
    node['prefixItems'].length > 0 &&
    forbidsEverything(node['items'])
  ) {
    delete node['items'];
  }

  for (const keyword of FORBIDDING_SUBSCHEMA_KEYWORDS) {
    if (forbidsEverything(node[keyword])) {
      node[keyword] = false;
    }
  }

  return mapSubschemas(node, forbiddingSubschemasToBoolean);
}

/**
 * The keywords holding a list of alternatives, where a forbidding branch can
 * be dropped without changing what the schema admits.
 */
const ALTERNATIVES_KEYWORDS = new Set(['anyOf', 'oneOf']);

/**
 * Drops what a schema forbids before it reaches `openapi-sampler`, which
 * misreads a forbidding subschema (`false` as well as `{ not: {} }`) at two
 * positions:
 *
 * - a member of `properties`: sampled as `null` (or `{}`), although the
 *   property must be absent. The member is dropped; `required` is left as it
 *   is, even when it names the dropped property.
 * - a branch of `anyOf`/`oneOf`: the sampler takes the first branch, and a
 *   forbidding one samples as `{}`. The branch is dropped, which is correct for
 *   `oneOf` too: a branch that matches nothing never counts toward "exactly
 *   one". When every branch is forbidding, the keyword is left untouched, as
 *   an empty `anyOf`/`oneOf` is not valid JSON Schema.
 *
 * Sample path only: the type emitter never sees this. A forbidding subschema
 * is a literal `false` or any object whose `not` is `{}`, whatever its
 * siblings; no `$ref` is followed. The walk reaches every schema position of
 * {@link mapSubschemas}, so a member of a name map is never taken for a
 * keyword, and instance data (`default`, `example`, …), where `false` is a
 * common value, is left alone.
 *
 * Known gaps: a forbidding subschema in `prefixItems` (samples `[null, 0]`),
 * in `contains` (samples `[null]`) and in `if`/`then` (samples `{}`) still
 * samples wrong; `allOf` with a forbidding member is not handled either.
 *
 * Delete this function, and its call in `sampleSchema`, once
 * `openapi-sampler` handles forbidding subschemas itself.
 */
export function dropForbiddenAlternatives(input: unknown): unknown {
  if (!isRecord(input)) {
    return input;
  }

  const node: Record<string, unknown> = { ...input };
  const properties = node['properties'];

  if (isRecord(properties)) {
    node['properties'] = Object.fromEntries(
      Object.entries(properties).filter(([, member]) => !isForbidding(member)),
    );
  }

  for (const keyword of ALTERNATIVES_KEYWORDS) {
    const branches = node[keyword];

    if (
      Array.isArray(branches) &&
      branches.some((branch) => !isForbidding(branch))
    ) {
      node[keyword] = branches.filter((branch) => !isForbidding(branch));
    }
  }

  return mapSubschemas(node, dropForbiddenAlternatives);
}

/**
 * Whether a schema admits no value, in any shape the spec author may have
 * written: `false`, or an object whose `not` is `{}`, whatever its siblings.
 * Broader than {@link forbidsEverything}, which must stay exact because the
 * type emitter reads its result.
 */
function isForbidding(schema: unknown): boolean {
  return (
    schema === false ||
    (isRecord(schema) &&
      isRecord(schema['not']) &&
      Object.keys(schema['not']).length === 0)
  );
}

/**
 * Whether a schema is a forbidding subschema: one that admits no value at
 * all, in the shape normalization emits (`{ not: {} }`).
 */
function forbidsEverything(schema: unknown): boolean {
  return (
    isRecord(schema) &&
    Object.keys(schema).length === 1 &&
    isRecord(schema['not']) &&
    Object.keys(schema['not']).length === 0
  );
}
