import { isRecord } from '@thymian/core';
import { compile, type JSONSchema } from 'json-schema-to-typescript';

import { forbiddingSubschemasToBoolean } from '../forbidding-subschemas.js';
import { mapSubschemas } from '../schema-positions.js';
import { type Declaration, splitDeclarations } from './declaration-set.js';
import { reflectExamples } from './example-reflection.js';

export type GeneratedType = {
  /** The declarations this type is made of: its own, plus every named
   * component it references. */
  declarations: Declaration[];
  /** The name of the root declaration, usable wherever a type is expected. */
  type: string;
};

const UNKNOWN: GeneratedType = { declarations: [], type: 'unknown' };

/**
 * Spells a 2020-12 schema the way `json-schema-to-typescript`, which reads
 * draft-07, understands it. The last pass on the type path, so no earlier pass
 * sees a draft-07 spelling.
 *
 * `$defs` is the 2020-12 spelling of the keyword `definitions` names in
 * draft-07, and the emitter only resolves the older one. So both the key
 * **and** every `$ref` pointing into it are rewritten — renaming the key alone
 * leaves the pointers aimed at a token that no longer exists, which fails the
 * whole generation with `Missing $ref pointer`.
 *
 * The key is renamed at schema nodes only, so a property named `$defs`, or a
 * `$defs` key inside a `default`, is left as written. The `$ref` rewrite alone
 * reaches into literal values too: the emitter's `$ref` parser dereferences
 * every `{ $ref }` object wherever it sits, a `default` or `example` included,
 * so a literal one behaves like a reference whether we like it or not. A
 * `const` or `enum` holding one is printed as the schema it points at
 * (`const: { $ref: '#/$defs/X' }` types as `{type: "string"}`), and the
 * rewrite is only what lets that pointer resolve, so it does not change what
 * is printed. A `default` or `example` holding one is not printed.
 *
 * A tuple is translated too, see {@link tupleToDraft07}, and so is a bounded
 * array, see {@link boundedArrayToDraft07}.
 */
function toDraft07(schema: unknown): unknown {
  return nodesToDraft07(refsToDefinitions(schema));
}

