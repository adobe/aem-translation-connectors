# 0002: Build multipart bodies with an SDK helper

Status: Accepted

## Context

Smartling, and several other vendors, take file uploads as `multipart/form-data`. The legacy connectors used the browser's `FormData`. A connector can't use `FormData`, `Blob`, or `Buffer` here. Egress bodies are strings.

## Decision

The SDK exports `multipart(parts, { boundary? })`. It returns `{ body, bodyEncoding, contentType }`.

- `body` is the UTF-8 form, base64-encoded, and `bodyEncoding` is `'base64'`. Issue #1 says binary bodies, including multipart, go base64. Pass both fields to egress unchanged.

- Parts are sent in order. Repeat a name for array fields, such as `localeIdsToAuthorize[]`.
- The default boundary is fixed, so the same parts always give the same body. This keeps fixtures stable. A longer boundary is picked if a value contains it.
- Field names and filenames can't hold line breaks. Quotes are escaped.

## Consequences

- Part values are text only. A connector that needs to upload binary bytes should use the `upload` host message with signed URLs. If a vendor needs binary multipart through egress, extend the helper and record the change.
- The fake host matches string bodies exactly, so a fixture that matches an upload body must hold the same base64 string, built with the same boundary. Most fixtures leave the upload body out and check it in unit tests.
