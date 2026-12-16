import { fileURLToPath } from 'node:url';

import { format, resolveConfig } from 'prettier';
import type { TSchema } from 'typebox';
import { describe, expect, it } from 'vitest';

import { OpenApiInfoPayload } from '../src/cli/payloads/openapi-info.js';
import { OpenApiLoadPayload } from '../src/cli/payloads/openapi-load.js';

/**
 * The JSON Schemas shipped in `schemas/` are derived from the TypeBox
 * payload schemas (ADR-0035). This test keeps them equal: after changing a
 * payload, regenerate them with `npx vitest run test/payload-schemas.test.ts -u`.
 */
const payloads: Record<string, TSchema> = {
  'openapi-info': OpenApiInfoPayload,
  'openapi-load': OpenApiLoadPayload,
};

describe('the shipped payload JSON Schemas', () => {
  it.each(Object.entries(payloads))('%s', async (name, schema) => {
    const file = new URL(`../schemas/${name}.schema.json`, import.meta.url);

    await expect(
      await format(JSON.stringify(schema), {
        ...(await resolveConfig(file)),
        parser: 'json',
      }),
    ).toMatchFileSnapshot(fileURLToPath(file));
  });
});
