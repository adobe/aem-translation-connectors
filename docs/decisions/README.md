# Decision records

Short records of design decisions, made while moving the translation connectors from da-nx (`nx/blocks/loc/connectors/`) to this repo. Read them before you migrate a connector or change the SDK contract.

Each record says what was decided, why, and what it means for later work. To change a decision, add a new record that replaces the old one. Don't rewrite the old one.

| # | Decision | Status |
|---|---|---|
| [0001](0001-token-exchange-mapping.md) | Describe custom sign-in requests in the manifest | Accepted |
| [0002](0002-multipart-helper.md) | Build multipart bodies with an SDK helper | Accepted |
| [0003](0003-direct-vendor-egress.md) | Call vendor APIs directly, not through a proxy | Accepted |
| [0004](0004-site-input.md) | Pass the calling site to every method | Accepted |
| [0005](0005-option-overrides.md) | Let submit options override site options | Accepted |
| [0006](0006-submit-across-calls.md) | Spread one submission across many submit calls | Accepted |
| [0007](0007-hand-written-fixtures.md) | Write fixtures by hand from the vendor's API spec | Accepted |
| [0008](0008-smartling-mapping.md) | How Smartling maps to the contract | Accepted |
| [open-questions](open-questions.md) | Questions for the host and gateway teams | Open |
