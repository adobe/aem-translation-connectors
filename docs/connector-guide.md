# Connector guide

How to add a connector, how review works, and when a connector needs a new major.

Moving a connector from da-nx? Start with [Migrate a connector from da-nx](migrating-connectors.md). Where the SDK differs from issue #1 is in the [SDK README](../packages/sdk/README.md#changes-to-the-issue-1-contract).

## Add a connector

1. Open an issue for the vendor. Link the vendor's API docs.
2. Copy `connectors/sample` to `connectors/<id>`. The id is lowercase, with letters, digits, and dashes.
3. Rename the package to `@adobe/aem-translation-connector-<id>`.
4. Write `connector.json`, `src/connector.js`, and the option schemas in `src/options.js` and `src/submit-options.js` when the connector has options. The [SDK README](../packages/sdk/README.md) explains the manifest, the module rules, and the build.
5. Write fixtures from the vendor's API docs, or capture responses from the vendor sandbox.
6. Pass the conformance suite with `npm test`. Add error scenarios for the vendor's auth, rate-limit, and server errors.

A connector depends only on `@adobe/aem-translation-connector-sdk`.

## Review

A maintainer reviews each pull request. Feedback comes as comments on the pull request. For connector changes, the maintainer checks these rules:

- `egressHosts` lists vendor API hosts only. Never add shared hosting or a CDN.
- The connector never handles credentials. The gateway adds them by `auth.profile`.
- `state` holds vendor ids and cursors only, never content or secrets.
- A release must read the `state` of jobs that the previous release started. Jobs can stay open for days.
- Fixtures hold no credentials, tokens, or customer content.

## Keep majors rare

A new major is needed only for a breaking change for sites: a new vendor host, a new required credential or option, a changed `auth.profile`, or a removed `kind`. Add new credential fields and options as optional first. Take regional vendor hosts as an option, checked against a `*.` wildcard in `egressHosts`.
