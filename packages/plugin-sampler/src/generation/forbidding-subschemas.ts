import { isRecord } from '@thymian/core';

/**
 * The keywords where the boolean form of a forbidding subschema changes what
 * the consumers produce.
 */
const FORBIDDING_SUBSCHEMA_KEYWORDS = new Set([
  'additionalProperties',
  'items',
]);

/**
 * The keywords holding a name-to-schema map, where a member's name is not a
 * keyword. Keep in step with `NESTED_SCHEMA.map` in `types/schema-type.ts`.
 */
const NAME_MAP_KEYWORDS = new Set([
  '$defs',
  'definitions',
  'dependentSchemas',
  'patternProperties',
  'properties',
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
 * The walk matches on names, except that a member of a name map (`$defs`,
 * `properties`, …) is never taken for a keyword: a property or definition
 * named `items` keeps its schema, and only its value is walked.
 */
export function forbiddingSubschemasToBoolean(input: unknown): unknown {
  if (Array.isArray(input)) {
    return input.map(forbiddingSubschemasToBoolean);
  }

  if (!isRecord(input)) {
    return input;
  }

  const out: Record<string, unknown> = {};
  const hasPrefixItems =
    Array.isArray(input['prefixItems']) && input['prefixItems'].length > 0;

  for (const [key, value] of Object.entries(input)) {
    if (key === 'items' && hasPrefixItems && forbidsEverything(value)) {
      continue;
    }

    if (NAME_MAP_KEYWORDS.has(key) && isRecord(value)) {
      out[key] = Object.fromEntries(
        Object.entries(value).map(([name, member]) => [
          name,
          forbiddingSubschemasToBoolean(member),
        ]),
      );
    } else {
      out[key] =
        FORBIDDING_SUBSCHEMA_KEYWORDS.has(key) && forbidsEverything(value)
          ? false
          : forbiddingSubschemasToBoolean(value);
    }
  }

  return out;
}

/**
 * The keywords holding a list of alternatives, where a forbidding branch can
 * be dropped without changing what the schema admits.
 */
const ALTERNATIVES_KEYWORDS = new Set(['anyOf', 'oneOf']);

/**
 * The keywords holding instance data rather than a schema. A key named
 * `properties` or `anyOf` in there is data, and a `false` there is a value.
 */
const DATA_KEYWORDS = new Set([
  'const',
  'default',
  'enum',
  'example',
  'examples',
]);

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
 * siblings; no `$ref` is followed. The walk reaches every depth and, like
 * {@link forbiddingSubschemasToBoolean}, never takes a member of a name map
 * for a keyword. It leaves instance data (`default`, `example`, …) alone,
 * since `false` is a common value there.
 *
 * Known gaps: a forbidding subschema in `prefixItems` (samples `[null, 0]`),
 * in `contains` (samples `[null]`) and in `if`/`then` (samples `{}`) still
 * samples wrong; `allOf` with a forbidding member is not handled either.
 *
 * Delete this function, and its calls in the content-type strategies, once
 * `openapi-sampler` handles forbidding subschemas itself.
 */
export function dropForbiddenAlternatives(input: unknown): unknown {
  if (Array.isArray(input)) {
    return input.map(dropForbiddenAlternatives);
  }

  if (!isRecord(input)) {
    return input;
  }

  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(input)) {
    if (DATA_KEYWORDS.has(key)) {
      out[key] = value;
    } else if (NAME_MAP_KEYWORDS.has(key) && isRecord(value)) {
      out[key] = Object.fromEntries(
        Object.entries(value)
          .filter(([, member]) => key !== 'properties' || !isForbidding(member))
          .map(([name, member]) => [name, dropForbiddenAlternatives(member)]),
      );
    } else if (
      ALTERNATIVES_KEYWORDS.has(key) &&
      Array.isArray(value) &&
      value.some((branch) => !isForbidding(branch))
    ) {
      out[key] = value
        .filter((branch) => !isForbidding(branch))
        .map(dropForbiddenAlternatives);
    } else {
      out[key] = dropForbiddenAlternatives(value);
    }
  }

  return out;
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
