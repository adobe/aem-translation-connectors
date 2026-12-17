# AEM Translation Connector SDK

The contract that every AEM translation connector implements, a build that bundles a connector, and tools to test it.

[`connectors/sample`](../../connectors/sample) is a complete connector that uses all of this. Start from a copy of it.

## Write a connector

### Layout

```text
connectors/{id}/
  connector.json        manifest
  package.json          depends only on @adobe/aem-translation-connector-sdk
  src/connector.js      the connector module
  src/options.js        site options schema (optional)
  src/submit-options.js per-submission options schema (optional)
  test/                 conformance and unit tests
  test/fixtures/        recorded vendor interactions
```

### Manifest

`connector.json` declares what the connector needs from the host:

```json
{
  "id": "sample",
  "name": "Sample",
  "egressHosts": ["api.sample.example.com"],
  "auth": {
    "profile": "api-key-header",
    "header": "x-api-key",
    "credentials": [{ "name": "apiKey", "required": true }]
  },
  "capabilities": { "cancel": true, "maxBatchItems": 100, "maxBatchBytes": 5000000, "formats": ["html"] }
}
```

- `egressHosts`: the only vendor hosts the connector can call. `*.example.com` allows any subdomain.
- `egressHeaders`: optional. More request header names that the connector can send in an `egress` message, such as `["x-vendor-project", "idempotency-key"]`. Names are case-insensitive.
  - The gateway always allows `accept`, `accept-language`, `content-type`, `if-match`, `if-none-match` and `if-modified-since`. Do not list them.
  - The gateway rejects a message with any other header with `400 header-not-allowed`. It does not drop the header. It sends nothing to the vendor.
  - These names are never allowed: `authorization`, `proxy-authorization`, `cookie`, `host`, `content-length`, the hop-by-hop headers, `forwarded`, `from`, `user-agent`, `x-real-ip`, `true-client-ip`, and names that start with `x-forwarded-` or `cf-`.
  - The auth profile sets its own header, such as `auth.header`. Do not list it.
  - A header value with CR, LF or NUL fails with `400 invalid-request`.
  - The field covers only `egress` messages. It does not apply to `upload` or to the token-exchange sign-in request.
- `auth`: how the gateway adds the credentials to each egress request. The connector never sees them. `profile` sets the other fields:

  | `profile` | Fields |
  |---|---|
  | `api-key-header` | `header`, one credential |
  | `bearer-static` | one credential |
  | `basic` | two credentials: user, then password |
  | `token-exchange`, `oauth-client-credentials`, `oauth-password` | `tokenUrl` (https), credentials |
  | `platform-credential`, `user-session` | no credentials |

  A `token-exchange` vendor with its own sign-in request can describe it with three more fields. The gateway signs in, caches the token, refreshes it, and adds it as a bearer token:

  ```json
  "auth": {
    "profile": "token-exchange",
    "tokenUrl": "https://api.vendor.example.com/auth/authenticate",
    "credentials": [{ "name": "userIdentifier", "required": true }, { "name": "userSecret", "required": true }],
    "tokenRequest": { "body": { "userIdentifier": "{{userIdentifier}}", "userSecret": "{{userSecret}}" } },
    "tokenResponse": {
      "accessToken": "/response/data/accessToken",
      "expiresIn": "/response/data/expiresIn",
      "refreshToken": "/response/data/refreshToken"
    },
    "refresh": { "url": "https://api.vendor.example.com/auth/refresh", "body": { "refreshToken": "{{refreshToken}}" } }
  }
  ```

  - `tokenRequest.body`: the JSON body POSTed to `tokenUrl`. Required for `token-exchange`. `{{name}}` stands for a declared credential, and that credential must be `required: true`.
  - `tokenResponse`: JSON Pointers to the token, its lifetime in seconds, and the refresh token. Required with `tokenRequest`. Only `accessToken` is required.
  - `refresh`: optional. The JSON body POSTed to `url` to get a new token. Its only placeholder is `{{refreshToken}}`. It needs `tokenRequest` and `tokenResponse.refreshToken`.
  - The hosts of `tokenUrl` and `refresh.url` must be in `egressHosts`.

  `buildTokenRequest`, `buildRefreshRequest`, and `readTokenResponse` apply these fields. The gateway can use them as they are.

  How the gateway handles the token:

  - It caches the token per org, config site, connector, and sealed credential.
  - Without `expiresIn`, it doesn't keep the token after the current call.
  - Parallel calls share one sign-in.
  - When the vendor returns 401 for a cached token, the gateway drops the token, signs in again, and retries once.
  - When `tokenUrl` rejects the credentials with a 4xx, the call fails with `vendor-sign-in-required`. Other sign-in failures give `auth-failed`.

  The token always goes in an `Authorization: Bearer` header. A vendor that needs the token somewhere else, or that signs each request, needs a new profile.

