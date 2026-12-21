import type { ThymianSchema } from '@thymian/core';

import type { ContentSource } from '../../http-request-sample.js';
import { sampleSchema } from '../sample-schema.js';
import type { ContentTypeStrategy } from './content-type-strategy.js';

/**
 * Whether `contentType` is JSON or a `+json` type: what the JSON strategy
 * generates, and what a schemaless body's example is sent as JSON for.
 */
export function isJsonContentType(contentType: string): boolean {
  return /^application\/[^+]*[+]?(json);?.*/.test(contentType);
}

export class JsonContentTypeStrategy implements ContentTypeStrategy {
  matches(contentType: string): boolean {
    return isJsonContentType(contentType);
  }

  async generate(schema: ThymianSchema): Promise<ContentSource> {
    return {
      $content: sampleSchema(schema),
    };
  }
}
