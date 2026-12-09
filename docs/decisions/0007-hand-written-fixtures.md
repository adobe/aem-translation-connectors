# 0007: Write fixtures by hand from the vendor's API spec

Status: Accepted

## Context

The conformance suite replays fixtures: recorded requests and responses. We had no vendor sandbox access while moving Smartling.

## Decision

Write fixtures by hand from the vendor's OpenAPI spec or docs. Use fake ids (`proj1`, `job-uid-1`) and the default site (`example-org/example-site`). Never put tokens, credentials, or customer content in a fixture.

## Consequences

- The fixtures prove the connector follows the spec, not that the live API behaves the same. Check each connector against the vendor sandbox before release. Replace fixtures with captured responses when you can, after you remove secrets.
- The suite fails on unused interactions. Methods that run calls in parallel, such as Smartling's `status` and `fetch`, need an interaction for every call, even in error fixtures.
