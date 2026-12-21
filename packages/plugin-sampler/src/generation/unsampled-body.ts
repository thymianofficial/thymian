import { isThymianError, ThymianBaseError } from '@thymian/core';

/**
 * Why the sampler left a request body out: no content-type strategy can
 * generate `mediaType`, and asking a `sampler.unknown-type` handler did not
 * help either.
 *
 * Says what lifts the limit, because a `defineSample` hook can: the sampler
 * builds the rest of the request and only gives up if the shaped draft is still
 * bodiless.
 */
export function unsampledBodyReason(mediaType: string): string {
  return withMultipartHint(
    mediaType,
    `Thymian cannot sample a request body of type ${mediaType} yet; supply one with a defineSample hook on this selector.`,
  );
}

/**
 * Why the sampler left a request body out: the body is declared without a
 * schema and without an example, so there is nothing to sample it from,
 * whatever its media type.
 */
export function schemalessBodyReason(mediaType: string): string {
  return withMultipartHint(
    mediaType,
    `The request body of type ${mediaType} declares no schema, so Thymian has nothing to sample it from; supply one with a defineSample hook on this selector.`,
  );
}

/**
 * Why the sampler left a request body out: the body is declared without a
 * schema, and the example the description gives cannot be sent as written — a
 * value other than a string, for a media type that is not JSON.
 */
export function unsendableExampleReason(mediaType: string): string {
  return withMultipartHint(
    mediaType,
    `The request body of type ${mediaType} declares no schema, and its example is not a string, so Thymian cannot send it as written; supply one with a defineSample hook on this selector.`,
  );
}

/**
 * A multipart body is the one a hook most easily gets wrong, since its
 * `Content-Type` stays the declared media type and needs a `boundary`.
 */
function withMultipartHint(mediaType: string, reason: string): string {
  return /^multipart\//i.test(mediaType)
    ? `${reason} A multipart body supplied by a hook needs its own boundary parameter in the Content-Type header.`
    : reason;
}

/**
 * The request cannot be built as described, because its body cannot be
 * sampled.
 *
 * Keeps the name and reference page `UnsupportedContentTypeError` always had.
 * Core recognises the name (`isUnbuildableRequestError`) and skips the
 * Transaction; `severity: 'warn'` is what keeps the error from closing the run
 * on its way there (ADR-0024).
 */
export function unsupportedContentTypeError(message: string): ThymianBaseError {
  return new ThymianBaseError(message, {
    name: 'UnsupportedContentTypeError',
    ref: 'https://thymian.dev/references/errors/unsupported-content-type-error/',
    severity: 'warn',
  });
}

/** Whether `error` is the sampler's {@link unsupportedContentTypeError}. */
export function isUnsupportedContentTypeError(
  error: unknown,
): error is ThymianBaseError {
  return isThymianError(error) && error.name === 'UnsupportedContentTypeError';
}
