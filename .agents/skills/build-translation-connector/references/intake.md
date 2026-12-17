# Intake and feasibility

Decide whether the vendor can be supported before writing any code. Record the result in [../assets/intake-report.md](../assets/intake-report.md).

## Requirements

The source is https://www.aem.live/docs/ew/administering/translation-service-connection, section "Connector requests". Fetch it fresh for every intake. Don't copy its requirements into this skill, the intake report template or a PR.

1. Read the "Connector requests" section.
2. List each requirement, as written there, in the intake report's requirements table.
3. Mark each one Pass, Fail or Unknown, with evidence (a doc link, a quote or a live call).
4. Any Fail means No-go. Resolve every Unknown before step 4 of the workflow.

Notes for judging evidence. They add context for this repo and don't restate the page:

- Per-tenant or regional API hosts are fine. Take the host as a site option and allow it with a `*.` wildcard in `egressHosts`.
- CORS doesn't matter. The host makes every vendor call.
- The vendor's credentials must fit one of the SDK's `auth.profile` values (see the [SDK README](../../../../packages/sdk/README.md#manifest)). If none fits, say so in the report. It needs an SDK or gateway change first, so open an issue.
- Vendor-specific language codes need a mapping. Prefer the vendor's live list of supported languages over a hard-coded table.
- Content must round-trip unchanged outside the translated text, including `translate="no"` markup.

## Operations the API must support

| Operation | Method | Required |
|---|---|---|
| List supported target languages | `languages` | Yes |
| Create a job with a title, a source language and target languages | `submit` | Yes |
| Upload HTML files, each with a name or path, and get an id per file | `submit` | Yes |
| Start or authorize the job | `submit` | Yes |
| Read status per target language and per file | `status` | Yes |
| Download each translated file as HTML | `fetch` | Yes |
| Find a job by a caller-supplied reference | `reconcile` | Optional, strongly preferred |
| Cancel a job or one language | `cancel` | Optional |
| List projects, workflows or templates | `choices` | Optional |

If a required operation is missing, ask whether the vendor can add it or has a documented workaround. If the workaround means guessing (matching by file name, polling something that only correlates), the verdict is No-go.

Every connector uses one of two delivery modes. Decide which one before you map operations:

- **`async`, the default.** The vendor returns a job or document id, and later requests use it to check status and download the result. The connector needs every required operation in the table above. Most TMS vendors, such as Smartling, are `async`.
- **`inline`, the exception.** The response to the translate request contains the translated text, and the vendor returns no job or document id to check later. Machine translation APIs work this way. Such a vendor has no create-job, upload, status or download operation. It needs only "List supported target languages" and a translate request that accepts HTML and returns translated HTML. `submit` returns the translations. See [connector-structure.md](connector-structure.md#inline-connectors).

If the vendor doesn't clearly fit `inline`, it is `async`.

Without `reconcile`, a retried `submit` can start a duplicate, billable job. If the vendor can store a reference (a job name, a reference number, a custom field), use it to hold the `submissionKey`.

## Questions the API docs usually don't answer

Test these in the sandbox. Ask the user only what a live call can't show, such as vendor guidelines:

- Does the response to the translate request contain a job or document id that later requests use to check status and download the result (`async`, the default), or the translated text itself (`inline`)?
- What does the vendor call "translated", "reviewed", "approved" and "delivered"? Which one means the download is final?
- Is status per language, per file or per job? Are finished items reported forever?
- Is upload synchronous? Is there a "ready" or "processed" state to wait for before starting the job?
- Is there a limit on files per job, file size, or name length? Which characters are allowed in names?
- Are there required custom fields or metadata? These become site or submit options.
- Does the vendor allow connector-initiated cancel or delete?
- Are there vendor developer guidelines or a certification process? Follow them.
- Are there separate sandbox and production hosts?

## Verdict

- **Go**: every requirement passes and every required operation exists.
- **No-go**: list each failing requirement and what the vendor would have to change.
