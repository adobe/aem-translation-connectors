# AEM Translation Connectors

Connectors that send AEM content to translation vendors and bring the translations back.

Each connector is a single ES module that implements the connector contract. The connector does no I/O of its own. It talks to the vendor only through the host, which adds credentials and enforces the allowed hosts.

## Layout

- `packages/sdk`: the contract, the connector build, a fake host for tests, and the conformance suite. See its [README](packages/sdk/README.md) to write a connector.
- `connectors/{id}`: one folder per connector. [`connectors/sample`](connectors/sample) is the example to copy.
- `.agents/skills/build-translation-connector`: the [skill](.agents/skills/build-translation-connector/SKILL.md) for building a connector, with the structure, review and versioning rules.
- `docs`: the guide to [migrate a connector from da-nx](docs/migrating-connectors.md).

## Development

```bash
npm install
npm run lint
npm run build
npm test
```

`npm run dev -w packages/sdk` builds the connectors on change and serves them to a local translation gateway. See [Local development with the gateway](packages/sdk/README.md#local-development-with-the-gateway).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Apache-2.0. See [LICENSE.txt](LICENSE.txt).
