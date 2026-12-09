# Open questions

Questions found while moving Smartling. Each one needs an answer from the host or gateway team, or a check against the vendor. Move an item into a decision record once it's answered.

## Host and gateway

- Does the gateway implement the `token-exchange` mapping in [0001](0001-token-exchange-mapping.md)? Smartling can't sign in without it.
- Does the host always set `site` on every call ([0004](0004-site-input.md))? Issue #1 doesn't list `site` as an input. Can it join contract v1, or does it need `contract: 2`?
- Will the gateway accept the `tokenRequest`, `tokenResponse`, and `refresh` fields as the `token-exchange` profile params ([0001](0001-token-exchange-mapping.md))? Issue #1 doesn't define them.
- Does the host pass the previous `state` to each later `submit` call for the same submission ([0006](0006-submit-across-calls.md))?
- How does the host retry a `submit` call that failed partway? Smartling won't start a batch until every file is uploaded.
- After `reconcile`, does the host call `submit` again to upload the files?
- Is an html item's `path` the same for every language? The Smartling file URI assumes it is.
- Can the SDK load choices from the vendor for an option, such as Smartling projects and workflows? Authors type ids for now.

## Smartling

- Check the hand-written fixtures against the live API.
- Is a workflow that doesn't cover a target best reported as `unsupported-language`?
- Is 5 MB right for `maxBatchBytes`?
- Is "Cancelled in Experience Workspace" a good job cancel reason?
