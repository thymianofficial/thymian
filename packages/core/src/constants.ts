import {
  CookieSerializationStyleBuilder,
  HeaderSerializationStyleBuilder,
  PathSerializationStyleBuilder,
  QuerySerializationStyleBuilder,
} from './format/index.js';

export const DEFAULT_HEADER_SERIALIZATION_STYLE =
  new HeaderSerializationStyleBuilder().build();

export const DEFAULT_QUERY_SERIALIZATION_STYLE =
  new QuerySerializationStyleBuilder().build();

export const DEFAULT_PATH_SERIALIZATION_STYLE =
  new PathSerializationStyleBuilder().build();

export const DEFAULT_COOKIE_SERIALIZATION_STYLE =
  new CookieSerializationStyleBuilder().build();

/**
 * How long an error recorded by a failing command counts as recent: long
 * enough to still be on the user's mind, short enough not to be about some
 * other project they have since moved on from.
 */
export const RECENT_ERROR_WINDOW_MS = 15 * 60 * 1000;

/**
 * The base URL of the Thymian docs, without a trailing slash. Every link into
 * the docs is built from it.
 */
export const THYMIAN_DOCS_BASE_URL = 'https://thymian.dev';
