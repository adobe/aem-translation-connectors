# Test a connector end to end

How to test a connector with the translation gateway and the loc test app, before it ships.

> **Status: unmerged branches.** The gateway dev environment and the test app are not on `main` yet. Use these branches until they merge.
>
> | Part | Repository | Branch |
> |---|---|---|
> | Gateway and its dev environment | `adobe/da-translate` | `gateway` |
> | Loc test app | `adobe-rnd/aem-apps` | `loc-test-app` |
> | Translation core (the browser host that runs connectors) | `adobe/da-tools` | `translation-core` |
>
> Names and paths below follow those branches. Check them again after a merge.

## Three levels of testing

| Level | What runs | Needs | Proves | Use it |
|---|---|---|---|---|
| Unit tests | `src/connector.js` with the SDK fake host and fixtures | Nothing | Your logic maps vendor responses to the contract | Always. On every change |
| Conformance | The built bundle `dist/connector.js` and `dist/connector.json` | `npm run build` | The shipped bundle follows the contract: shape, `state` round trip, error codes, size caps, no banned globals | Always. `npm test` runs it. CI requires it |
| End to end | Your bundle in the real sandbox, through a local gateway, driven by the test app | Gateway, test app, sealed key, vendor sandbox account | The hash check, the CSP sandbox, host messages, egress rules, credential injection, and the vendor all work together | Before you ask for a release. After any change to `egressHosts`, `auth`, or `options` |

