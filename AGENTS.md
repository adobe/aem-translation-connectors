# AGENTS.md

This repo holds the AEM translation connector SDK (`packages/sdk`) and one folder per vendor connector (`connectors/<id>`).

- To add, change, port or review a connector, use the [build-translation-connector skill](.agents/skills/build-translation-connector/SKILL.md).
- The contract (manifest, methods, statuses, error codes, limits, test tools) is in the [SDK README](packages/sdk/README.md).
- To move a connector from da-nx, also read [docs/migrating-connectors.md](docs/migrating-connectors.md).
- `connectors/smartling` is the worked example.

## Commands

Run from the repo root:

```bash
npm install
npm run lint
npm run build
npm test
```

## Rules

- Commits and PR titles use Conventional Commits, with the connector id or `sdk` as the scope. See [CONTRIBUTING.md](CONTRIBUTING.md).
- semantic-release sets versions and writes the release notes. Never change `version` in a `package.json` by hand. See [Releases](CONTRIBUTING.md#releases).
- Keep credentials and customer content out of the repo, including test fixtures.
