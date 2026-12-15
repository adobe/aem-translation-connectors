# Live verification

Mocked tests prove the connector follows your idea of the API. Only live calls prove the API behaves that way. Do this twice: before coding, to ground the design, and after coding, to prove the connector works.

## Credentials

- The user sets sandbox credentials as environment variables in their own shell. Never ask them to paste a secret into chat.
- Never write credentials to the repo, fixtures, logs, PR text or the intake report.
- Use a sandbox or test project, never production content.
- Every call that creates, changes or deletes something in the vendor account is a write. Confirm with the user before the first one, and say what you'll create and how you'll clean it up.

## Before coding: probe each endpoint

Use `curl` or a scratch script outside the repo. For each endpoint in the operation map, record in the intake report's decision log:

- **Auth**: how a token is obtained and refreshed, and its lifetime. This decides `auth.profile`.
- **Request and response shape**: the fields the connector will read, and the ids it will keep in `state`.
- **Errors**: the response for a bad credential, a missing resource, bad input and a rate limit, including the error body shape and the `Retry-After` header.
- **Status values**: every state you can reach, and what each one means for download.
- **Paging**: the real parameter names, the page size limit, and how the end of the list is signaled.
- **Limits**: file size, files per job, name length and characters, and requests per second.
- **Lifecycle**: create, upload, start, wait for translation, download. Note anything async (upload processing, cancel) and how long it takes.
- **Cancel and cleanup**: what cancel does per job and per language, and how to delete test jobs.

Note every place where the live API differs from the docs. Those notes go in the README's Notes.

## After coding: run each method live

Write a throwaway harness outside the repo. It imports the built `dist/connector.js` and passes a minimal host whose `message` does the real HTTP call and adds the sandbox credentials. Have the host log the body of every error response, so you see the vendor's real status and error key. Don't commit the harness.

Run:

1. `languages`
2. `submit` with two small pages and two targets
3. `status` right after `submit`, while the vendor is still processing the files, then until each item is `ready`. Reload `state` from JSON and call `status` again
4. `fetch` for each language, and check the HTML round-trips outside the translated text
5. `cancel`, for one language and for a whole job (if supported)
6. `reconcile` for the submitted job, for an unknown `submissionKey`, and for a partial submission (if supported). Check that every id the connector stores comes back from the vendor. A detail response may leave out ids that its list response has
7. `choices` for each field (if supported)
8. `submit` and then `status` at `maxBatchItems`, timing each. Both must finish well within the 15 s limit
9. Failure paths: a bad credential, an unsupported target, and a rate limit if the sandbox lets you reach one. Only failure paths the sandbox can't trigger may be marked "unit tests only" in the coverage table. Every method must run live

When a live result contradicts the code, fix the code, add a unit test that captures the real behavior, and update the fixture with the captured response.

Clean up every job you created.

## Coverage table

Put this table in the PR:

| Method | Ran live | Result | Notes |
|---|---|---|---|
| `languages` | | | |
| `submit` | | | |
| `status` | | | |
| `fetch` | | | |
| `cancel` | | | |
| `reconcile` | | | |
| `choices` | | | |
| Failure paths | | | |

A method marked "not run" needs a reason, and the user must agree to open the PR without it.
