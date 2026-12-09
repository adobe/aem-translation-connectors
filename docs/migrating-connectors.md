# Migrate a connector from da-nx

How to move a vendor connector from da-nx (`nx/blocks/loc/connectors/<id>`) to this repo. Smartling was moved first. Use `connectors/smartling` as the worked example, and read the [decision records](decisions/README.md) before you start.

## Steps

1. Read the legacy connector and note:
   - each vendor endpoint it calls, and the host behind any proxy
   - how it signs in
   - what it keeps between calls
   - any browser API it uses (DOM, `FormData`, `Blob`, timers, storage)
2. Find the vendor's API spec. Confirm each endpoint, field, and enum value from the spec, not from the legacy code.
3. Follow [Add a connector](connector-guide.md#add-a-connector) to create `connectors/<id>`.
4. Map the legacy code to the contract with the table below.
5. Write fixtures by hand from the spec ([0007](decisions/0007-hand-written-fixtures.md)). Add unit tests for logic the fixtures don't reach, such as batching, cancel, and error paths.
6. Write `connectors/<id>/README.md`: auth, options, how each method works, and a `state` example.
7. Add a decision record for each vendor-specific choice, like [0008](decisions/0008-smartling-mapping.md). Add new host or gateway questions to [open questions](decisions/open-questions.md).
8. Run `npm run lint` and `npm test` from the repo root.

## Map legacy patterns to the contract

| Legacy pattern | In this repo |
|---|---|
| `fetch` to the vendor, or to a proxy | `host.message({ type: 'egress' })` to the vendor host. List it in `egressHosts` ([0003](decisions/0003-direct-vendor-egress.md)). |
| `auth.js`, IMS headers, the da-translate proxy adding a key | Pick an `auth.profile` and declare the credentials. The gateway adds them. For a custom sign-in call, use the token-exchange mapping ([0001](decisions/0001-token-exchange-mapping.md)). |
| `FormData` and `Blob` uploads | `multipart()` from the SDK ([0002](decisions/0002-multipart-helper.md)). |
| Polling with `setTimeout` | Not allowed. Check once per `status` call and keep what's pending in `state`. Smartling's locale cancel is an example. |
| Saved state in the project JSON or `localStorage` | Return `state` from each method. Keep it under 64 KB, with ids only. |
| Org and site from the page URL | `input.site` ([0004](decisions/0004-site-input.md)). |
| Project or workflow pickers | Site options, overridden by submit options ([0005](decisions/0005-option-overrides.md)). No live drop-downs yet. |
| One upload loop for every page | The host batches by `maxBatchItems` and `maxBatchBytes`. Each `submit` call adds one batch ([0006](decisions/0006-submit-across-calls.md)). |
| Thrown errors and alerts | Return `connectorError(code, message)`. Pass host errors, such as `timeout`, through unchanged. |
| `DOMParser` and `document` | Not allowed. Use string or pure-JS parsing. The SDK has no HTML parser. |
| `Buffer`, `atob`, `btoa` | Not available. The SDK has no base64 helper. |

## Per-connector notes

These notes come from a quick scan of the da-nx code. Confirm each one when you start the connector.

| Connector | Legacy size | Notes |
|---|---|---|
| Trados | about 680 lines | Calls through the `da-etc` CORS proxy with a bearer token. Point egress at the RWS Language Cloud API. Uses `FormData` uploads. |
| GlobalLink | about 1,200 lines | Signs in through IMS and the proxy. Uses `setTimeout` waits and refers to zip files. If it downloads zips, plan for that first: they're binary, and the SDK has no unzip helper. |
| Lionbridge | about 650 lines | Bearer token. Uses `FormData` and touches `document` once. |
| Translated | about 780 lines | Calls `api.translated.com` through IMS and the proxy. |
| DeepL | about 590 lines | Signs in through IMS and the proxy. Uses `FormData` and touches `document` once. Check which auth profile fits DeepL's API key. |
| Google | about 460 lines | `splitHtml.js` splits HTML before translation. Check that it runs without the DOM. |
| Lilt | on da-nx branch `feat/lilt-translation-connector` | The da-translate proxy adds the key from the site's env. Map it to a gateway auth profile. |
| GLaaS | about 4,600 lines | The largest. It has a UI plugin, image and video assets, `DOMParser` for do-not-translate rules, and `localStorage`. It needs SDK work first: an HTML parser or helper, asset kinds, and a way to show UI. Move it last. |

## Known gaps

These gaps affect more than one connector. Add a decision record when one is closed.

- No live lookups for option choices, such as vendor projects or workflows.
- No support for dependent languages, which the translation-connector-kit tests.
- No error detail for a single item or language. Errors apply to the whole call.
- No user OAuth (authorization code) profile.
- No HTML parser, base64 helper, or unzip helper.
- `capabilities.formats` and `capabilities.kinds` overlap.
- `browserTimeoutMs` is defined but not used.
- The fake host doesn't match request headers, so tests can't check auth or content-type headers.

## Not migrated

- In-flight jobs started by the da-nx connectors. Their state and vendor file names differ.