/** Points every `$ref` string at `definitions`, at any depth. */
function refsToDefinitions(input: unknown): unknown {
  if (Array.isArray(input)) {
    return input.map(refsToDefinitions);
  }

  if (!isRecord(input)) {
    return input;
  }

  return Object.fromEntries(
    Object.entries(input).map(([key, value]) => [
      key,
      key === '$ref' && typeof value === 'string'
        ? value.replace(/\/\$defs\//g, '/definitions/')
        : refsToDefinitions(value),
    ]),
  );
}

/**
 * The array keywords of a tuple, which leave the outer node when its lengths
 * are spelled out as arms (see {@link tupleToDraft07}). `prefixItems` is not
 * among them: it stays on the outer node.
 */
const TUPLE_ARRAY_KEYWORDS = [
  'type',
  'items',
  'additionalItems',
  'minItems',
  'maxItems',
] as const;

/**
 * The siblings that are bound into an `allOf` beside a tuple's arms, each as
 * one more member. `allOf` itself is flattened in before them.
 */
const ALL_OF_BOUND_SIBLINGS = ['anyOf', 'oneOf', '$ref'] as const;

/** A copy of `node` without the given keywords. */
function without(
  node: Record<string, unknown>,
  keywords: readonly string[],
): Record<string, unknown> {
  const copy = { ...node };

  for (const keyword of keywords) {
    delete copy[keyword];
  }

  return copy;
}

/**
 * Spells a 2020-12 tuple in the draft-07 form the emitter reads, in place:
 * `prefixItems` becomes the array form of `items`, and the 2020-12 `items`
 * (the schema for every element past the prefix) becomes `additionalItems`.
 * An absent `items` is spelled `additionalItems: true`, because
 * `json-schema-to-typescript@15` emits a closed tuple when `additionalItems`
 * is missing, and `false` when `maxItems` allows no element past the prefix.
 * A node whose `type` is present and does not include `"array"` is left as
 * written; an absent `type` counts as an array. An empty `prefixItems` is left
 * as written too, and `items` with it.
 *
 * When `minItems` allows a shorter tuple than the prefix, the emitter prints
 * the lengths as a union of its own, without parentheses, so an array of such
 * tuples, or one intersected with a sibling, comes out wrong. The lengths are
 * therefore spelled out as `anyOf` arms, which the emitter parenthesizes: one
 * closed tuple per allowed length shorter than the prefix, and the full prefix
 * with its rest, unless `maxItems` stops short of it. Siblings are handled by
 * {@link replaceWithArms}.
 *
 * `prefixItems` is never deleted, although the emitter ignores it: a `$ref`
 * may point into it (`#/$defs/P/prefixItems/0`), and deleting it fails the
 * generation with `Missing $ref pointer`.
 *
 * Known gap: example reflection pushes every element example of a tuple into
 * the rest schema rather than into its position. The union stays open, so the
 * type is imprecise but not wrong.
 *
 * Known gap: a tuple of inline object elements prints each element once per
 * arm, so the output grows with the square of its length. Elements behind a
 * `$ref` print once.
 */
function tupleToDraft07(node: Record<string, unknown>): void {
  const prefixItems = node['prefixItems'];

  if (!Array.isArray(prefixItems) || prefixItems.length === 0) {
    return;
  }

  const types = typesOf(node);

  if (types !== undefined && !types.includes('array')) {
    return;
  }

  const length = prefixItems.length;
  const rest = 'items' in node ? node['items'] : true;
  const minLength = minItemsOf(node);
  const maxLength =
    typeof node['maxItems'] === 'number' ? node['maxItems'] : Infinity;
  const restAllowed = maxLength > length ? rest : false;

  if (minLength >= length || maxLength < minLength) {
    node['additionalItems'] = restAllowed;
    node['items'] = prefixItems;

    return;
  }

  const arms: unknown[] = [];

  for (
    let armLength = minLength;
    armLength <= Math.min(length, maxLength);
    armLength++
  ) {
    arms.push(
      armLength < length
        ? closedTuple(prefixItems.slice(0, armLength))
        : {
            type: 'array',
            items: prefixItems,
            minItems: armLength,
            additionalItems: restAllowed,
          },
    );
  }

  replaceWithArms(node, types, arms);
}

/**
 * Replaces the array part of `node` with `anyOf` arms, in place. The arms take
 * the array part of `type` with them; any other `type` member becomes one more
 * arm. A sibling `allOf`, `anyOf`, `oneOf` or `$ref` is bound into an `allOf`
 * with the arms.
 */
function replaceWithArms(
  node: Record<string, unknown>,
  types: readonly unknown[] | undefined,
  arms: unknown[],
): void {
  const otherTypes = types?.filter((member) => member !== 'array') ?? [];

  if (otherTypes.length > 0) {
    const other = without(node, [
      ...TUPLE_ARRAY_KEYWORDS,
      'prefixItems',
      'allOf',
      ...ALL_OF_BOUND_SIBLINGS,
    ]);

    other['type'] = otherTypes.length === 1 ? otherTypes[0] : otherTypes;
    arms.push(other);
  }

  const allOf: unknown[] = [{ anyOf: arms }];
  const existingAllOf = node['allOf'];

  if (Array.isArray(existingAllOf)) {
    allOf.push(...existingAllOf);
  }

  for (const keyword of ALL_OF_BOUND_SIBLINGS) {
    if (keyword in node) {
      allOf.push({ [keyword]: node[keyword] });
    }
  }

  for (const keyword of [
    ...TUPLE_ARRAY_KEYWORDS,
    'allOf',
    ...ALL_OF_BOUND_SIBLINGS,
  ]) {
    delete node[keyword];
  }

  node['allOf'] = allOf;
}

/** `node`'s `minItems`, or `0` when it has none. */
function minItemsOf(node: Record<string, unknown>): number {
  return typeof node['minItems'] === 'number' ? node['minItems'] : 0;
}

/** An array of exactly the given elements, in the draft-07 tuple form. */
function closedTuple(items: unknown[]): Record<string, unknown> {
  return {
    type: 'array',
    items,
    minItems: items.length,
    maxItems: items.length,
  };
}

/** The members of `node`'s `type`, or `undefined` when it has none. */
function typesOf(node: Record<string, unknown>): unknown[] | undefined {
  const type = node['type'];

  return type === undefined ? undefined : Array.isArray(type) ? type : [type];
}

/**
 * The largest gap between `minItems` and `maxItems` the emitter spells out as
 * one tuple per length. Past it, the emitter drops `maxItems` and prints a
 * plain array, and so does {@link boundedArrayToDraft07}.
 */
const MAX_SPELLED_OUT_LENGTHS = 20;

/**
 * Spells an array with `maxItems > minItems` out as `anyOf` arms, in place:
 * one closed tuple per allowed length, `[]` to `[T, T]` for `maxItems: 2`.
 *
 * `json-schema-to-typescript@15.0.4` prints such an array as a `TUPLE` node
 * whose lengths are a bare union, so an array of it, or an intersection with
 * it, binds `[]` or `&` to one length only. The emitter parenthesizes an
 * `anyOf`, and a closed tuple has a single length it never expands. This can
 * go once the emitter parenthesizes the lengths itself.
 *
 * Siblings are handled by {@link replaceWithArms}, as for a tuple. Left as
 * written, as the emitter would print them anyway: a node without `maxItems`,
 * one with `maxItems` not above `minItems`, one with a gap past
 * {@link MAX_SPELLED_OUT_LENGTHS}, one whose `items` is already a tuple, and
 * one whose `type` does not include `"array"`. An absent `items` makes the
 * elements `unknown`, like the emitter's untyped array.
 *
 * Known gap: `items` leaves the node, so a `$ref` into it
 * (`#/$defs/P/items`) fails the generation with `Missing $ref pointer`, as it
 * already does for a tuple spelled out as arms.
 *
 * Known gap: an inline object element prints once per element of every arm,
 * so the output grows with the square of `maxItems`, as for a tuple.
 */
function boundedArrayToDraft07(node: Record<string, unknown>): void {
  const types = typesOf(node);
  const minLength = minItemsOf(node);
  const maxLength = node['maxItems'];

  if (
    typeof maxLength !== 'number' ||
    maxLength <= minLength ||
    maxLength - minLength > MAX_SPELLED_OUT_LENGTHS ||
    Array.isArray(node['items']) ||
    (types === undefined
      ? node['items'] === undefined
      : !types.includes('array'))
  ) {
    return;
  }

  const element = 'items' in node ? node['items'] : {};
  const arms: unknown[] = [];

  for (let armLength = minLength; armLength <= maxLength; armLength++) {
    arms.push(closedTuple(Array.from({ length: armLength }, () => element)));
  }

  replaceWithArms(node, types, arms);
}

/**
 * The positional half of {@link toDraft07}: walks the 2020-12 shape first and
 * translates each node after its subschemas.
 */
function nodesToDraft07(input: unknown): unknown {
  if (!isRecord(input)) {
    return input;
  }

  const walked = mapSubschemas(input, nodesToDraft07);
  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(walked)) {
    out[key === '$defs' ? 'definitions' : key] = value;
  }

  tupleToDraft07(out);
  boundedArrayToDraft07(out);

  // A `$ref` beside `definitions` (checked at every node, met in practice at
  // the root) is what a description produces when a body is exactly one named
  // schema, and the emitter cannot compile that
  // shape: wrapping the reference in an `allOf` says the same thing in a shape
  // it can.
  if ('$ref' in out && 'definitions' in out) {
    const ref = out['$ref'];

    delete out['$ref'];
    out['allOf'] = [{ $ref: ref }];
  }

  return out;
}

