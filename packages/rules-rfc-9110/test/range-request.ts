import type { RecordedPair } from '@thymian/rules-testing';

/** A GET from a user agent carrying `range`, answered with a 206. */
export function rangeRequest(range: string | string[]): RecordedPair {
  return {
    request: {
      origin: 'https://example.com',
      path: '/audio.wav',
      method: 'get',
      headers: { range },
    },
    response: {
      statusCode: 206,
      headers: { 'content-range': 'bytes 0-99/100' },
      trailers: {},
      duration: 1,
    },
  };
}
