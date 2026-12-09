# Smartling connector

Sends HTML pages to [Smartling](https://api-reference.smartling.com/) and brings back the translations. It replaces the Smartling connector in da-nx (`nx/blocks/loc/connectors/smartling`).

## Auth

The connector uses the `token-exchange` auth mapping. The gateway posts the site's `userIdentifier` and `userSecret` to `https://api.smartling.com/auth-api/v2/authenticate` and adds the access token to every call. It refreshes the token with `/auth-api/v2/authenticate/refresh`. The connector never sees the credentials.

## Options

Site options are in `src/options.js`. A submission can override each one through submit options in `src/submit-options.js`. The submit option wins when both are set.

| Option | Type | Notes |
|---|---|---|
| `projectId` | string | Required as a site option. The Smartling project. |
| `autoAuthorize` | boolean | Default `false`. When `true`, Smartling authorizes the job's strings at upload, so translation starts right away. |
| `workflowUid` | string | Used only with `autoAuthorize`. The connector checks that the workflow covers every target locale before it creates the job. |

## How it works

| Method | Smartling calls |
|---|---|
| `languages` | Reads the project. Returns its source locale and its enabled target locales. |
| `submit` | Creates one job per submission. Each submit call adds one batch to that job and uploads each item to the batch. |
| `status` | Reads each file's status. Also checks any pending locale cancel once. |
| `fetch` | Downloads each file for one locale. |
| `cancel` | Cancels the whole job, or removes one locale from the job. |
| `reconcile` | Finds the job by its reference number, which is the submission key. |

Notes:

- File URIs are `/{org}/{site}{path}`. The connector adds `.html` when the path has no extension. Two sites in the same Smartling project never share a file.
- The job name is `{title} ({submissionKey})`, cut to 170 characters.
- A batch starts only after every file in it is uploaded. `submit` stops at the first failed upload and names the item in the error.
- When `submit` gets a `state` with a `jobUid`, it adds a new batch to that job. The targets must already be on the job.
- Removing one locale can run in the background. Smartling then returns a process id. `cancel` stores it in `state.cancels`, and the next `status` call checks it.
- `reconcile` can find the job but not its files. It returns a `state` with an empty `files` map. The host then calls `submit` with that state to upload the files again.

## State

```json
{
  "projectId": "proj1",
  "jobUid": "job-uid-1",
  "autoAuthorize": true,
  "workflowUid": "wf1",
  "prefix": "/example-org/example-site",
  "targets": ["de-DE", "es-ES"],
  "files": { "page": "/docs/page.html" },
  "cancels": { "es-ES": "proc1" },
  "cancelled": ["fr-FR"]
}
```

`files` maps each item id to its path. `cancels` and `cancelled` appear only after a cancel.

## Files

- `connector.json`: the manifest.
- `src/connector.js`: the six contract methods.
- `src/options.js` and `src/submit-options.js`: the option schemas.
- `test/conformance.test.js`: the conformance suite.
- `test/connector.test.js`: unit tests for behavior that the suite doesn't cover.
- `test/fixtures/`: hand-written interactions, based on the Smartling OpenAPI spec. They have not been checked against the live API yet.

## Commands

```bash
npm run build   # writes dist/connector.js and dist/connector.json
npm test        # builds, then runs the tests against the bundle
```
