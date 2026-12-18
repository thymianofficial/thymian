import { describe, expect, it } from 'vitest';

import { forbiddingSubschemasToBoolean } from '../src/generation/forbidding-subschemas.js';

/**
 * Pins every key of the position table in `schema-positions.ts`, through a
 * pass that walks it: a subschema at a position is rewritten, and a literal
 * of the same shape beside it is not. Removing a key from the table fails its
 * case here.
 *
 * The key lists are written out rather than imported, so that a key dropped
 * from the table is not dropped from the test with it.
 */
describe('the schema position table', () => {
  const forbidding = { items: { not: {} } };
  const restored = { items: false };

  it.each([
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
  ])('walks %s as a position holding one schema', (key) => {
    const literal = { [key]: forbidding };

    expect(
      forbiddingSubschemasToBoolean({ [key]: forbidding, const: literal }),
    ).toEqual({ [key]: restored, const: literal });
  });

  it.each(['allOf', 'anyOf', 'oneOf', 'prefixItems'])(
    'walks %s as a position holding a list of schemas',
    (key) => {
      const literal = { [key]: [forbidding] };

      expect(
        forbiddingSubschemasToBoolean({ [key]: [forbidding], const: literal }),
      ).toEqual({ [key]: [restored], const: literal });
    },
  );

  it.each([
    '$defs',
    'definitions',
    'dependentSchemas',
    'patternProperties',
    'properties',
  ])('walks %s as a position holding a map of schemas', (key) => {
    const literal = { [key]: { m: forbidding } };

    expect(
      forbiddingSubschemasToBoolean({
        [key]: { m: forbidding },
        const: literal,
      }),
    ).toEqual({ [key]: { m: restored }, const: literal });
  });
});
