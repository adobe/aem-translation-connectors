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

  - `tokenRequest.body`: the JSON body POSTed to `tokenUrl`. `{{name}}` stands for a declared credential.
  - `tokenResponse`: JSON Pointers to the token, its lifetime in seconds, and the refresh token. Required with `tokenRequest`. Only `accessToken` is required.
  - `refresh`: optional. The JSON body POSTed to `url` to get a new token. Its only placeholder is `{{refreshToken}}`. It needs `tokenRequest` and `tokenResponse.refreshToken`.

  `buildTokenRequest`, `buildRefreshRequest`, and `readTokenResponse` apply these fields. The gateway can use them as they are.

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

- `languages`, `submit`, `status`, and `fetch` are required. `cancel` and `reconcile` are optional. Define `cancel` only when `capabilities.cancel` is `true`.
- All I/O goes through `host.message`: `egress` for vendor calls, `upload` for asset bytes, and `log`. Do not use `fetch`, timers, storage, or the DOM.
- Return errors with `connectorError(code, message)`. Do not throw them. When `host.message` returns `{ error }`, return it as it is.
- `state` holds vendor ids and cursors only. It is JSON, at most 64 KB, and never holds content or secrets. The host stores it and passes it to the next call.
- Pass `submissionKey` to the vendor, so that `reconcile` can find the job after a crash.
- Every input has `site: { org, site }`, the Experience Workspace site that makes the call. Use it to keep vendor names unique when several sites share one vendor account or project. It is not a secret, but don't use it in place of `options`.
- Each call must finish in 15 s. Vendor work is async: submit, then poll with `status`.

Some vendors take `multipart/form-data` uploads. `multipart(parts)` builds the body with a fixed boundary, so recorded fixtures stay stable. Contract v1 sends multipart bodies as base64, so the helper returns the body base64-encoded with `bodyEncoding: 'base64'`:

```js
import { multipart } from '@adobe/aem-translation-connector-sdk';

const { body, bodyEncoding, contentType } = multipart([
  { name: 'file', filename: 'page.html', contentType: 'text/html', value: item.content },
  { name: 'fileType', value: 'html' },
]);
await host.message({ type: 'egress', method: 'POST', url, headers: { 'content-type': contentType }, body, bodyEncoding });
```

Repeat a name for array fields. Part values are text, sent as UTF-8.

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

Write the interactions from the vendor's API docs, or capture real responses from the vendor sandbox. Remove credentials, tokens, and customer content before you commit a fixture.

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
    errors: [{ method: 'languages', fixture: 'auth-failed', code: 'auth-failed' }],
  },
});
```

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

## Entry points

- `@adobe/aem-translation-connector-sdk`: contract constants and types, error helpers, the manifest schema and validator, `multipart`, and the token-exchange helpers.
- `@adobe/aem-translation-connector-sdk/testing`: `createFakeHost`, `HostPolicyError`, `loadInteractions`, and `conformance`.
- `@adobe/aem-translation-connector-sdk/build`: `buildConnector()`, the API behind `aem-connector-build`.
