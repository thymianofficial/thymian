---
title: 'UnsupportedContentTypeError'
---

## The Cause

Thymian cannot generate sample data for this media type yet. No content type
strategy handles it, and no plugin answered the `sampler.unknown-type` action.

Thymian supports common content types out of the box:

- `application/json`
- `text/plain`
- `application/xml`
- `image/jpeg|png|jpg`

`multipart/*`, `application/x-www-form-urlencoded` and
`application/octet-stream` request bodies are not generated yet.

A request body declared **without a schema** raises this error too, whatever its
media type, `application/json` included: Thymian has nothing to sample it from.
The message then says the body declares no schema. If the description gives an
`example` or `examples` for that body, Thymian sends the first one as written
instead, and raises this error only when it cannot: a value other than a string,
for a media type that is not JSON. An OpenAPI 3.0 `application/octet-stream` body described as
`{type: string, format: binary}` is one of these, because upgrading the
description to OpenAPI 3.1 removes that schema.

For a **request body**, this is not a defect of your API and it does not end the
run. The sampler builds the rest of the request without the body. If nothing
supplies one, the Transaction is `skipped` in `thymian test` and in
`thymian sampler check`, and every other Transaction still runs. A Seed aimed at
such a Transaction skips the Transaction whose hook sent it, and the reason names
the Seed. A Seed sent from a `beforeAll` hook has no Transaction to skip, so it
aborts the run as
[`BeforeAllHookError`](/references/errors/before-all-hook-error/). This applies
to optional bodies as well: a request sent without its body would no longer be
the Operation its Selector names. `thymian sampler show` prints the request
without a body and a line giving the reason. With `--json`, the reason is in
`unsampledBody`.

## The Solution

Supply the body from a [`defineSample`](/references/plugins/sampler/hooks-api/)
hook on that Selector. The request then goes out as usual. The draft's
`Content-Type` header is the declared media type:

```ts
import { defineSample } from '@thymian/hooks';

export const upload = defineSample('POST /uploads (multipart/form-data) -> 201', (draft) => {
  draft.headers['content-type'] = 'multipart/form-data; boundary=thymian';
  draft.body = ['--thymian', 'Content-Disposition: form-data; name="name"', '', 'Artemis', '--thymian--', ''].join('\r\n');
});
```

A multipart body needs its own `boundary` parameter added to that header, and
the body has to use the same boundary.

You can also add a plugin that listens to the `sampler.unknown-type` action and
returns a sample value for the media type.

If you believe this content type should be supported by default, please open an
issue or contribute a content type strategy implementation.
