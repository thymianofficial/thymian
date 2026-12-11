import type { ThymianSchema } from '@thymian/core';
import { sample } from 'openapi-sampler';

import {
  dropForbiddenAlternatives,
  forbiddingSubschemasToBoolean,
} from './forbidding-subschemas.js';

type SamplerSchema = Parameters<typeof sample>[0];
type SamplerOptions = NonNullable<Parameters<typeof sample>[1]>;

/**
 * Samples a schema with `openapi-sampler`, the only place the plugin calls it.
 *
 * The schema is prepared first: forbidding subschemas are rewritten to their
 * boolean form, then forbidden properties and alternatives are dropped, in
 * that order. The prepared schema is passed as both the schema and the spec.
 */
export function sampleSchema(
  schema: ThymianSchema,
  options: SamplerOptions = {},
): unknown {
  const samplerSchema = dropForbiddenAlternatives(
    forbiddingSubschemasToBoolean(schema),
  ) as SamplerSchema;

  return sample(samplerSchema, options, samplerSchema);
}
