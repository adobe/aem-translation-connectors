# Connector intake: <Vendor>

- Date: <YYYY-MM-DD>
- Requested by: <name>
- API docs: <url>
- Schema (OpenAPI, Swagger or Postman): <url, or "none found">
- Sandbox account: <account or project used, and how the user sets credentials. Required: don't start intake without one>

## 1. aem.live requirements

Source: https://www.aem.live/docs/ew/administering/translation-service-connection, "Connector requests". One row per requirement, copied fresh at intake time.

| Requirement (as written on the page) | Pass / Fail / Unknown | Evidence (link, quote or live call) |
|---|---|---|
| | | |

## 2. Operation map

| Method | Vendor endpoints | Ids returned | Notes |
|---|---|---|---|
| `languages` | | | |
| `submit`: create job | | | name rules and limits: |
| `submit`: upload files | | | name, size and count limits: |
| `submit`: start or authorize | | | readiness state to wait for: |
| `status` | | | per file or per job; paging params: |
| `fetch` | | | |
| `reconcile` (optional) | | | where the `submissionKey` is stored: |
| `cancel` (optional) | | | allowed by vendor guidelines? sync or async? |
| `choices` (optional) | | | paging params: |

## 3. Vendor state to item status

Item statuses come from the [SDK README](../../../../packages/sdk/README.md#module).

| Vendor state | Item status |
|---|---|
| | |

- What "done" means (translated, reviewed, approved or delivered):
- Required custom fields or metadata:

## 4. Decision log and live probe results

Every vendor-dependent decision needs evidence. API behavior needs a live call. Use the docs or the user's answer only for what a live call can't show, such as vendor policy. No row may rest on an assumption.

| Decision | Choice | Evidence (call and response, doc link, or user answer) | Differs from docs? |
|---|---|---|---|
| | | | |

## 5. Plan

- Verdict: Go / No-go
- `auth.profile` and credentials:
- `egressHosts`:
- Site options:
- Submit options and `choices`:
- `state` shape:
- `capabilities` (`cancel`, `maxBatchItems`, `maxBatchBytes`):
- `reconcile`: yes or no (how)
- `cancel`: yes or no (why)
- Language-code mapping:
- Risks and open questions:
