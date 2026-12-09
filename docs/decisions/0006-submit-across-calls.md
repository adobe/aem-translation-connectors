# 0006: Spread one submission across many submit calls

Status: Accepted

## Context

The host splits a submission into batches of at most `capabilities.maxBatchItems` items and `maxBatchBytes` bytes. It calls `submit` once per batch and passes the `state` from the previous call. Each call must finish in 15 seconds.

## Decision

- The first `submit` call creates one vendor job for the submission. Later calls get that job from `state` and add to it.
- Later calls must not add new target languages. The connector returns `unsupported-language` if they do.
- `maxBatchItems` is small enough that one call finishes in time. Smartling uploads one file at a time and uses 15.
- `state` keeps only what later calls need: ids, the target list, and a map from item id to the vendor's file name. Never the content.

## Consequences

- When a call fails partway, the vendor job may be left with part of a batch. Smartling won't start a batch until every file in it is uploaded. How the host retries this is an open question.
- `reconcile` can find the job but may not know its files. The host must call `submit` again with the returned state.
