import type { HttpTestCaseResult } from '../http-test/index.js';

/**
 * A body in a media type Thymian cannot validate yet. A pass here would claim
 * a conformance nobody checked; a skip says the limit is Thymian's, not the
 * API's. Request and response side share it so their wording cannot drift.
 */
export function skipUnvalidatableBody(
  mediaType: string,
  side: 'request' | 'response',
): HttpTestCaseResult {
  return {
    type: 'skip',
    message: `Skipped: Thymian cannot validate ${mediaType} ${side} bodies yet.`,
    timestamp: Date.now(),
  };
}
