# 0002: Build multipart bodies with an SDK helper

Status: Accepted

## Context

Smartling, and several other vendors, take file uploads as `multipart/form-data`. The legacy connectors used the browser's `FormData`. A connector can't use `FormData`, `Blob`, or `Buffer` here. Egress bodies are strings.

## Decision

The SDK exports `multipart(parts, { boundary? })`. It returns `{ body, contentType }`.

- Parts are sent in order. Repeat a name for array fields, such as `localeIdsToAuthorize[]`.
- The default boundary is fixed, so the same parts always give the same body. This keeps fixtures stable. A longer boundary is picked if a value contains it.
- Field names and filenames can't hold line breaks. Quotes are escaped.

## Consequences

- Text parts only. A connector that needs to upload binary bytes should use the `upload` host message with signed URLs. If a vendor needs binary multipart through egress, extend the helper and record the change.
- The fake host matches string bodies exactly, so fixtures that match an upload body must use the same boundary. Most fixtures leave the upload body out and check it in unit tests.
