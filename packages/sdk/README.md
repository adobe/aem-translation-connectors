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

- `languages`, `submit`, `status`, and `fetch` are required. `cancel`, `reconcile`, and `choices` are optional. Define `cancel` only when `capabilities.cancel` is `true`.
- The host splits a submission into batches by `maxBatchItems` and `maxBatchBytes`, and calls `submit` once per batch. Each call stands alone: it gets no `state` and starts its own vendor job. Pick a `maxBatchItems` that one call can upload within 15 s.
- All I/O goes through `host.message`: `egress` for vendor calls, `upload` for asset bytes, and `log`. Do not use `fetch`, timers, storage, or the DOM.
- Return errors with `connectorError(code, message)`. Do not throw them. When `host.message` returns `{ error }`, return it as it is.
- `state` holds vendor ids and cursors only. It is JSON, at most 64 KB, and never holds content or secrets. The host stores it and passes it to the next call.
- Pass `submissionKey` to the vendor, so that `reconcile` can find the job after a crash.
- Every input has `site: { org, site }`, the Experience Workspace site that makes the call. Use it to keep vendor names unique when several sites share one vendor account or project. It is not a secret, but don't use it in place of `options`.
- Each call must finish in 15 s. Vendor work is async: submit, then poll with `status`.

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

### Build

```bash
npx aem-connector-build
```

The build bundles `src/connector.js` into one self-contained ES module, `dist/connector.js`. It then writes `dist/connector.json`. That file has the `version` from `package.json`, the `sdkContractVersion` of the SDK, the bundle's `sha384` integrity, and the schemas from `src/options.js` and `src/submit-options.js`. The build fails if the manifest is not valid, or if the bundle uses a banned global.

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

The fake host enforces the host rules. It throws `HostPolicyError` on a host that is not in `egressHosts`, on http, or on an unknown asset.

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
- No egress body goes over 10 MB.
- Each recorded interaction is used.
- Each error scenario returns the expected error code.
- Each `x-choices` field has a `choices` scenario, and each result is a list of `{ value, label }`.

Capture fixtures from the vendor sandbox. A fixture written from the vendor's spec proves only that the connector follows the spec, not that the live API behaves the same. Hand-write a fixture only for a response the sandbox can't produce, such as a rate limit. The suite fails on unused interactions, so methods that call in parallel need an interaction for every call, even in error fixtures.

## Run a connector locally

The gateway accepts only allow-listed connectors that are published on npm. Vendors such as Smartling also block browser CORS. To run an unmerged connector against the vendor sandbox from the translation tester, use the dev gateway:

```bash
npx aem-connector-dev connectors/<id> [--port 8787]
```

It builds the connector and prints the connector id and version, the connector base URL, and the egress URL. It rebuilds when a file under `src/` or `connector.json` changes. If a rebuild fails, it logs the error and keeps serving the last good build.

| Route | What it does |
|---|---|
| `GET /connector/connector.json` | The built manifest |
| `GET /connector/connector.js` | The built bundle |
| `POST /egress` | Sends one vendor request for the connector |

The tester loads the connector from the base URL `http://127.0.0.1:8787/connector/`. It sends each vendor request to `http://127.0.0.1:8787/egress`, with the same client it uses for the gateway.

### Egress requests

`POST /egress` uses the same body as the gateway, plus `credentials`:

```json
{
  "connector": { "id": "smartling", "version": "1.0.0" },
  "scope": { "org": "my-org", "site": "my-site", "locations": ["/de"] },
  "request": { "url": "https://api.smartling.com/...", "method": "POST", "headers": {}, "body": "...", "bodyEncoding": "base64" },
  "credentials": { "userIdentifier": "...", "userSecret": "..." },
  "deadlineMs": 15000
}
```

