import type { ThymianSchema } from '@thymian/core';

import type { ContentSource } from '../../http-request-sample.js';
import { sampleSchema } from '../sample-schema.js';
import type { ContentTypeStrategy } from './content-type-strategy.js';

export class XmlContentTypeStrategy implements ContentTypeStrategy {
  matches(contentType: string): boolean {
    return /^application\/[^+]*[+]?(xml);?.*/.test(contentType);
  }

  async generate(schema: ThymianSchema): Promise<ContentSource> {
    return {
      $encoding: 'utf-8',
      $ext: 'xml',
      $buffer: Buffer.from(sampleSchema(schema, { format: 'xml' }) as string),
    };
  }
}
