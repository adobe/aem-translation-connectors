# Contributing to AEM Translation Connectors

This project welcomes contributions from everyone who finds it useful or lacking.

## Code of Conduct

This project follows the Adobe [code of conduct](CODE_OF_CONDUCT.md). By taking part, you agree to follow it. Report unacceptable behavior to Grp-opensourceoffice@adobe.com.

## Contributor License Agreement

All third-party contributions need a signed contributor license agreement. It gives Adobe permission to redistribute your contribution. [Sign the Adobe CLA](https://opensource.adobe.com/cla.html). You only sign it once.

## Before you contribute

- Make sure a GitHub issue exists for the change.
- Check for open pull requests that overlap with your change.

## How to contribute

1. Fork the repository.
2. Make your changes on a branch in your fork.
3. Open a pull request from that branch.

In the pull request:

- Link the related issue.
- Say what the change does and what it can break.
- Follow the [pull request template](.github/pull_request_template.md).

## Code style

ESLint enforces the style, including the Apache license header in each source file. Run `npm run lint` before you push. CI runs the same check on every pull request. `npx eslint . --fix` fixes some problems for you.

## Commit messages

Use [conventional commits](https://www.conventionalcommits.org/): `<type>(<scope>): <subject>`. The release tooling reads them to pick the next version and to write release notes. Use the connector id as the scope, for example `fix(deepl): map 456 to rate-limited`.

The repo merges with squash. The PR title becomes the commit on `main`, so it must follow the same format.

## Releases

Each package releases on its own when a merge to `main` changes files in its folder. The `Release` job runs semantic-release in each workspace, the SDK first. For each package with a releasable commit, it:

1. picks the version from the commit types;
2. pushes a tag `<package-name>-v<version>`, for example `@adobe/aem-translation-connector-smartling-v1.2.0`;
3. builds and publishes the package to npm with provenance;
4. creates a GitHub release with the notes.

The `version` in each `package.json` stays as it is in Git. npm and the tags hold the released versions. `connectors/sample` is private and never releases.

A connector bundle includes the SDK code it uses. An SDK release does not release the connectors. A connector picks up an SDK fix in its next release.

If a release fails after the tag is pushed, check npm before you change anything. A rerun skips a version that already has a tag. If npm doesn't have the version, a maintainer publishes the tagged commit by hand.

A new `@adobe` package goes to npm staged publishing on its first publish. npm shows the placeholder `0.0.0-stage` until a package maintainer approves the version on npmjs.com.

## Connector changes

To add or change a connector, follow the [build-translation-connector skill](.agents/skills/build-translation-connector/SKILL.md). It covers the steps, the review rules, and the versioning rules. People and coding agents both use it.