- `credentials` holds the values of the manifest `auth.credentials`, by name. The tester sends them on every call. The dev gateway does not check `scope`, because there is no DA here.
- On success, the answer is HTTP 200 with `{ status, headers, body, bodyEncoding? }` for the vendor response. Text content types come back as text. Other bodies come back as base64 with `bodyEncoding: 'base64'`.
- On failure, the answer is `{ error, message }` with one of these codes:

| Code | Status | When |
|---|---|---|
| `invalid-request` | 400 | The body is not valid, or the auth profile is not supported |
| `origin-denied` | 403 | The `Origin` is not in the allow list |
| `host-denied` | 403 | The `Host` is not the dev gateway address |
| `connector-not-allowed` | 403 | `connector.id` is not the served connector |
| `egress-denied` | 403 | The URL breaks the egress policy |
| `secret-missing` | 409 | A credential the manifest needs is not set |
| `payload-too-large` | 413 | The request or response body is larger than 10 MB |
| `auth-failed` | 502 | The token endpoint failed or returned no token |
| `vendor-unreachable` | 502 | The vendor could not be reached |
| `vendor-timeout` | 504 | The vendor did not answer before the deadline |

The dev gateway supports the `api-key-header`, `bearer-static`, `basic`, and `token-exchange` profiles. For `token-exchange`, it signs in with `tokenRequest` and reads the token with `tokenResponse`. It keeps the token in memory until 60 s before `expiresIn`, per connector and credentials. It does not use `refresh`. After a vendor 401, it drops its cached tokens, so the next call signs in again.

### Security model

- It binds `127.0.0.1` only. It accepts only the `Host` values `127.0.0.1:<port>` and `localhost:<port>`. Others get 403 `host-denied`, which blocks DNS rebinding.
- It accepts browser requests only from `https://da.live`, `https://*.da.live`, `https://*.aem.page`, `https://*.aem.live`, and `http://localhost:*`. Other origins get 403. Requests without an `Origin`, such as `curl`, are accepted.
- It sends https requests only, to hosts in `egressHosts`. It denies IP literals, ports, single-label names, and reserved names such as `localhost`, `.local`, and `.internal`.
- It does not follow redirects. It returns the 3xx to the connector.
- It removes `Authorization`, `Cookie`, `Host`, and hop-by-hop headers from the connector request, and `Set-Cookie` from the vendor response.
- The deadline is at most 30 s.
- It keeps credentials and tokens in memory only. It never writes them to disk or logs them.

## Changes to the issue #1 contract

Issue #1 defines the manifest, contract v1, and the host rules. The manifest shape follows #33, which replaced the field list in #1. This SDK adds to contract v1 or changes it in these places. Each addition is optional for connectors, so it doesn't need `contract: 2`.

| Topic | Issue #1 | This SDK | Host or gateway work |
|---|---|---|---|
| `token-exchange` params | "Profile params", not defined | `tokenRequest`, `tokenResponse`, `refresh` | Gateway implements the mapping |
| `site` input | Not an input | `site: { org, site }` on every method | Host sets it on every call |
| Batches | `submit` gets the prior `state` | Each `submit` call is one vendor job, with no `state` | Host stores the `state` and `jobs` of each batch |
| `reconcile` input | `submissionKey` and options | Adds `submitOptions`, `targets`, and `items` as `{ id, path }` | Host passes them |
| `choices` | Not defined | Optional method, with `x-choices` and `x-depends-on` | Config UI calls it |

Multipart bodies go out base64-encoded, as #1 says for binary bodies.

## Entry points

- `@adobe/aem-translation-connector-sdk`: contract constants and types, error helpers, the manifest schema and validator, `multipart`, and the token-exchange helpers.
- `@adobe/aem-translation-connector-sdk/testing`: `createFakeHost`, `HostPolicyError`, `loadInteractions`, and `conformance`.
- `@adobe/aem-translation-connector-sdk/build`: `buildConnector()`, the API behind `aem-connector-build`.
- `aem-connector-dev`: the local dev gateway.
