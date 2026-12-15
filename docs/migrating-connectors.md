# Migrate a connector from da-nx

How to move a vendor connector from da-nx (`nx/blocks/loc/connectors/<id>`) to this repo. Smartling was moved first. Use `connectors/smartling` as the worked example. The [SDK README](../packages/sdk/README.md) lists where the SDK differs from issue #1.

## Steps

1. Read the legacy connector and note:
   - each vendor endpoint it calls, and the host behind any proxy
   - how it signs in
   - what it keeps between calls
   - any browser API it uses (DOM, `FormData`, `Blob`, timers, storage)
2. Find the vendor's API spec. Confirm each endpoint, field, and enum value from the spec, not from the legacy code.
3. Follow [Add a connector](connector-guide.md#add-a-connector) to create `connectors/<id>`.
4. Map the legacy code to the contract with the table below.
5. Write fixtures by hand from the spec, or capture them from the vendor sandbox. Add unit tests for logic the fixtures don't reach, such as batching, cancel, and error paths.
6. Write `connectors/<id>/README.md`: auth, options, how each method works, and a `state` example.
7. Record each vendor-specific choice in the connector README, like the Smartling mapping in [connectors/smartling](../connectors/smartling/README.md). Open an issue for each new host or gateway question.
8. Run `npm run lint` and `npm test` from the repo root.

## Map legacy patterns to the contract

| Legacy pattern | In this repo |
|---|---|
| `fetch` to the vendor, or to a proxy | `host.message({ type: 'egress' })` to the vendor host. List the vendor's own API host in `egressHosts`, not a proxy, shared hosting, or a CDN. |
| `auth.js`, IMS headers, the da-translate proxy adding a key | Pick an `auth.profile` and declare the credentials. The gateway adds them. For a custom sign-in call, use the token-exchange mapping (`tokenRequest` and `tokenResponse`). |
| `FormData` and `Blob` uploads | `multipart()` from the SDK. Part values are text only. |
| Polling with `setTimeout` | Not allowed. Check once per `status` call and keep what's pending in `state`. Smartling's locale cancel is an example. |
| Saved state in the project JSON or `localStorage` | Return `state` from each method. Keep it under 64 KB, with ids only. |
| Org and site from the page URL | `input.site`. |
| Project or workflow pickers | Submit options marked `x-choices`, filled by the `choices` method. Use `x-depends-on` when one list depends on another field. |
| One upload loop for every page | The host batches by `maxBatchItems` and `maxBatchBytes`. Each `submit` call is one batch and starts its own vendor job. |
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

These gaps affect more than one connector. Update this list when one is closed.

- No support for dependent languages, which the translation-connector-kit tests.
- No error detail for a single item or language. Errors apply to the whole call.
- No user OAuth (authorization code) profile.
- No HTML parser, base64 helper, or unzip helper.
- `capabilities.formats` and `capabilities.kinds` overlap.
- `browserTimeoutMs` is defined but not used.
- The fake host doesn't match request headers, so tests can't check auth or content-type headers.

## Not migrated

- In-flight jobs started by the da-nx connectors. Their state and vendor file names differ.
