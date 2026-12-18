import { describe, expect, it } from 'vitest';

import { formatThymianFormatLocation, ThymianFormat } from '../src/index.js';

describe('formatThymianFormatLocation', () => {
  const format = new ThymianFormat();
  const [requestId] = format.addHttpTransaction(
    {
      type: 'http-request',
      host: 'api.example.com',
      port: 443,
      protocol: 'https',
      path: '/v2/clock',
      method: 'post',
      headers: {},
      queryParameters: {},
      cookies: {},
      pathParameters: {},
      mediaType: 'application/json',
    },
    {
      type: 'http-response',
      headers: {},
      mediaType: 'application/json',
      statusCode: 200,
    },
    'src',
  );
  const location = {
    type: 'thymianFormat',
    elementType: 'node',
    elementId: requestId,
    pointer: '',
  } as const;

  it('renders a node location by its node without a label', () => {
    expect(formatThymianFormatLocation(location, format)).toBe(
      'POST /v2/clock (application/json)',
    );
  });

  it('renders a labelled location by its label, with or without the format', () => {
    const labelled = { ...location, label: 'POST /v2/clock (text/plain)' };

    expect(formatThymianFormatLocation(labelled, format)).toBe(
      'POST /v2/clock (text/plain)',
    );
    expect(formatThymianFormatLocation(labelled)).toBe(
      'POST /v2/clock (text/plain)',
    );
  });
});
