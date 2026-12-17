# Testing

Every connector has two test files. Both run against the built bundle, `dist/connector.js`, because that's what ships. The connector's `test` script runs `npm run build` first.

How the fake host and the conformance suite work is in the [SDK README](../../../../packages/sdk/README.md#test-a-connector). This page says what each connector must cover.

## Fixtures

- Capture every fixture from the vendor sandbox, then trim it to the fields the connector reads. Don't write fixtures from the vendor's spec.
- Remove credentials, tokens, account names, user names and customer content. Use `example-org`, `example-site`, `sub-123` and short made-up page text.
- One file per scenario in `test/fixtures/`: `languages.json`, `submit.json`, `status.json`, `fetch.json`, `cancel.json`, `reconcile.json`, `choices-<name>.json`, and `error-<case>.json`.
- The suite fails on unused interactions, and the fake host doesn't match headers. When a method calls in parallel, every call needs an interaction, even in error fixtures.
- Hand-write a fixture only for a response the sandbox can't produce, such as a rate limit. Base it on the vendor's documented error shape, and list it in the PR.

## `test/conformance.test.js`

Copy the shape from `connectors/smartling/test/conformance.test.js`. Include:

- A scenario for every method the connector exports, and a `choices` scenario for every `x-choices` field. An `inline` connector needs only `languages` and `submit`; the suite checks the translations `submit` returns and skips the rest.
- `errors` scenarios for at least `auth-failed`, `rate-limited`, `not-found` and `vendor-error`, spread across different methods, plus any vendor-specific `invalid-content` or `unsupported-language` case.

## `test/connector.test.js`

Unit tests for behavior the conformance suite doesn't reach. Use `createFakeHost` with inline interactions, and small `ok(data)` and `fail(status, message)` helpers that build vendor-shaped responses. Read the manifest from `dist/connector.json` and import the connector from `../dist/connector.js`. Group tests with one `describe` per method.

Required cases:

- **Errors**: every branch of `call`: 401 and 403, 429 with a seconds `Retry-After`, an HTTP-date `Retry-After` and a missing one, 404, 400 or 422, a 5xx, a non-JSON error body, and a host error passed through unchanged.
- **Options**: submit options override site options; a missing required option is `invalid-content`; any deprecated option still works.
- **Naming**: file names are scoped by org, site and `submissionKey`; two pages that map to one vendor file are rejected before any write; long titles keep the `submissionKey` in the job name.
- **Submit**: an unsupported target is refused before any vendor write; a failed upload names the item.
- **Concurrency**: more items than `STATUS_CONCURRENCY`, so `mapLimit` runs more than one round.
- **Paging**: more rows than one page in every paged list, and a list cut short by the page cap.
- **Status**: every vendor state in the mapping table, an unknown vendor state, a missing language, and partial file failures.
- **Fetch**: only the requested ids and language; an id that isn't in the job.
- **Cancel** (if supported): whole job, one language, and a background cancel settled by a later `status`.
- **Reconcile** (if supported): found with every item, not found, partial upload cleaned up, and a list too long to read returning an error instead of `notFound`.
- **Choices** (if supported): every field, a partial list marked `incomplete`, and an unknown field returning `not-found`.
- **State**: a round trip through `JSON.stringify` and `JSON.parse` between calls, and, once the connector has a released version, `state` written by the previous release still read correctly.

Tests must not depend on run order. Build fresh interactions and inputs in each test, and never share a mutable object between tests.

## Run

From the repo root:

```bash
npm run lint
npm test
```

To run one connector: `npm test -w connectors/<id>`.

## Through the gateway

After the tests and the live checks pass, run the connector through a local gateway and the translation tester app on da.live. Run `npm run dev -w packages/sdk -- <id>` from the repo root, and follow [Local development with the gateway](../../../../packages/sdk/README.md#local-development-with-the-gateway).
