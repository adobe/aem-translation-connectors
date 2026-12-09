# 0003: Call vendor APIs directly, not through a proxy

Status: Accepted

## Context

Some da-nx connectors call the vendor through an Adobe proxy, to get around browser CORS rules or to add credentials. Here, all calls go through `host.message({ type: 'egress' })`, and the gateway adds credentials. CORS doesn't apply.

## Decision

`egressHosts` lists the vendor's own API hosts. Smartling uses `api.smartling.com`. Don't list a proxy, shared hosting, or a CDN.

## Consequences

- When you migrate a connector, replace each proxy URL with the vendor URL behind it.
- Regional or per-customer hosts go in an option and are checked against a `*.` wildcard in `egressHosts`.
