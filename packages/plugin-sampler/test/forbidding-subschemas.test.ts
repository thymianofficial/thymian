import { describe, expect, it } from 'vitest';

import {
  dropForbiddenAlternatives,
  forbiddingSubschemasToBoolean,
} from '../src/generation/forbidding-subschemas.js';
import { sampleSchema } from '../src/generation/sample-schema.js';

describe('forbiddingSubschemasToBoolean', () => {
  it.each(['additionalProperties', 'items'])(
    'should turn a forbidding %s back into false',
    (keyword) => {
      expect(forbiddingSubschemasToBoolean({ [keyword]: { not: {} } })).toEqual(
        { [keyword]: false },
      );
    },
  );

  it.each(['additionalProperties', 'items'])(
    'should reach a forbidding %s nested in properties, items and $defs',
    (keyword) => {
      const forbidding = { [keyword]: { not: {} } };
      const restored = { [keyword]: false };

      expect(
        forbiddingSubschemasToBoolean({
          properties: { a: forbidding },
          items: forbidding,
          $defs: { B: forbidding },
        }),
      ).toEqual({
        properties: { a: restored },
        items: restored,
        $defs: { B: restored },
      });
    },
  );

  it('should turn a forbidding items beside a non-empty prefixItems into false', () => {
    expect(
      forbiddingSubschemasToBoolean({
        type: 'array',
        prefixItems: [{ type: 'string' }, { type: 'integer' }],
        items: { not: {} },
      }),
    ).toEqual({
      type: 'array',
      prefixItems: [{ type: 'string' }, { type: 'integer' }],
      items: false,
    });
  });

  it('should sample a closed tuple from its prefixItems', () => {
    expect(
      sampleSchema({
        type: 'array',
        prefixItems: [{ type: 'string' }, { type: 'integer' }],
        items: { not: {} },
      } as never),
    ).toEqual(['string', 0]);
  });

  it('should turn a forbidding items beside an empty prefixItems into false', () => {
    expect(
      forbiddingSubschemasToBoolean({
        type: 'array',
        prefixItems: [],
        items: { not: {} },
      }),
    ).toEqual({ type: 'array', prefixItems: [], items: false });
  });

  it('should leave `not: {}` in every other position alone', () => {
    const schema = {
      properties: { never: { not: {} } },
      propertyNames: { not: {} },
    };

    expect(forbiddingSubschemasToBoolean(schema)).toEqual(schema);
  });

  it.each(['additionalProperties', 'items'])(
    'should leave a %s that admits something alone',
    (keyword) => {
      const schema = {
        [keyword]: { not: { type: 'string' } },
        properties: { a: { [keyword]: { type: 'string' } } },
      };

      expect(forbiddingSubschemasToBoolean(schema)).toEqual(schema);
    },
  );

  describe.each([
    '$defs',
    'definitions',
    'properties',
    'patternProperties',
    'dependentSchemas',
  ])('in %s', (nameMap) => {
    it.each(['additionalProperties', 'items'])(
      'should never treat a member named %s as a forbidding subschema keyword',
      (keyword) => {
        const schema = { [nameMap]: { [keyword]: { not: {} } } };

        expect(forbiddingSubschemasToBoolean(schema)).toEqual(schema);
      },
    );
  });

  it('should still walk the members of a name map', () => {
    expect(
      forbiddingSubschemasToBoolean({
        properties: {
          items: { type: 'array', items: { not: {} } },
          properties: { additionalProperties: { not: {} } },
        },
      }),
    ).toEqual({
      properties: {
        items: { type: 'array', items: false },
        properties: { additionalProperties: false },
      },
    });
  });

  it('should not mutate its input', () => {
    const schema = {
      additionalProperties: { not: {} },
      properties: { a: { items: { not: {} } } },
    };

    forbiddingSubschemasToBoolean(schema);

    expect(schema).toEqual({
      additionalProperties: { not: {} },
      properties: { a: { items: { not: {} } } },
    });
  });
});

