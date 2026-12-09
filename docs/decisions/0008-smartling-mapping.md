# 0008: How Smartling maps to the contract

Status: Accepted

## Context

This is the first vendor connector moved from da-nx. Its choices are a model for the others.

## Decision

| Topic | Choice |
|---|---|
| Auth | `token-exchange` with the mapping from [0001](0001-token-exchange-mapping.md). |
| Job | One job per submission. The job name is `{title} ({submissionKey})`, cut to 170 characters. The reference number is the `submissionKey`. |
| Batches | Each `submit` call creates one job batch and uploads each item to it. `maxBatchItems` is 15. |
| File URI | `/{org}/{site}{path}`, with `.html` added when the path has no extension. |
| Authorize | `autoAuthorize` authorizes at upload. With a `workflowUid`, the connector first checks that the workflow covers every target. |
| Status | Per file and locale, from file status. A file that isn't there yet is `queued`. Strings that nobody has authorized are `awaiting-authorization`. |
| Cancel | Whole job: cancel the job. One locale: remove it from the job. If Smartling runs that in the background, `state.cancels` holds the process id and `status` checks it once per call. |
| Reconcile | List jobs by name and match the reference number exactly. |
| Errors | 401 and 403 are `auth-failed`. 429 is `rate-limited`, with `Retry-After`. 404 is `not-found`. 400 and 422 are `invalid-content`. Other errors are `vendor-error`. The message comes from Smartling's `errors[].message`. |

Workflow errors:

- A workflow that isn't found or has no locale pairs is `invalid-content`.
- A workflow that doesn't cover a target is `unsupported-language`.

## Consequences

- Timers aren't allowed, so the connector can't wait for a locale cancel to finish. The legacy code polled every 2 seconds. Now the host's next `status` call settles it.
- Smartling may forget a finished process. If the process returns 404, the connector reads the job. If the locale is gone, it's cancelled.
- In-flight jobs from the da-nx connector aren't moved. Their file URIs and state differ.
