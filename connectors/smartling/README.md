# Smartling connector

Sends HTML pages to [Smartling](https://api-reference.smartling.com/) and brings back the translations. It replaces the Smartling connector in da-nx (`nx/blocks/loc/connectors/smartling`).

## Auth

The connector uses the `token-exchange` auth mapping. The gateway posts the site's `userIdentifier` and `userSecret` to `https://api.smartling.com/auth-api/v2/authenticate` and adds the access token to every call. It refreshes the token with `/auth-api/v2/authenticate/refresh`. The connector never sees the credentials.

## Options

Site options are in `src/options.js`. They set where jobs go.

| Option | Type | Notes |
|---|---|---|
| `accountUid` | string | Required. The Smartling account that owns the projects. |
| `projectId` | string | Deprecated. Kept so existing da-nx sites still work. It sets the default project for jobs. When `accountUid` isn't set, the connector looks up the account from this project. |

A site must set `accountUid` or the deprecated `projectId`.

Submit options are in `src/submit-options.js`. The author picks them for each job.

| Option | Type | Notes |
|---|---|---|
| `projectId` | string | The Smartling project for this job. Falls back to the site `projectId`. The list comes from `choices`. |
| `autoAuthorize` | boolean | Default `false`. When `true`, Smartling authorizes the job's strings at upload, so translation starts right away. |
| `workflowUid` | string | Used only with `autoAuthorize`. Empty means the project's default workflow. The list comes from `choices` and depends on `projectId`. Before it creates the job, the connector checks that the workflow covers every target locale. |

## How it works

| Method | Smartling calls |
|---|---|
| `languages` | With the deprecated site `projectId`, reads that project. Otherwise lists the account's active projects and merges their enabled target locales by source locale. The project list has no target locales, so each project is read, 5 at a time. A project list that is cut short is an error. |
| `submit` | Reads the project and checks that every target locale is enabled. Then creates one job, adds one batch to it, and uploads each item to the batch. Each submit call is its own job. |
| `status` | Reads each file's status. Also checks any pending cancel once. |
| `fetch` | Downloads each file for one locale. |
| `cancel` | Cancels the whole job, or removes one locale from the job. |
| `reconcile` | Finds the job by its reference number and checks that every file was uploaded. |
| `choices` | Lists the account's projects for `projectId`, and the workflows that fit the chosen project for `workflowUid`. |

## Mapping

| Topic | Choice |
|---|---|
| Auth | `token-exchange` with `tokenRequest`, `tokenResponse`, and `refresh`. |
| Job | One job per submit call. The job name is `{title} ({submissionKey})`, cut to 170 characters. The reference number is the `submissionKey`. |
| Batches | Each job has one batch. `maxBatchItems` is 40 and `maxBatchBytes` is 5 MB. |
| File URI | `/{org}/{site}/{submissionKey}{path}`, with `.html` added when the path has no extension. Two sites, or two jobs on the same page, never share a file. Retries of one submit reuse its files. `path` is the source path, the same for every language. A submit with two pages that map to the same file, such as `/page` and `/page.html`, fails with `invalid-content`. |
| Authorize | `autoAuthorize` authorizes at upload. With a `workflowUid`, the connector first checks the workflow. |
| Status | Per file and locale, from file status. A file that isn't there yet is `queued`, unless the job's batch reports it as `UPLOAD_FAILED`, `ATTACH_FAILED`, or `CANCELED`. Then it is `failed`. A file Smartling is still processing (`423 resource.locked`) is also `queued`. The batch is read only while some file has no status. Without `autoAuthorize`, a locale is `awaiting-authorization` while it has strings left that nobody has authorized, even if memory matches completed some. |
| Cancel | Whole job: cancel the job with the reason "Cancelled in Experience Workspace". One locale: remove it from the job. If Smartling runs either cancel in the background (`202`), `state.cancels` maps each affected locale to the process id, and `status` checks each process once per call. A `202` with no process id is a `vendor-error`. |
| Reconcile | List active jobs by name (`DRAFT`, `AWAITING_AUTHORIZATION`, `IN_PROGRESS`, `COMPLETED`) and match the reference number exactly. Skip jobs that are cancelled, closed, or deleted. The batch list gives the batch uid. The batch detail doesn't include it. A batch file in `DRAFT` was declared but never uploaded. The job list and the batch list are read 100 at a time, up to 10 pages. If the job list is too long to read in full and no match turns up, `reconcile` returns `vendor-error` instead of `notFound`, so the host doesn't submit twice. A job with more batches than that also returns `vendor-error`. |
| Choices | Projects come from the account, page by page. Archived projects are left out. Workflows are the project's own workflows plus the account's `CUSTOM` and `LOCKED` workflows that start from the project's source locale. The first item is "Project default". A cut-short list sets `incomplete`. |
| Errors | 401 and 403 are `auth-failed`. 429 is `rate-limited`, with `Retry-After`. 404, and 400 with an error key ending in `.not.found`, are `not-found`. 400 and 422 are `invalid-content`. Other errors are `vendor-error`. The message comes from Smartling's `errors[].message`. |

Submit errors:

- A target locale that isn't enabled in the project is `unsupported-language`. Nothing is created in Smartling.
- A workflow that isn't found or has no locale pairs is `invalid-content`.
- A workflow that doesn't cover a target is `unsupported-language`.

Notes:

- A batch starts only after every file in it is uploaded. `submit` stops at the first failed upload and names the item in the error.
- When `reconcile` finds a job with every file uploaded, it returns the job's `state`. When files are missing or failed, it cancels the job with the reason "Incomplete upload, resubmitting" and returns `notFound`, so the host submits again. If Smartling runs that cancel in the background (`202`), `reconcile` reads the job. It returns `notFound` only once the job is cancelled. Until then it returns `vendor-error`, so a resubmit can't clash with the old job. Smartling adds "(Cancelled <date>)" to a cancelled job's name, so the resubmit can reuse the name (checked live).
- Timers aren't allowed, so the connector can't wait for a locale cancel to finish. The legacy code polled every 2 seconds. Now the host's next `status` call settles it.
- Smartling may forget a finished process. If the process returns 404, the connector reads the job. If the job is cancelled or the locale is gone, the locale is cancelled.
- Measured live: 40 sequential uploads take about 3.5 s in one `submit` call (about 75 ms each). Status for 40 files takes about 1 s, with up to 4.5 s on a cold start. Both fit the 15 s limit. Lower `maxBatchItems` if submits time out.
- `status` reads each file's status with its own call, 5 at a time. Smartling has no bulk per-file status, and job progress is per locale only. Each job holds at most `maxBatchItems` files, which keeps this to 8 rounds.
- In-flight jobs from the da-nx connector aren't moved. Their file URIs and state differ.

## State

```json
{
  "projectId": "proj1",
  "jobUid": "job-uid-1",
  "batchUid": "batch1",
  "autoAuthorize": true,
  "workflowUid": "wf1",
  "prefix": "/example-org/example-site/sub-123",
  "targets": ["de-DE", "es-ES"],
  "files": { "page": "/docs/page.html" },
  "cancels": { "es-ES": "proc1" },
  "cancelled": ["fr-FR"]
}
```

`files` maps each item id to its path. `batchUid` is the job's upload batch. `cancels` and `cancelled` appear only after a cancel.

## Files

- `connector.json`: the manifest.
- `src/connector.js`: the seven contract methods.
- `src/options.js` and `src/submit-options.js`: the option schemas.
- `test/conformance.test.js`: the conformance suite.
- `test/connector.test.js`: unit tests for behavior that the suite doesn't cover.
- `test/fixtures/`: interactions captured from the Smartling sandbox, with ids and names replaced and bodies trimmed to the fields the connector reads. `error-rate.json` (429) and `error-vendor.json` (500) are hand-written from the documented error shape, because the sandbox can't produce them.

## Commands

```bash
npm run build   # writes dist/connector.js and dist/connector.json
npm test        # builds, then runs the tests against the bundle
```