describe('dropForbiddenAlternatives', () => {
  it('should drop a forbidding properties member', () => {
    expect(
      dropForbiddenAlternatives({
        type: 'object',
        properties: { a: { not: {} }, b: { type: 'string' } },
      }),
    ).toEqual({ type: 'object', properties: { b: { type: 'string' } } });
  });

  it.each(['anyOf', 'oneOf'])(
    'should drop a forbidding branch of %s',
    (keyword) => {
      expect(
        dropForbiddenAlternatives({
          [keyword]: [{ not: {} }, { type: 'string' }],
        }),
      ).toEqual({ [keyword]: [{ type: 'string' }] });
    },
  );

  it.each([
    ['literal false', false],
    ['`not: {}` with siblings', { not: {}, description: 'never' }],
  ])('should match %s as forbidding', (_, forbidding) => {
    expect(
      dropForbiddenAlternatives({
        properties: { a: forbidding, b: { type: 'string' } },
        anyOf: [forbidding, { type: 'integer' }],
      }),
    ).toEqual({
      properties: { b: { type: 'string' } },
      anyOf: [{ type: 'integer' }],
    });
  });

  it('should leave a `not` that admits something alone', () => {
    const schema = {
      properties: { a: { not: { type: 'string' } } },
      anyOf: [{ not: { type: 'string' } }, { type: 'string' }],
    };

    expect(dropForbiddenAlternatives(schema)).toEqual(schema);
  });

  it('should reach forbidding members and branches under $defs, items and branches', () => {
    const forbidding = {
      properties: { a: { not: {} } },
      anyOf: [{ not: {} }, { type: 'integer' }],
    };
    const dropped = { properties: {}, anyOf: [{ type: 'integer' }] };

    expect(
      dropForbiddenAlternatives({
        $defs: { A: forbidding },
        items: forbidding,
        properties: { p: forbidding },
        oneOf: [forbidding, { allOf: [forbidding] }],
      }),
    ).toEqual({
      $defs: { A: dropped },
      items: dropped,
      properties: { p: dropped },
      oneOf: [dropped, { allOf: [dropped] }],
    });
  });

  it.each(['anyOf', 'oneOf', 'properties'])(
    'should keep a property named %s and walk its value',
    (name) => {
      expect(
        dropForbiddenAlternatives({
          properties: {
            [name]: { anyOf: [{ not: {} }, { type: 'string' }] },
          },
        }),
      ).toEqual({
        properties: { [name]: { anyOf: [{ type: 'string' }] } },
      });
    },
  );

  it('should keep a forbidding member of a name map other than properties', () => {
    const schema = { $defs: { anyOf: { not: {} } } };

    expect(dropForbiddenAlternatives(schema)).toEqual(schema);
  });

  it.each(['anyOf', 'oneOf'])(
    'should leave an all-forbidding %s untouched',
    (keyword) => {
      const schema = { [keyword]: [{ not: {} }, false] };

      expect(dropForbiddenAlternatives(schema)).toEqual(schema);
    },
  );

  it.each(['default', 'const', 'example', 'examples', 'enum'])(
    'should leave the data in %s alone',
    (keyword) => {
      const data = { properties: { enabled: false }, anyOf: [false, 1] };
      const schema = {
        [keyword]: keyword === 'examples' || keyword === 'enum' ? [data] : data,
      };

      expect(dropForbiddenAlternatives(schema)).toEqual(schema);
    },
  );

  it('should drop a forbidden property even when it is required', () => {
    expect(
      dropForbiddenAlternatives({
        properties: { a: { not: {} } },
        required: ['a'],
      }),
    ).toEqual({ properties: {}, required: ['a'] });
  });

  it('should not mutate its input', () => {
    const schema = {
      properties: { a: { not: {} } },
      anyOf: [{ not: {} }, { type: 'string' }],
    };

    dropForbiddenAlternatives(schema);

    expect(schema).toEqual({
      properties: { a: { not: {} } },
      anyOf: [{ not: {} }, { type: 'string' }],
    });
  });
});

describe('literal values and unknown keywords', () => {
  /** Schema-shaped data, which either pass would rewrite at a schema node. */
  const literal = {
    items: { not: {} },
    additionalProperties: { not: {} },
    properties: { a: { not: {} } },
    anyOf: [{ not: {} }, { type: 'string' }],
  };

  it.each([
    ['default', literal],
    ['const', literal],
    ['enum', [literal]],
    ['example', literal],
    ['examples', [literal]],
  ])(
    'should leave the literal in %s untouched in both passes',
    (keyword, value) => {
      const schema = { type: 'object', [keyword]: value };

      expect(forbiddingSubschemasToBoolean(schema)).toEqual(schema);
      expect(dropForbiddenAlternatives(schema)).toEqual(schema);
    },
  );

  it.each(['dependencies', 'xml', 'x-custom'])(
    'should not walk the contents of the unknown keyword %s',
    (keyword) => {
      const schema = { type: 'object', [keyword]: { a: literal } };

      expect(forbiddingSubschemasToBoolean(schema)).toEqual(schema);
      expect(dropForbiddenAlternatives(schema)).toEqual(schema);
    },
  );

  it('should sample a default exactly as written', () => {
    expect(
      sampleSchema({
        type: 'object',
        default: { items: { not: {} } },
      } as never),
    ).toEqual({ items: { not: {} } });
  });

  it('should sample a default holding a $ref exactly as written', () => {
    expect(
      sampleSchema({
        $defs: { Foo: { type: 'string' } },
        type: 'object',
        default: { $ref: '#/$defs/Foo' },
      } as never),
    ).toEqual({ $ref: '#/$defs/Foo' });
  });
});
