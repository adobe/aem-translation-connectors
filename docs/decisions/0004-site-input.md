# 0004: Pass the calling site to every method

Status: Accepted

## Context

Several Experience Workspace (EW) sites can share one vendor account or project. The legacy Smartling connector made file URIs unique by adding the org and site to each path. The contract had no way to tell the connector which site was calling.

## Decision

Every method input has `site: { org, site }`. The host must always set it. It is not a secret. Don't use it in place of `options`.

The conformance suite passes a default `site` and lets a test set its own.

## Consequences

- Connectors can scope vendor names by site. Smartling uses `/{org}/{site}{path}` for every file URI. There is no option to change the prefix.
- This adds a host input that issue #1 doesn't list for contract v1. Connectors that ignore `site` still work, so it doesn't break them. It is a new rule for the host, though. If the host team won't set `site` under contract v1, this needs `contract: 2` (the versioning rule in #1), or Smartling needs another way to build the prefix. See [open questions](open-questions.md).
- The new Smartling file URIs differ from the legacy ones. Smartling treats them as new files, so translation memory still applies, but file history doesn't carry over.