The first two levels are in the [SDK README](../packages/sdk/README.md#test-a-connector). Only the end to end level finds problems in the manifest, the sandbox, or the real vendor API.

## End to end, step by step

```mermaid
flowchart LR
  A[Commit your connector] --> B[vendor:dev in the gateway]
  B --> C[dev:local]
  C --> D[Seal a test key]
  D --> E[Run the test app]
  E --> F[Clean up]
```

You need Node 22 or later, the connectors repo, and clones of the gateway and the test app branches. You also need a DA test site that you can write to, and an IMS token for it.

### 1. Build your connector at a commit

The gateway builds only a committed state. It never reads your working tree.

1. In your clone of this repo, run `npm install`, `npm run lint`, `npm test`.
2. Commit your change. Copy the full 40-character SHA (`git rev-parse HEAD`).

### 2. Vendor it into a local dev gateway

In the gateway clone (`adobe/da-translate`, branch `gateway`):

1. In `scripts/dev-connectors.json`, add your connector id to `connectors`. Set `sha` to your commit, or pass it on the command line.
2. Run the vendor script:

```sh
npm run vendor:dev -- --repo ../aem-translation-connectors --sha <full-sha>
```

| Option | Meaning |
|---|---|
| `--repo` | A URL or a local clone. Default is the pin in `scripts/dev-connectors.json` |
| `--sha` | The full commit SHA. A short SHA is rejected |

The script fetches that commit, runs `npm ci` and the build, and writes `src/dev/vendored/{id}.js` and `src/dev/vendored/index.js`. The generated files hold the manifest, the bundle, and the integrity hash. You do not edit `src/dev/index.js`.

### 3. Start the gateway

Create a seal key. The file is git-ignored.

```sh
printf 'SEAL_KEYS={"current":"dev1","keys":{"dev1":"%s"}}\n' "$(openssl rand -base64 32)" > .dev.vars
npm run dev:local
```

If the gateway is already running, restart it after `vendor:dev`. The gateway listens on `http://localhost:8787`. Check it:

```sh
curl localhost:8787/connectors
curl -i localhost:8787/dev/connectors/<id>/<version>/connector.js
```

`/connectors` lists your connector with its `version` and `integrity`. The gateway serves the entry at `/dev/connectors/{id}/{version}/connector.js` with `Access-Control-Allow-Origin: *`. The bytes match the `integrity`.

### 4. Seal a test credential

Use a test site that you can write to. Get an IMS token with `npx github:adobe-rnd/da-auth-helper token`, and export it as `TOKEN`. You need write on `/.da/loc/config/translation.json` of the site.

```sh
curl -X POST localhost:8787/seal \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"org":"ORG","target":{"site":"SITE"},"connector":"<id>","field":"<credential name>","value":"<your sandbox key>"}'
```

The `field` is the credential `name` from your `connector.json`. The response is `{"sealed":{"kid":"...","iv":"...","ct":"..."}}`. In `/.da/loc/config/translation.json` of the site, add:

| Tab | Columns | Row |
|---|---|---|
| `connectors` | `id` | your connector id |
| `credentials` | `connector`, `field`, `sealed` | your id, the field name, the `sealed` object as JSON text |

The site also needs `/.da/loc/config/locations.json` with a target location, for example a `locations` row with `path` `/de` and `source` `/`.

A sealed value works only for the site whose file holds it. Never commit a sealed value or a key.

You can skip this step when you use the test app. Step a seals each credential and writes the config rows for the connector in the app settings.

### 5. Run the test app

Two ways to run it.

| Way | Covers | How |
|---|---|---|
| In da.live | Steps a to h | Open `https://da.live/app/adobe-rnd/aem-apps/tools/apps/loc-test/loc-test?ref=loc-test-app`. Sign in first. Check the settings. Run the steps in order |
| Node runner | Steps a, b, d, h only. No browser, so no sandbox | `DA_TOKEN_FILE=<json with access_token> SITE=org/site GATEWAY=http://localhost:8787 node tools/apps/loc-test/e2e/run-node.mjs [--no-cleanup]` from the `aem-apps` clone. It needs linkedom from the da-tools worktree (`DA_TOOLS`) |

Chrome may ask to allow access to the local network. Allow it.

Settings are saved in `localStorage`.

| Setting | Default |
|---|---|
| Org / Site | Use a DA test site you own and can write to (Helix 5 or Helix 6). The app's defaults point at the maintainers' test sites. Change them |
| Gateway URL | `http://localhost:8787` |
| Dev connector base | `{gateway}/dev/connectors` |
| Source / target location | `/msm-next-checks/en` / `/msm-next-checks/de` |
| Source / target language | `en` / `de` |
| Connector id | `sample`. One connector only. Routing is `*` to it |
| Connector options | A JSON object, default `{"project":"demo"}`. Becomes the `options` rows |
| Credentials | A JSON list of `{field, value}`, default `[{"field":"apiKey","value":"fake-api-key"}]`. Step a seals each one through the gateway and writes only the sealed value |

To test your connector, set its id, options, and credentials. The connector must be vendored in the gateway. The app never saves credential values in `localStorage`. It clears them after step a succeeds, so enter them again before each step a. Run step h before you switch to another connector.

Locations must stay under `/msm-next-checks/`. The app accepts only `http://localhost`, `http://127.0.0.1`, or an allowlisted `https` gateway host.

The Node runner and the Playwright test read `LOC_TEST_CONNECTOR`, `LOC_TEST_OPTIONS`, and `LOC_TEST_CREDENTIALS`, in the same formats as the settings. The Node runner never prints credential values. A Playwright test in `tools/apps/loc-test/e2e/` drives steps a to h in a headed browser. See the app README for its other variables.

### 6. What each step proves

| Step | Proves |
|---|---|
| a. Set up test config | You can seal each credential, write the config, and write a source page. It refuses to write if a loc config exists without the test marker |
| b. Load config + tree | The config is valid, the target location has a source, and the credential shows as set |
| c. Test connection | The sandbox loads your bundle, the hash matches, and `languages` goes through the gateway to the vendor |
| d. Status | The target page is `not-created` before any job |
| e. Plan translate | Core builds a plan with one `create` item |
| f. Execute and advance | `submit` and `status` run until the job is `done`. The stub vendor needs three status polls |
| g. Show job record and returned page | `fetch` returns a translated page at the target path |
| h. Clean up | The test files, index entries, and job records are gone. Config files and the marker go too, but only if the marker exists |

Steps e to g show "Not available yet" until core's plan, execute, and jobs land. The app shows the raw JSON result or the error for each step.

Step c is the best first check for a new connector. It exercises the whole path with one call.

### 7. Clean up

- Run step h in the app. It deletes everything it wrote under `/msm-next-checks/` and the loc files for that folder.
- If you used the Node runner with `--no-cleanup`, run it again without that flag.
- Run step h before you switch to another connector or set of credentials.

## Real vendor sandbox or the stub

| | Stub vendor | Real vendor sandbox |
|---|---|---|
| Hosts it answers | `api.sample.example.com` only | The hosts in your `egressHosts` |
| Where it runs | Inside the gateway | The vendor's servers |
| Credential | Any fake value, such as `fake-api-key` | A real sandbox key |
| Job progress | First status poll `new`, second `translating`, third and later `done` | The vendor's own pace. Step f stops after 20 advances. Use "Advance once" to continue |
| Output | Uppercased text, markup kept | What the vendor returns |
| Use it for | The sample, and checking the pipeline | Your connector |

The stub implements only the sample connector's vendor API. Your connector's requests do not reach it. For your connector, egress goes to the real vendor sandbox hosts that you declare in `egressHosts`. So you need:

1. A sandbox account with the vendor, and an API key for it.
2. The key sealed as in step 4, for the credential name in your manifest.
3. Every vendor host in `egressHosts`. The gateway refuses any other host with `403 egress-denied`. List vendor API hosts only, never shared hosting or a CDN.
4. Fixtures from the sandbox that you remove all credentials, tokens, and customer content from.

### Auth profiles

The gateway adds credentials by the manifest's `auth.profile`. The connector never sees them.

| Profile | Status today |
|---|---|
| `api-key-header` | Built. Sets the named header to the key |
| `bearer-static`, `basic`, `token-exchange`, `oauth-client-credentials`, `oauth-password`, `platform-credential`, `user-session` | Planned. Egress returns `501 auth-profile-unsupported` |

The planned profiles are `bearer-static`, `basic`, `token-exchange`, `oauth-client-credentials`, `oauth-password`, `platform-credential`, and `user-session`. If your vendor needs one, open an issue. New profiles are added to the gateway, never in connector code. Until then, you can run only unit and conformance tests for that connector.

## Troubleshooting

Gateway errors have the body `{ "error": "<code>", "message": "..." }`. The core host also lists them in `gatewayErrors` on each call result, with the job outcome for each code.

| Error | Likely cause | Check |
|---|---|---|
| `400 invalid-request` | A malformed body, a location path with `..` or `%`, or more than 50 locations | The scope that your caller sends |
| `401 unauthenticated` | No token, or it expired | Get a new token |
| `403 forbidden-target` | The user lacks write on a target location | Your DA permissions on the target path |
| `403 scope-invalid` | A location is not a target location | `locations.json` has a row with a `source` for it |
| `403 scope-required` | `scope.locations` is empty | The call must name at least one target location |
| `403 connector-not-allowed` | The id is not in the site's `connectors` tab, or the gateway has no package for it | The `connectors` tab, and that `vendor:dev` ran for your id and the gateway restarted |
| `403 egress-denied` | The URL is not `https`, or its host is not in `egressHosts` | `egressHosts` in `connector.json`. Rebuild and vendor again |
| `403 translation-config-unreadable` / `translation-config-invalid` | You cannot read the config, or a `use` pointer is chained or names an unknown site | `translation.json` and any `use` row |
| `403 connector-disabled` | The version is on the operator kill switch | Ask the gateway operator |
| `409 secret-missing` | A required credential is not set | The `credentials` tab has a row for each required `credentials` name |
| `409 secret-key-retired` / `secret-invalid` | The value was sealed with an old key, or for another site, or is malformed | Seal it again for this site with the current key. Check `.dev.vars` did not change |
| `413 payload-too-large` | A request or response is over 10 MB | Split the batch |
| `429 rate-limited` | Too many calls for the org and connector | Wait for `Retry-After` |
| `501 auth-profile-unsupported` | The manifest uses a planned profile | See the table above |
| `502 vendor-unreachable`, `504 vendor-timeout` | The vendor host did not answer in time | The vendor sandbox status, and your network |
| `502 backend-error` | DA or AEM admin returned an unexpected status | You are on VPN if the site needs it, and the site exists |
| `500 seal-keys-unavailable` | The gateway has no `SEAL_KEYS` | `.dev.vars` exists and the worker was restarted |

### Sandbox and bundle problems

| Symptom | Cause | Fix |
|---|---|---|
| The sandbox refuses to run the bundle, or the call fails at load | Integrity mismatch. The `sha384` in the manifest does not match the bytes. The host loads the entry with a `<script integrity>` attribute, so the browser runs only verified bytes | Rebuild with `npm run build`, commit, and run `vendor:dev` again with the new SHA. Do not edit `dist/` or the vendored file by hand |
| The entry does not load, or `/dev/connectors/...` returns 404 | Wrong `{id}` or `{version}`, or a stale vendored file | Copy the `version` from `GET /connectors`. Restart the gateway |
| The call fails with a network error in the browser | The gateway is not running, or Chrome blocked local network access | Check `http://localhost:8787/connectors`. Allow the prompt |
| `fetch is not defined`, `window is not defined`, or a build error about a banned global | The sandbox has no network, DOM, timers, or storage | Remove the call. The build and the conformance suite also fail on these |
| The call times out | A connector call takes over 30 s in the browser | Make each call short. Vendor work is submit, then poll |
| Your bundle has `import` statements | The entry must be one self-contained file. Sub-imports are not integrity-checked | Bundle all code with the SDK build |

The sandbox is an iframe with `sandbox="allow-scripts"` and an opaque origin. Its CSP is `default-src 'none'`, and it allows scripts only from the one connector version path. So a connector has:

- No `fetch` or XHR. Every vendor call goes through `host.message` as an egress message.
- No cookies, storage, or access to the DA origin.
- No credentials. The gateway adds them.

## Current limits

| Limit | Detail |
|---|---|
| Local only | The dev gateway runs with `wrangler dev --env dev --local` on your machine. A deployed dev environment needs a real `STUB_KV` namespace id, which is a placeholder today |
| Unmerged branches | The gateway dev environment (`adobe/da-translate` `gateway`), the test app (`adobe-rnd/aem-apps` `loc-test-app`, which never merges to `main`), and core (`adobe/da-tools` `translation-core`) |
| Not on npm | Connectors are not published yet. The browser host loads dev builds from the gateway with a dev base URL, not from jsDelivr. A production page never sets a dev base URL |
| One pin | The gateway pins one commit. To test another build, run `vendor:dev` again |
| Steps e to g | They depend on core's plan, execute, and jobs, which are still landing |
| Browser only | The sandbox is tested in Chromium only. The Node runner skips the sandbox |
| Auth profiles | Only `api-key-header` works. See above |