- Do not set `version`, `sdkContractVersion`, `integrity`, `options`, or `submitOptions`. The build sets them. `sdkContractVersion` is the contract version that the SDK implements. It changes only when the contract breaks, not with each SDK major.
- `capabilities.delivery`: `async` (the default) or `inline`. Leave it out for `async`. An `async` vendor returns a job or document id, and the host polls the job with `status` and downloads with `fetch`. An `inline` vendor returns the translated text in the response to the translate request, so `submit` returns the translations. See [Inline delivery](#inline-delivery). An `inline` connector must set `cancel` to `false`.

### Options

The default export of `src/options.js` is the JSON Schema for the site's settings. Each call gets them as `options`. Leave the file out when the connector has no options.

The default export of `src/submit-options.js` is the JSON Schema for choices made per submission, such as a campaign. `submit` gets them as `submitOptions`.

```js
export default {
  type: 'object',
  properties: { project: { type: 'string' } },
  required: ['project'],
};
```

The build writes both schemas into `dist/connector.json` as plain JSON Schema. The schema files are not part of the connector bundle.

#### Choices from the vendor

Mark a field `'x-choices': true` when its values come from the vendor, such as a project or workflow list. The config UI calls the connector's `choices` method to fill a drop-down. `'x-depends-on': ['other']` names options that must be set first. The UI reloads the list when they change. A submit option can depend on a site option or on another submit option.

```js
workflowUid: { type: 'string', 'x-choices': true, 'x-depends-on': ['projectId'] },
```

A connector with an `x-choices` field must define `choices`. A connector without one must not.

### Module

`src/connector.js` has a default export with the contract methods. Each method gets its input and the `host`:

```js
import { connectorError } from '@adobe/aem-translation-connector-sdk';

const API = 'https://api.sample.example.com/v1';

async function submit({ options, title, items, targets, submissionKey }, host) {
  const res = await host.message({
    type: 'egress',
    method: 'POST',
    url: `${API}/projects/${options.project}/jobs`,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: submissionKey, title, targets, documents: items }),
  });
  if (res.error) {
    return res;
  }
  if (res.status === 401) {
    return connectorError('auth-failed', 'the vendor rejected the API key');
  }
  const { id } = JSON.parse(res.body);
  return { state: { jobId: id }, jobs: [{ id, targets }] };
}

export default { languages, submit, status, fetch, cancel, reconcile };
```

Rules:

- Required methods depend on `capabilities.delivery`:
  - `async` connectors (the default) require `languages`, `submit`, `status`, and `fetch`. `cancel`, `reconcile`, and `choices` are optional.
  - `inline` connectors require `languages` and `submit`. `status`, `fetch`, and `reconcile` are optional, but the host does not call them for inline delivery. `cancel` is not allowed, and `capabilities.cancel` must be `false`.
  - In either mode, `choices` is required when an option field has `x-choices: true`; otherwise omit it.
  - Define `cancel` only when `capabilities.cancel` is `true`.
- The host splits a submission into batches by `maxBatchItems` and `maxBatchBytes`, and calls `submit` once per batch. Each call stands alone: it gets no `state` and starts its own vendor job. Pick a `maxBatchItems` that one call can upload within 15 s.
- All I/O goes through `host.message`: `egress` for vendor calls, `upload` for asset bytes, and `log`. Do not use `fetch`, timers, storage, or the DOM.
- Return errors with `connectorError(code, message)`. Do not throw them. When `host.message` returns `{ error }`, return it as it is.
- `state` holds vendor ids and cursors only. It is JSON, at most 64 KB, and never holds content or secrets. The host stores it and passes it to the next call.
- Pass `submissionKey` to the vendor, so that `reconcile` can find the job after a crash.
- Every input has `site: { org, site }`, the Experience Workspace site that makes the call. Use it to keep vendor names unique when several sites share one vendor account or project. It is not a secret, but don't use it in place of `options`.
- Each call must finish in 15 s. Vendor work is async: submit, then poll with `status`. An `inline` connector translates within the `submit` call instead.

`reconcile` runs when the host can't tell whether a `submit` reached the vendor, for example after a timeout. It gets the same `site`, `options`, `submitOptions`, `submissionKey`, and `targets`, plus `items` as `{ id, path }` without content. Return `{ state }` only when every item reached the vendor. Then the host goes on as if `submit` had returned. Otherwise clean up the partial job and return `{ notFound: true }`, so the host submits again.

`choices({ site, options, submitOptions, scope, field }, host)` returns `{ items: [{ value, label }], incomplete? }`. `scope` is `site` for an `options` field and `submit` for a `submitOptions` field. The options may be incomplete, because the author is still filling them in. Set `incomplete: true` when the list was cut short, so the UI still accepts a typed value. Return `not-found` for a field you don't serve.

Some vendors take `multipart/form-data` uploads. `multipart(parts)` builds the body with a fixed boundary, so recorded fixtures stay stable. Contract v1 sends multipart bodies as base64, so the helper returns the body base64-encoded with `bodyEncoding: 'base64'`:

```js
import { multipart } from '@adobe/aem-translation-connector-sdk';

const { body, bodyEncoding, contentType } = multipart([
  { name: 'file', filename: 'page.html', contentType: 'text/html', value: item.html },
  { name: 'fileType', value: 'html' },
]);
await host.message({ type: 'egress', method: 'POST', url, headers: { 'content-type': contentType }, body, bodyEncoding });
```

Repeat a name for array fields. Part values are text, sent as UTF-8. Field names and filenames can't hold line breaks. The fake host matches string bodies exactly, so most fixtures leave the upload body out and unit tests check it. To upload binary bytes, use the `upload` host message with signed URLs.

The `Connector` JSDoc type in [`src/contract.js`](src/contract.js) has every input and result shape.

### Inline delivery

Every connector uses `async` delivery unless its manifest sets `capabilities.delivery` to `inline`. The rest of this README describes `async` delivery.

Use `inline` delivery when the response to the vendor's translate request contains the translated text, and the vendor returns no job or document id that a later request could use to check status or download the result. Machine translation APIs, such as Google Cloud Translation `translateText`, work this way. If the vendor returns such an id, use `async`.

`async` delivery doesn't work for such a vendor. `status` has no vendor job to check, and `fetch` has nothing to download. `fetch` can't translate either, because its input is only `state`, `lang` and `ids`, not the source HTML.

An `inline` connector sets `capabilities.delivery` to `inline`, translates every item into every target during `submit`, and returns the translations from `submit`:

```js
async function submit({ items, targets, submissionKey }, host) {
  // ...translate each item into each target...
  return {
    state: {},
    jobs: [{ id: submissionKey, targets }],
    items: [{ id: 'p1', lang: 'de', html: '<p>Hallo</p>' }],
  };
}

export default { languages, submit };
```

- `items` has one entry per submitted item and target, in the shape that `fetch` returns. Their JSON uses the same 10 MiB cap as encoded egress bodies (10,485,760 bytes; `LIMITS.egressBodyBytes`), independently of the 7 MiB input batch ceiling.
- The host saves the items and marks them ready. It doesn't call `status`, `fetch`, or `reconcile`. On a timeout it calls `submit` again, because no vendor job was left behind.
- `state` still holds no content. Return `{}` when there is nothing to keep.
- `status`, `fetch`, and `reconcile` are optional, but the host does not call them for inline delivery and the conformance suite skips their lifecycle scenarios. `cancel` is not allowed, and `capabilities.cancel` must be `false` for `inline`.
- One call must still finish in 15 s, including every vendor request. Keep `maxBatchItems` small enough for that.
- An `async` connector must not return `items` from `submit`.

### Build

```bash
npx aem-connector-build
```

The build bundles `src/connector.js` into one self-contained ES module, `dist/connector.js`. It then writes `dist/connector.json`. That file has the `version` from `package.json`, the `sdkContractVersion` of the SDK, the bundle's `sha384` integrity, and the schemas from `src/options.js` and `src/submit-options.js`. The build fails if the manifest is not valid, or if the bundle uses a banned global.

## Local development with the gateway

To run a connector through the real translation gateway before it is on npm, serve its build to a local [da-msm](https://github.com/da-sites/da-msm) gateway:

1. In this repo, run `npm run dev -w packages/sdk` from the root, or `npm run dev` in `packages/sdk`. It builds every connector under `connectors/`, serves each build at `http://127.0.0.1:7431/<id>/`, and prints a `connectors.dev.json`. It rebuilds a connector when its `src/` or `connector.json` changes. A failed build logs the error and keeps serving the last good build.
2. In da-msm, paste the output into `connectors.dev.json`, and run `npm run dev`. The gateway runs at `http://localhost:8787` and loads `${url}connector.json` on every call.
3. Open the [translation tester](https://da.live/app/adobe-rnd/aem-apps/tools/apps/translation-tester/translation-tester?ref=translation-tester-app) on da.live, choose Gateway **Dev** (`http://localhost:8787/gateway`), store the connector's credentials, and press **Run**. The app loads `${url}connector.js`. Chrome blocks the da.live app from reaching localhost; see [Chrome blocks localhost](https://github.com/adobe-rnd/aem-apps/tree/translation-tester-app/tools/apps/translation-tester#chrome-blocks-localhost) for the workarounds.

```bash
npm run dev -w packages/sdk                  # every connector
npm run dev -w packages/sdk -- smartling     # only these ids
npm run dev -w packages/sdk -- --port 7500   # another port
```

The printed file looks like this:

```json
{
  "smartling": {
    "version": "1.0.0",
    "url": "http://127.0.0.1:7431/smartling/"
  }
}
```

The server binds `127.0.0.1`. It serves each connector's built `connector.js` and `connector.json` from memory, with `Access-Control-Allow-Origin: *` and `Cache-Control: no-store`. Any other path returns 404. A rebuild applies on the next gateway call. Restart the da-msm gateway after you change `connectors.dev.json`.

## Test a connector

`@adobe/aem-translation-connector-sdk/testing` has a fake host. It stands in for the real host in tests.

### Replay

The fake host answers each `host.message` call from recorded interactions. Tests need no network and no credentials.

Capture the interactions from the vendor sandbox, then trim them to the fields the connector reads. Remove credentials, tokens, account details, and customer content before you commit a fixture.

```js
import { createFakeHost, loadInteractions } from '@adobe/aem-translation-connector-sdk/testing';

const interactions = await loadInteractions(new URL('fixtures/submit.json', import.meta.url));
const { host, pending } = createFakeHost({ manifest, interactions });
```

The fake host enforces the host rules. It throws `HostPolicyError` on a host that is not in `egressHosts`, on http, on a request header that is not allowed or has CR, LF or NUL in its value, or on an unknown asset.

### Conformance suite

Every connector must pass the conformance suite. It loads the built bundle and `dist/connector.json` from the connector folder, because that is what ships. Each scenario names a fixture in `test/fixtures/`. It registers mocha tests:

```js
import { conformance } from '@adobe/aem-translation-connector-sdk/testing';

await conformance({
  dir: new URL('..', import.meta.url),
  options: { project: 'demo' },
  scenarios: {
    languages: 'languages',
    submit: { fixture: 'submit', input: { title, items, targets, submissionKey } },
    status: 'status',
    fetch: { fixture: 'fetch', lang: 'de' },
    choices: [{ scope: 'submit', field: 'campaign', fixture: 'choices-campaigns' }],
    errors: [{ method: 'languages', fixture: 'auth-failed', code: 'auth-failed' }],
  },
});
```

The `reconcile` scenario gets the `submissionKey`, `targets`, `submitOptions`, and item ids and paths from the `submit` scenario. Each `choices` entry can set its own `options` and `submitOptions`.

Run `npm run build` before the tests. The sample's `test` script does this.

Each call gets `site: { org: 'example-org', site: 'example-site' }`. Pass `site` to `conformance` to change it.

The suite checks:

- The manifest is valid, and the module exports the contract methods. `cancel` must match `capabilities.cancel`.
- The bundle uses no banned globals, such as `fetch`, `window`, `document`, `XMLSerializer`, timers, or storage. It must import nothing.
- Each method returns the contract shape within 15 s.
- `state` is plain JSON, at most 64 KB, and holds no item content. Submit, status, and fetch run in order. Each step gets the previous `state` after a JSON round trip.
- For an `inline` connector, `submit` returns one translation per item and target, at most 10 MiB in all. The suite skips `status`, `fetch`, and `reconcile`.
- No egress body goes over 10 MB.
- Each recorded interaction is used.
- Each error scenario returns the expected error code.
- Each `x-choices` field has a `choices` scenario, and each result is a list of `{ value, label }`.

Capture fixtures from the vendor sandbox. A fixture written from the vendor's spec proves only that the connector follows the spec, not that the live API behaves the same. Hand-write a fixture only for a response the sandbox can't produce, such as a rate limit. The suite fails on unused interactions, so methods that call in parallel need an interaction for every call, even in error fixtures.

## Changes to the issue #1 contract

Issue #1 defines the manifest, contract v1, and the host rules. The manifest shape follows #33, which replaced the field list in #1. This SDK adds to contract v1 or changes it in these places. Each addition is optional for connectors, so it doesn't need `contract: 2`.

| Topic | Issue #1 | This SDK | Host or gateway work |
|---|---|---|---|
| `token-exchange` params | "Profile params", not defined | `tokenRequest`, `tokenResponse`, `refresh` | Gateway implements the mapping |
| `site` input | Not an input | `site: { org, site }` on every method | Host sets it on every call |
| Batches | `submit` gets the prior `state` | Each `submit` call is one vendor job, with no `state` | Host stores the `state` and `jobs` of each batch |
| `reconcile` input | `submissionKey` and options | Adds `submitOptions`, `targets`, and `items` as `{ id, path }` | Host passes them |
| `choices` | Not defined | Optional method, with `x-choices` and `x-depends-on` | Config UI calls it |
| Inline delivery | Not defined | `capabilities.delivery: 'inline'`; `submit` returns `items`; `status`, `fetch`, and `reconcile` are optional; `cancel` is not allowed | Host saves the items from `submit`, marks them ready without polling, and resubmits on a timeout |

Multipart bodies go out base64-encoded, as #1 says for binary bodies.

## Entry points

- `@adobe/aem-translation-connector-sdk`: contract constants and types, error helpers, the manifest schema and validator, `multipart`, and the token-exchange helpers.
- `@adobe/aem-translation-connector-sdk/testing`: `createFakeHost`, `HostPolicyError`, `loadInteractions`, and `conformance`.
- `@adobe/aem-translation-connector-sdk/build`: `buildConnector()`, the API behind `aem-connector-build`.