/**
 * The keywords a schema names ITSELF with, in the library's own precedence
 * order. All three outrank the name `compile()` is handed, so all three have to
 * be gone before the schema is compiled.
 *
 * The library resolves a declaration name as
 * `options.customName?.(…) || schema.title || schema.$id || keyNameFromDefinition`
 * (`json-schema-to-typescript@15/dist/src/parser.js`), and its normalizer only
 * synthesises the `$id` we rely on `if (!schema.$id && !schema.title …)`. So a
 * schema-level `title` — which any hand-written OpenAPI document is likely to
 * carry — makes the library declare `export interface Astronaut` while the
 * surface still references the name we asked for, and the committed file no
 * longer compiles. `id` is not covered by removing `$id`: the normalizer runs a
 * `Transform id to $id` rule AFTER this pass, so the draft-04 spelling walks
 * back in through the very keyword `$id` was removed to protect.
 *
 * None of the three carries type information. `description` is the keyword the
 * library turns into a JSDoc comment and is deliberately KEPT.
 *
 * Enumerating keywords is not a proof, which is why {@link assertDeclares}
 * turns a keyword this list forgets into a loud failure rather than a surface
 * that silently does not compile.
 */
const NAME_KEYWORDS = ['title', '$id', 'id'] as const;

/**
 * The emitter's own extensions, which let a schema write TypeScript directly.
 *
 * `tsType` is printed VERBATIM in place of whatever the node would have
 * compiled to, and `tsEnumNames` mints a `const enum` declaration of its own.
 * An API description is input — it can be fetched over the network, and it is
 * not reviewed the way source is — so leaving these through means a description
 * decides the contents of a file the project commits and compiles against.
 * `tsType: 'any'` alone silently switches off type checking for that property
 * everywhere a hook touches it, and a `tsEnumNames` declaration is named after
 * the property rather than by {@link NameRegistry}, so it can shadow anything.
 *
 * The sampler uses `tsType` itself, for example reflection. That is why this
 * strip runs BEFORE `reflectExamples`: what a description asked for is gone,
 * and what the generator adds afterwards is its own.
 */
