import type { ThymianSchema } from '@thymian/core';

import type { ContentSource } from '../../http-request-sample.js';
import { sampleSchema } from '../sample-schema.js';
import type { ContentTypeStrategy } from './content-type-strategy.js';

export class JsonContentTypeStrategy implements ContentTypeStrategy {
  matches(contentType: string): boolean {
    return /^application\/[^+]*[+]?(json);?.*/.test(contentType);
  }

  async generate(schema: ThymianSchema): Promise<ContentSource> {
    return {
      $content: sampleSchema(schema),
    };
  }
}
