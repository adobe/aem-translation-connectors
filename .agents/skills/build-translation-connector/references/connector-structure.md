# Connector structure

Every connector uses the same files, the same order of sections and the same helpers. A reviewer who knows one connector should find their way around any other. [connectors/smartling](../../../../connectors/smartling) follows this structure. Copy from it.

The contract itself (manifest fields, method inputs and results, statuses, error codes, limits) is in the [SDK README](../../../../packages/sdk/README.md). This page doesn't repeat it.

## Files

```text
connectors/<id>/
  connector.json            manifest
  package.json              @adobe/aem-translation-connector-<id>; depends only on the SDK
  src/connector.js          the connector module
  src/options.js            site options schema
  src/submit-options.js     submit options schema (only if there are submit options)
  test/conformance.test.js  the SDK conformance suite
  test/connector.test.js    unit tests for vendor-specific behavior
  test/fixtures/            vendor responses captured from the sandbox, one file per scenario
  .mocha-multi.json         mocha reporters, copied from connectors/smartling
  README.md                 sections listed below
  LICENSE.txt               copied from connectors/sample
```

Copy `package.json` scripts and mocha settings from `connectors/smartling/package.json`. Don't add dependencies. The build bundles the connector into one module and fails on banned globals.

## Manifest

- `egressHosts` lists only the vendor's API hosts. Never list a CDN, a shared host or a host the connector doesn't call. A per-tenant or regional host comes from a site option, and the manifest allows it with a `*.` wildcard.
- `auth.profile` describes how the gateway adds credentials. The connector never reads, stores or sends a credential.
- `egressHeaders` lists a request header only when the vendor API needs it and it is not a default (`accept`, `accept-language`, `content-type`, `if-match`, `if-none-match`, `if-modified-since`). Leave the field out otherwise.
- `capabilities.maxBatchItems`: pick a number that one `submit` call can upload, and one `status` call can check, within the 15 s limit. Measure it live in the vendor sandbox, and check it again through the local gateway (see [testing.md](testing.md#through-the-gateway)). Set `maxBatchBytes` to the vendor's real limit if it's below the SDK maximum.
- `capabilities.cancel` is `true` only if the module exports `cancel`, and the vendor's guidelines allow it.
- `capabilities.delivery` defaults to `async`. Leave it out for any vendor that returns a job or document id to check later. Set it to `inline` only when the response to the vendor's translate request contains the translated text and the vendor returns no job or document id.

## Inline connectors

An `inline` connector translates during `submit` and returns the translations as `items`: exactly one result for every source item and target language combination.

`inline` here means the translations arrive in the `submit` response rather than through a later `fetch` call.

The rules are in the [SDK README](../../../../packages/sdk/README.md#inline-delivery). Compared with the rest of this page:

- The module requires `languages` and `submit`, plus `choices` if it has `x-choices` fields. `status`, `fetch`, and `reconcile` are optional, but the host does not call them for inline delivery and the conformance suite skips their lifecycle scenarios. `cancel` is not allowed, and `capabilities.cancel` must be `false`.
- `submit` validates every source and target first, then translates. Each item is translated into each target with `mapLimit`, so the vendor calls stay bounded. Stop at the first failure and name the item and target in the error.
- There are no vendor files, so file naming, `duplicatePaths` and `jobName` don't apply. The job id in `jobs` is the `submissionKey`.
- `state` is `{}` unless a later call needs something.
- `maxBatchItems` must let one `submit` translate every item into every target within 15 s. Measure it live.
- In the README, the Mapping rows for Batches, File URI, Status, Cancel and Reconcile say what inline delivery replaces them with.

## Order of sections in `src/connector.js`

1. License header, then imports from `@adobe/aem-translation-connector-sdk` only.
2. Constants: `API`, vendor limits (name lengths, page sizes, page caps), `STATUS_CONCURRENCY = 5`, and sets of vendor states.
3. Transport helpers: `vendorMessage`, `retryAfterSeconds`, `call`, `mapLimit`, `listPages`.
4. Naming and option helpers: `resolveOptions`, `filePrefix`, `toFilePath`, `duplicatePaths`, `jobName`, plus vendor naming helpers (for example `fileUri`, `jobPath`).
5. Vendor lookups used by more than one method (for example `getProject`).
6. Methods, in this order: `languages`, `submit`, `reconcile`, `choices`, `status`, `fetch`, `cancel`. Put each method's private helpers right above it.
7. `export default { languages, submit, reconcile, choices, status, fetch, cancel };`, in the same order as the methods and listing only the methods the connector has.

Keep functions small and named for what they do. Add a comment only where the vendor's behavior isn't obvious from the code, such as why a file needs an extension.

## Standard helpers

Copy these from `connectors/smartling/src/connector.js` and change only the vendor-specific parts.

### `call(host, method, path, { json, body, bodyEncoding, contentType, raw })`

The only place that calls `host.message` with `type: 'egress'`.

- Builds the URL from `API` and `path`. Sends `json` as a JSON body with `content-type: application/json`.
- Returns a host `{ error }` unchanged. These are host errors such as `timeout` and `payload-too-large`. Don't remap them.
- Maps HTTP status to an error code, always keeping the vendor's own message:

  | HTTP status | Error code |
  |---|---|
  | 401, 403 | `auth-failed` |
  | 429 | `rate-limited`, with `retryAfter` from `retryAfterSeconds` |
  | 404 | `not-found` |
  | 400, 422 | `invalid-content` |
  | any other 4xx or 5xx | `vendor-error` |

  If the vendor uses other codes for these cases (for example 409 for a duplicate), add a row and note it in the README's Errors row. Confirm the real status and error key live. Smartling, for example, returns a missing file as 400 with the key `file.not.found`, and a file it is still processing as 423 `resource.locked`. Match these by the vendor's error key, not by status alone.
- A "not ready yet" response, such as Smartling's 423, isn't a failure. Let the caller opt in to it (Smartling's `call` has an `allowLocked` option), and have `status` report the item as `queued`.
- On success returns `{ status, data }` for JSON, or `{ status, text }` when `raw` is set (downloads).

`vendorMessage(body, fallback)` pulls the vendor's error text out of its error shape, and falls back to a message naming the status, method and path (without the query string). `retryAfterSeconds` takes whole seconds or an HTTP date, and defaults to 60.

### `mapLimit(list, limit, fn)`

Runs `fn` over `list` with at most `limit` calls at once, and keeps the order. Use it whenever a method makes one vendor call per item or per language. Never use an unbounded `Promise.all` over vendor calls.

### `listPages(host, path, pageSize, maxPages)`

Reads a paged list with the vendor's real paging parameters, confirmed live. It stops when the vendor says there are no more items. On a failed page it returns the error with the items read so far. When it hits `maxPages` it sets `incomplete`. Callers decide what a partial list means:

- `choices`: return what you have with `incomplete: true`.
- `reconcile`: if no match turned up in a partial list, return `vendor-error`, not `notFound`. Otherwise the host submits twice.

If the vendor's list has no paging at all, make one call at the vendor's largest allowed limit. If the result fills that limit, or the vendor reports more items than it returned, treat the list as cut short and set `incomplete`. Note this in the README's Choices row.

## Naming

- **Options:** `resolveOptions(options, submitOptions)` merges them, with submit options taking precedence. A missing required value is `invalid-content` with a message telling the author what to set.
- **Deprecated options:** when a migrated connector replaces an option, keep the old one so existing sites still work. Mark it `deprecated: true` in the schema and require "the new option or the old one" with `anyOf`. Resolve the old value in one helper (Smartling's `resolveAccount` looks up `accountUid` from the deprecated `projectId`). Document both in the README Options table.
- **Dependent options:** when one option's choices depend on another, list the other option in `x-depends-on` on the dependent field (Smartling's `workflowUid` has `'x-depends-on': ['projectId']`). `choices` gets the other option's current value and returns only the items that fit it.
- **Files:** every vendor file name starts with `filePrefix(site, submissionKey)`, which is `/${org}/${site}/${submissionKey}`. Two sites, or two submissions of the same page, never share a file, and retries of one submission reuse their files.
- **Paths:** `toFilePath(path)` turns a page path into the vendor's file name (for example adding `.html` when the vendor needs an extension). If the vendor flattens paths, encode them or hash them so different pages never collide.
- **Collisions:** `duplicatePaths(items)` rejects a submission in which two pages map to the same vendor file, with `invalid-content`, before any vendor write.
- **Job names:** `jobName(title, submissionKey)` ends with ` (${submissionKey})` and cuts the title, never the key, to the vendor's limit. If the vendor has a reference field, put the `submissionKey` there too.

## `state`

- Holds vendor ids and cursors only: the job id, the per-item file names or ids, the targets, and settings later calls need (such as `autoAuthorize`). No content, no credentials, no URLs with tokens.
- Stays well under 64 KB for `maxBatchItems` items and every target.
- A new release must read the `state` an older release wrote. Add new fields as optional and give them defaults when reading.
- Never mutate the `state` you were given. Return a new object.

## Method rules

- **`languages`**: read the vendor's live list. Map codes in one place. Refuse a target the vendor doesn't support with `unsupported-language`, in `submit`, before any vendor write.
- **`submit`**: validate everything first (options, targets, duplicate paths), then create the job, upload, and start. Stop at the first failed upload and name the item in the error. Wait for a vendor "ready" state only if the vendor requires it and it fits in 15 s. Otherwise record what's pending in `state` and let `status` finish it.
- **`status`**: one call per file or language at most, through `mapLimit`. Map every vendor state in one function. An unknown vendor state keeps the item `in-progress`; never turn it into `failed`, `ready` or `cancelled`. A slow job stays `in-progress`. Compute `progress` from per-file counts, where a missing language counts as 0. Report each item once per target. The status is `cancelled`, with two Ls.
- **`fetch`**: download only the requested `lang` and `ids`. Return HTML unchanged. If the vendor needs a "delivered" or "approved" call after download, make it only after a confirmed download, and check its result.
- **`reconcile`**: find the job by exact `submissionKey`, never by substring or title. Return `{ state }` only when every item reached the vendor. If the vendor holds part of the submission, cancel or delete that partial job and return `{ notFound: true }`. A retry on top of it would duplicate billable work. Check what "reached the vendor" means live. A vendor may list a file it never received: Smartling lists a failed batch upload with the status `DRAFT`.
- **`cancel`**: cancel the narrowest scope the vendor allows: one language when `lang` is set, else the job. If the vendor cancels in the background, record the pending cancel in `state` and settle it in `status`. Never poll inside a call.
- **`choices`**: page through the vendor list with `listPages`. Return `not-found` for a field the connector doesn't serve.

## Mistakes reviewers have caught before

Check these before asking for review:

- Polling or waiting inside a call. Timers aren't allowed. Let the host call `status` again.
- Guessing paging parameters, or reading only the first page of a paged list.
- Matching a job or file by substring.
- File names that aren't scoped by org, site and `submissionKey`.
- Two pages flattening to the same vendor file.
- Mapping an unknown vendor state to `failed`.
- Cancelling a whole job when one language was asked for.
- Marking a job delivered before the download was confirmed.
- Error messages that drop the vendor's message.
- Spelling `cancelled` with one L.
- Mutating `options`, `state` or shared constants.
- Ignoring the result of a readiness or authorize call.
- Writing to the vendor before validating targets and options.

## Review and versioning

- `egressHosts` lists vendor API hosts only.
- The connector never handles credentials.
- `state` holds ids and cursors only. Once the connector has a released version, a new release reads the previous release's `state`.
- Fixtures hold no credentials or customer content.

Keep major releases rare. A change needs a major release only if it:

- adds a host to `egressHosts`
- adds a required credential or option
- changes `auth.profile`
- removes a content kind

Add new fields as optional first. A regional host goes through a site option checked against a `*.` wildcard, not a new host.

## README

`connectors/<id>/README.md` has these sections, in this order. Copy the shape from `connectors/smartling/README.md`.

1. **Title and one-line summary.**
2. **Auth**: the `auth.profile`, the credentials the admin enters, and where they get them.
3. **Options**: a table of site options and a table of submit options. The columns are Option, Type and Notes. Notes say whether it's required, its default, and where `choices` come from.
4. **How it works**: a table (or bullets), one row per method, naming the vendor calls it makes.
5. **Mapping**: a table with rows for Auth, Job, Batches, File URI, Authorize, Status, Cancel, Reconcile, Choices and Errors. Every vendor-specific decision goes here. Follow it with Notes for limits, timing and anything the vendor does that surprised you.
6. **State**: an example `state` object.
7. **Files** and **Commands**: what's in the folder, and how to build and test.