const TYPE_DIRECTIVES = ['tsType', 'tsEnumNames'] as const;

/**
 * Strips the given keywords at every schema position — the root, a nested
 * property, an array's element, a composition branch and a named component
 * alike, because the emitter reads them the same way at each of them. The
 * walk is positional ({@link mapSubschemas}), so a property NAMED `id` stays.
 */
function stripKeywords(schema: unknown, keywords: readonly string[]): unknown {
  if (!isRecord(schema)) {
    return schema;
  }

  const node: Record<string, unknown> = { ...schema };

  for (const keyword of keywords) {
    delete node[keyword];
  }

  return mapSubschemas(node, (subschema) => stripKeywords(subschema, keywords));
}

/**
 * Fails if the library did not declare under the name it was handed.
 *
 * The surface references `typeName`, so a declaration under any other name is a
 * dangling reference in a committed file — a `tsc` error for the user, in
 * generated code they are told not to edit. Catching it here costs one regex
 * and names the schema that caused it.
 */
function assertDeclares(declaration: string, typeName: string): void {
  const declared = new RegExp(
    `^export (?:interface|type) ${typeName}\\b`,
    'm',
  ).test(declaration);

  if (!declared) {
    throw new Error(
      `The type generator asked for a declaration named ${typeName} and did ` +
        `not get one. A schema keyword is overriding the name; see ` +
        `NAME_KEYWORDS in schema-type.ts.`,
    );
  }
}

/** Whether a media type is one whose body has a JSON shape worth typing. */
export function isJsonMediaType(mediaType: string): boolean {
  const essence = mediaType.split(';', 1)[0]?.trim().toLowerCase() ?? '';

  return essence === 'application/json' || /\+json$/.test(essence);
}

/**
 * The TypeScript type for one schema, with its `examples` reflected into
 * property types.
 *
 * A non-JSON media type is `unknown`: the sampler can generate a body for it,
 * but a schema is not what describes it, so pretending to type it would be
 * worse than admitting we do not.
 */
export async function generateSchemaType(
  schema: unknown,
  mediaType: string,
  typeName: string,
): Promise<GeneratedType> {
  if (!isJsonMediaType(mediaType)) {
    return UNKNOWN;
  }

  if (schema === undefined) {
    return UNKNOWN;
  }

  // The strip comes first so that the only `tsType` the emitter sees is the one
  // example reflection adds next.
  const stripped = stripKeywords(structuredClone(schema), [
    ...NAME_KEYWORDS,
    ...TYPE_DIRECTIVES,
  ]);
  const declaration = await compile(
    toDraft07(
      forbiddingSubschemasToBoolean(reflectExamples(stripped)),
    ) as JSONSchema,
    typeName,
    {
      bannerComment: '',
      additionalProperties: true,
      style: { semi: false },
      $refOptions: { mutateInputSchema: true },
    },
  );

  assertDeclares(declaration, typeName);

  return { declarations: splitDeclarations(declaration), type: typeName };
}
