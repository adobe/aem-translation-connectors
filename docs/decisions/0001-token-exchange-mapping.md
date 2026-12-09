# 0001: Describe custom sign-in requests in the manifest

Status: Accepted

## Context

The connector never sees credentials. The gateway adds them to each egress request, based on `auth.profile`. The `token-exchange` profile had only `tokenUrl` and a list of credentials. It didn't say what to send to `tokenUrl` or where the token is in the response.

Many vendors don't follow the OAuth shapes:

- Smartling POSTs `{userIdentifier, userSecret}` and returns the token at `/response/data/accessToken`.
- Other vendors in da-nx have their own sign-in calls too (see each connector's `auth.js`).

## Decision

A `token-exchange` manifest can add three fields:

- `tokenRequest.body`: the JSON body to POST to `tokenUrl`. `{{name}}` stands for a declared credential.
- `tokenResponse`: JSON Pointers to `accessToken` (required), `expiresIn`, and `refreshToken`.
- `refresh`: the URL and body used to get a new token. Its only placeholder is `{{refreshToken}}`.

The SDK exports `buildTokenRequest`, `buildRefreshRequest`, and `readTokenResponse`, so the gateway can use the same logic. The token always goes in an `Authorization: Bearer` header.

## Consequences

- The gateway must implement this mapping. Until it does, Smartling can't sign in. See [open questions](open-questions.md).
- Vendors that need the token in a query string or a custom header, or that sign each request (HMAC), don't fit yet. Add a new record when a connector needs one.
- The fields are optional, so existing manifests are still valid.
- Issue #1 lists `token-exchange` as a profile with "profile params" but doesn't define them. These fields are our definition. They need sign-off from the gateway team before other connectors rely on them.
