---
name: build-translation-connector
description: Builds a translation vendor connector in adobe/aem-translation-connectors, end to end. Covers the feasibility check against the aem.live connector requirements, live probing of the vendor API, the connector in one fixed structure, tests, live checks, docs and the PR. Use whenever someone wants to add, port, review or estimate a translation vendor, TMS or machine-translation connector (Smartling, Trados, GlobalLink, Lionbridge, DeepL, Lilt, Phrase, memoQ and others), receives a "connector request", or asks whether a vendor's API can be supported, even if they never say "connector".
compatibility: Needs git, gh, Node 22+, network access to the vendor's API docs and API, and a vendor sandbox account the user provides.
metadata:
  author: adobe/aem-translation-connectors
  version: "2.0"
---

# Build a translation connector

A connector is one ES module that lets Experience Workspace (EW) send pages to a translation vendor, check status, and bring the translations back. It does no I/O of its own. It talks to the vendor only through the host, which adds credentials and allows only the hosts the connector lists.

Every connector in this repo has the same structure, the same helpers and the same README sections. Don't improvise. When the vendor forces a difference, record it in the connector README's Mapping table.

Sources of truth, in order:

1. [packages/sdk/README.md](../../../packages/sdk/README.md): the manifest, options, method shapes, statuses, error codes, limits and the conformance suite. Don't restate it. Link to it.
2. This skill: how to build a connector consistently.
3. [connectors/smartling](../../../connectors/smartling): the worked example. Copy its patterns.

Moving a connector from da-nx? Also read [docs/migrating-connectors.md](../../../docs/migrating-connectors.md).

## Working rules

- **Make no assumptions.** Every vendor-dependent decision needs evidence. API behavior needs a live sandbox call. The schema and docs guide what to call, but they don't confirm behavior. Use the docs or the user only for what a live call can't show, such as vendor policy. If nothing answers it, ask. Log each decision and its evidence in the intake report.
- **Read the vendor's API schema first** (OpenAPI, Swagger or Postman, not marketing pages). Confirm endpoints, request and response shapes, and enum values from it. If there's no schema, ask the user for one.
- **A vendor sandbox account is required.** Live API calls are part of every build. Don't start a connector without one, and never design, code or set limits from docs alone.
- **Prove it live.** Probe each endpoint before writing code. Run each connector method against the sandbox before opening the PR. Passing mocks are not evidence. See [references/live-verification.md](references/live-verification.md).
- **Confirm before any write outside the working tree**: pushing, opening PRs, posting comments, or creating anything in a vendor account.
- **Keep credentials out of chat, the repo and fixtures.** The user sets them in their own shell. Redact tokens, keys and customer content in anything you record.
- **Branch:** `feat/<id>-connector` from the latest `origin/main`, unless the user picks another base.

## Workflow

Copy this checklist and tick it as you go:

```
- [ ] 1. Intake and feasibility verdict
- [ ] 2. Map the vendor API to the connector methods
- [ ] 3. Probe the vendor API live (every endpoint, before coding)
- [ ] 4. Present the plan; get a go-ahead
- [ ] 5. Scaffold connectors/<id> from connectors/sample
- [ ] 6. Write the manifest, options and connector in the standard structure
- [ ] 7. Fixtures and tests
- [ ] 8. Validate: lint, tests, every method live
- [ ] 9. Connector README
- [ ] 10. aem.live doc drafts and the PR
```

### 1. Intake and feasibility verdict

Follow [references/intake.md](references/intake.md). Fill in [assets/intake-report.md](assets/intake-report.md). Ask the user, one question at a time:

- Vendor name, API docs link, and a vendor sandbox account. If the user has no account yet, stop here and tell them to get one from the vendor. Don't run the feasibility check from docs alone.
- Whether the vendor translates instantly in the request (`inline`) or keeps a job to check later (`async`).
- Whether human review sits between "translated" and "done".
- Whether vendor guidelines restrict anything, such as connector-initiated cancel.

The verdict is **Go** or **No-go**. On No-go, stop. Tell the user which requirement fails and what the vendor would need to change.

### 2. Map the API to the methods

Fill in the intake report's operation map: for `async` delivery, map `languages`, `submit`, `status`, `fetch`, and the optional `cancel` and `reconcile`. For `inline` delivery, map `languages` and `submit`; `status`, `fetch`, and `reconcile` are optional but not called by the host, and `cancel` is not allowed. In either mode, map `choices` when an option field has `x-choices: true`. Record the vendor endpoints, the ids they return and their states. Where the vendor keeps ids (per file, per language, per job) decides what goes in `state`.

### 3. Probe the vendor API live

Make a real call to every endpoint in the operation map. Record real responses, including deliberate failures, status values, pagination and limits. Note every place the live behavior differs from the docs. If the sandbox credentials don't work, stop and ask the user. Don't continue on docs alone.

### 4. Present the plan

Show the user:

- the verdict
- the `auth.profile` and credentials
- site options and submit options
- the `state` shape
- the vendor state to item status table
- whether `cancel`, `reconcile` and `choices` are supported, and why
- language-code mapping
- risks and open questions

Wait for a go-ahead.

### 5. Scaffold

1. Open an issue for the vendor in this repo. Link the vendor's API docs.
2. Copy `connectors/sample` to `connectors/<id>`. The id is lowercase letters, digits and dashes.
3. Name the package `@adobe/aem-translation-connector-<id>`. It depends only on `@adobe/aem-translation-connector-sdk`. Match its scripts and mocha settings to `connectors/smartling/package.json`.

### 6. Write the connector

Follow [references/connector-structure.md](references/connector-structure.md) exactly: the file layout, the order of sections in `src/connector.js`, the standard helpers (`call`, `mapLimit`, `listPages`), the error mapping, naming, `state`, and the review and versioning rules. It also lists the mistakes reviewers have caught before. Read it before writing `submit`.

### 7. Fixtures and tests

Follow [references/testing.md](references/testing.md). Fixtures are trimmed real responses from step 3. Every connector has `test/conformance.test.js` and `test/connector.test.js`, and covers the required cases listed there.

### 8. Validate

Run from the repo root:

```bash
npm run lint
npm test
```

Then run every method against the sandbox, as described in [references/live-verification.md](references/live-verification.md), and fill in its coverage table. Every method must run live. A method with no live evidence blocks the PR. Only failure paths the sandbox can't trigger, such as a rate limit, may be "unit tests only". When a live result contradicts the code, fix the code and add a test that captures the real behavior.

### 9. Connector README

Write `connectors/<id>/README.md` with the sections in [references/connector-structure.md](references/connector-structure.md#readme). Every vendor-specific choice goes in its Mapping table.

### 10. Docs and PR

Follow [references/docs-and-prs.md](references/docs-and-prs.md). Draft the aem.live doc updates and hand them to the user. Open one PR per connector, with the live coverage table in it.
