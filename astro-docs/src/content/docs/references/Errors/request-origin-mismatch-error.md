---
title: 'RequestOriginMismatchError'
---

## The Cause

A request was not sent, because its path resolves to a different origin than the one the request is for.

Every request Thymian sends has an origin (scheme, host and port) and a path. The origin is the server your API description names, or the one you set with `targetUrl` / `--target-url`. The path is resolved against that origin as a URL reference, and some paths name a host of their own when resolved that way:

- a path that starts with two slashes, such as `//other.example/users`
- a path that starts with a slash and a backslash, such as `/\other.example/users`
- either of the above with a TAB or a line break in between
- a path that is an absolute URL, such as `http://other.example/users`

Such a request would go to the other host, together with any credentials an `authorize` hook added for the server under test. Thymian refuses to send it. The error message names the path and both origins.

This error occurs when:

- A path in the API description starts with one of the sequences above
- A path parameter at the start of the path has an empty value, so that `/{tenant}/users` becomes `//users`
- A hook sets the path of a request to a URL on another origin

## The Solution

1. **Check the path in the API description**: a path starts with a single `/` followed by a path segment.

2. **Check the values of path parameters**: give a path parameter at the start of the path a non-empty example, or set one from a hook.

3. **Set the origin, not the path, to reach another server**: in a hook, a request to another origin needs that origin in the request's `origin`, and a path that is relative to it.

If the API description comes from a source you do not control, review it before running it again: a path that reaches another host can be a mistake, and it can be deliberate.
