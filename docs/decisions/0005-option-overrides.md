# 0005: Let submit options override site options

Status: Accepted

## Context

The legacy connectors let the author pick some settings per submission, such as the Smartling project or workflow. The site config set the defaults.

## Decision

A connector can list the same field in `src/options.js` and `src/submit-options.js`. The value used is `submitOptions.x ?? options.x`.

- A field that the site must set is `required` in `options.js` and optional in `submit-options.js`.
- The connector stores the resolved values in `state`, so later calls don't need `submitOptions`.

## Consequences

- The SDK has no way to load choices from the vendor, such as a list of projects or workflows. The legacy connectors showed these as drop-downs. Authors type the id for now. See [open questions](open-questions.md).
