# Docs and PRs

## aem.live docs

The public docs for translation live on aem.live. A new or changed connector usually needs updates to these pages:

- `docs/ew/administering/translation-service-connection`: the connector list, its credentials and site options.
- `docs/ew/administering/translation-config`: config keys and submit options.
- `docs/ew/administering/translation-config-samples`: a sample config for the connector.

The site is authored in Experience Workspace at org and site `adobe/aem-website`. It runs on Helix 6, so read and write it with the `aem` skill, not `admin.da.live`.

1. Fetch each page and compare it with the connector's README.
2. Draft the changes: the new rows, sections or sample.
3. Show the drafts to the user. Don't edit or publish aem.live pages yourself unless the user asks. The pages must not describe a connector before it ships.

## Pull request

- One connector per PR.
- Branch `feat/<id>-connector`.
- Title: `feat(<id>): add <Name> connector`. For a later change, use the usual type with the connector id as scope, for example `fix(<id>): ...`.
- Link the connector's issue.
- In the description, include:
  - the feasibility verdict and a link to, or summary of, the intake report
  - the live coverage table from [live-verification.md](live-verification.md)
  - any hand-written fixtures, and the sandbox limit that kept each from being captured
  - known limits and open questions
  - the aem.live doc drafts, or a note that the user has them
- Commits follow Conventional Commits. semantic-release picks the version from them, so never change `version` in `package.json` by hand.
- Confirm with the user before pushing or opening the PR.
