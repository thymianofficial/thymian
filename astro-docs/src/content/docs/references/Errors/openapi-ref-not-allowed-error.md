---
title: 'OpenAPIRefNotAllowedError'
---

## The Cause

An OpenAPI document contains a `$ref` that Thymian refused to load. The document you pass with
`--spec` is always loaded, but the files and URLs it references are content from the document's
author, so Thymian limits what they may reach:

- **Files outside the project.** A file `$ref` may only resolve into the working directory, the
  directory of the `--spec` file that references it, or a directory listed in
  `externalRefs.allowedDirectories`. Symlinks are followed before this check, so a link inside the
  project that points outside it is refused too.
- **Anything but a regular file.** Directories, named pipes and devices such as `/dev/zero` are
  refused.
- **URLs from an origin that is not allowed.** A URL `$ref` is fetched only from an origin listed in
  `externalRefs.allowedOrigins`, or from the origin of a `--spec` URL. Every redirect must stay on
  an allowed origin.
- **Local files from a fetched document.** A document loaded from a URL may not reference local
  files.
- **Limits.** A referenced file or response may not exceed `externalRefs.maxSize` bytes, a URL
  must respond within `externalRefs.timeout` milliseconds, and may redirect at most
  `externalRefs.maxRedirects` times.

These limits keep a document from reading files such as credentials into the Thymian format, the
reports, or the requests `thymian test` sends, and from making requests to internal hosts.

## The Solution

If the referenced file or URL is not one you expect, do not widen the limits: inspect the
document instead.

If the file is inside your project but Thymian still refuses it, check which directory counts as
the working directory. It defaults to the directory you run Thymian from; set it with the `--cwd`
flag. Relative `--spec` paths resolve against it too:

```bash
thymian test --cwd path/to/project --spec openapi:specs/openapi.yaml
```

If the file is trusted and lies outside the project, either move it into the project, or allow it
in the options of `@thymian/plugin-openapi` in your `thymian.config.yaml`:

```yaml
plugins:
  '@thymian/plugin-openapi':
    options:
      externalRefs:
        allowedDirectories:
          - ../shared-schemas
        allowedOrigins:
          - https://schemas.example.com
        maxSize: 33554432 # bytes, default 32 MiB
        timeout: 10000 # milliseconds, default 10000
        maxRedirects: 5 # default 5
```

Relative entries in `allowedDirectories` resolve against the working directory. An entry in
`allowedOrigins` is reduced to its origin (`scheme://host[:port]`); paths are ignored.
