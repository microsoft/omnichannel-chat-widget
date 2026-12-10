# Releasing the npm packages

This repository contains two independent npm packages:

| Package | Official tag | Official npm tag | GitHub Release |
| --- | --- | --- | --- |
| `@microsoft/omnichannel-chat-components` | `c-v<version>` | `latest` | Yes, starting with `c-v1.2.0` |
| `@microsoft/omnichannel-chat-widget` | `w-v<version>` | `latest` | Yes, starting with `w-v2.0.0` |

The `.github/workflows/npm-release.yml` workflow uses npm trusted publishing. It does not use an npm token.

## Publishing behavior

| Event | Package | Version | npm tag |
| --- | --- | --- | --- |
| Push to `main` | Both packages | `<base>-main.<run>.g<sha7>` | `next` |
| Push of `c-v<version>` | Chat Components | Exact package version | `latest` |
| Push of `w-v<version>` | Chat Widget | Exact package version | `latest` |
| Push to `hotfix/**` | Chat Widget | Version in `package.json` | `hotfix` |

Main prereleases do not move `latest`. Existing npm dist-tag pointers remain unchanged until the next publish for that tag.

A push to `main` or `hotfix/**` builds and publishes. Official tags also install from the lockfile and run the package tests.

The build jobs have read-only permissions and no persisted checkout credentials. Dependency installation and packing disable lifecycle scripts.
This setting also skips the install scripts of dependencies (`core-js`, `swiper`, `protobufjs`, `playwright`, `puppeteer`, `leveldown`, `sharp`). The package build uses ESLint, Babel and `tsc` only, and the `release-package-pr.yml` check builds both packages with the same setting. After the first main publish to `next`, make sure that both build jobs passed and that the published packages import.
Separate jobs receive OIDC permission and publish the prebuilt tarballs with `--ignore-scripts`. These jobs do not check out or build repository code.
The npm trusted-publisher workflow remains `npm-release.yml`.
Packing and publishing use npm `11.12.1`. The pack tests exercise this version because npm 10 can run `prepare` despite `--ignore-scripts`.

Main releases use the workflow run number before the commit suffix for SemVer order.
The workflow serializes runs for each ref. Before a `next` publish, it reads the current main commit and the registry's `next` run number.
An outdated head or an equal or newer registry run skips the publish.
Registry or GitHub query failures stop the job.
Only the main-push publish of this workflow sets `next`. The guard reads the run number from the `-main.<run>.g<sha7>` format. If `next` points to a version in another format, the guard ignores that version and does not hold back a newer run. Do not set `next` by hand.

Only stable `c-v*` and `w-v*` tags create GitHub Releases. Main and hotfix publishes do not create GitHub Releases or tags, because the repository tag ruleset blocks new `c-v*` and `w-v*` tags from workflows.
Manual runs support main, Chat Widget hotfix branches, and matching stable tags. Other refs fail before dependency installation.
The manual package choice remains Chat Widget only. A main run also publishes Chat Components, as before.

Official stable `c-v*` and `w-v*` tags start only `.github/workflows/npm-release.yml`. Prerelease tags do not start it.
Do not add a second tag workflow for either package.

Stable tags must match the package version, without a prerelease suffix or build metadata.
The matching package section in `CHANGE_LOG.md` must contain visible release notes. Comments, headings, and empty markup do not count.
The build job extracts these notes before dependency installation and stores them with the tarball.

The `release-package-pr.yml` workflow runs metadata tests, builds both main prerelease packages, and checks their packed versions and module entries.
It has read-only permissions and does not publish. Run the metadata tests locally with `node --test .github/scripts/prepare-release.test.cjs`.

Do not use `workflow_dispatch` or `npm publish` for an official release.

## Official Chat Components release

Use this procedure for `@microsoft/omnichannel-chat-components`.

### 1. Prepare the release pull request

1. Create a branch from the current `main` branch.
2. Set `chat-components/package.json` to the stable release version.
3. Do not use a version that contains a prerelease suffix.
4. Add an empty `## [Unreleased]` section under `# Chat-Components` in `CHANGE_LOG.md`.
5. Change the prior component `Unreleased` section to `## [<version>] - YYYY-MM-DD`.
6. Use no more than one `Added`, `Changed`, `Fixed`, or `Security` section.
7. Update `chat-components/README.md` and the release information in the root `README.md`.
8. Add the official version to the root README support table. Use the tag date as the release date. Set the end of support to 12 months later.
9. Update this document when the release process changes.

Make sure that the version does not exist on npm:

```bash
VERSION="1.2.0"
npm view "@microsoft/omnichannel-chat-components@$VERSION" version
```

An npm `E404` response means that the version is available. Any returned version is already published and cannot be reused.

Run these commands from `chat-components`:

```bash
yarn install --frozen-lockfile
yarn build
yarn test:unit
yarn test:cjs
yarn build-storybook
yarn test:visual --forceExit
```

Open a pull request against `main`. Do not create the release tag before the pull request merges.

### 2. Review the merged commit

After the pull request merges, get its merge commit:

```bash
git fetch upstream main
git log upstream/main --oneline -n 10
git show "replace-with-full-merge-commit-sha"
```

Make sure that the merge commit contains the approved version, changelog, workflow, and documentation.

### 3. Create the official tag

Create an annotated tag on the exact merge commit:

```bash
VERSION="1.2.0"
MERGE_COMMIT="replace-with-full-merge-commit-sha"
git tag -a "c-v$VERSION" "$MERGE_COMMIT" -m "Release chat-components $VERSION"
git push upstream "c-v$VERSION"
```

Do not tag the moving `main` branch name. Do not create a lightweight tag.

The workflow rejects these tags:

- A tag that does not equal `c-v${chat-components/package.json version}`.
- A tag for a package version that contains `-` or `+`.
- A tag without visible release notes in the matching package section.
- A tag from a fork.

### 4. Workflow result

The tag starts the `build-chat-components` job. This read-only job performs these actions:

1. Checks the tag and extracts the release notes.
2. Installs the locked dependencies with lifecycle scripts disabled.
3. Builds the package.
4. Runs the unit and CommonJS package tests.
5. Runs `npx --yes npm@11.12.1 pack --ignore-scripts --json` one time.
6. Checks the tarball version and module entries.
7. Stores the exact tarball and notes as a workflow artifact.

The `publish-chat-components` job downloads that artifact without a checkout.
It publishes the tarball to npm with provenance and lifecycle scripts disabled. It sets the npm tag to `latest`.

After npm succeeds, the `create-chat-components-github-release` job performs these actions:

1. Downloads the same tarball artifact.
2. Reads the notes that the build job extracted from the matching version under `# Chat-Components`.
3. Creates the GitHub Release for the `c-v<version>` tag.
4. Attaches the exact npm tarball to the GitHub Release.

### 5. Make sure that the release is correct

Run these commands:

```bash
VERSION="1.2.0"
npm view "@microsoft/omnichannel-chat-components@$VERSION" version
npm view @microsoft/omnichannel-chat-components dist-tags --json
npm view "@microsoft/omnichannel-chat-components@$VERSION" dist.integrity
gh release view "c-v$VERSION" --repo microsoft/omnichannel-chat-widget
```

Download both copies of the package:

```bash
VERSION="1.2.0"
mkdir -p verification/github verification/npm
gh release download "c-v$VERSION" --repo microsoft/omnichannel-chat-widget --dir verification/github
npm pack "@microsoft/omnichannel-chat-components@$VERSION" --pack-destination verification/npm
sha256sum verification/github/*.tgz verification/npm/*.tgz
```

The two SHA-256 values must match. The npm package page must also show the provenance statement.

Remove the `verification` directory after the comparison.

## Official Chat Widget release

Use this procedure for `@microsoft/omnichannel-chat-widget`.

If a release pull request already exists, do not create a second version or changelog change. Add only nonconflicting automation changes.

### 1. Prepare the release pull request

1. Create a branch from the current `main` branch.
2. Set `chat-widget/package.json` to the stable release version.
3. Do not use a version that contains a prerelease suffix.
4. Add an empty `## [Unreleased]` section under `# Chat-Widget` in `CHANGE_LOG.md`.
5. Change the prior widget `Unreleased` section to `## [<version>] - YYYY-MM-DD`.
6. Use no more than one `Added`, `Changed`, `Fixed`, or `Security` section.
7. Update `chat-widget/README.md` and the release information in the root `README.md`.
8. Add the official version to the root README support table. Use the tag date as the release date. Set the end of support to 12 months later.
9. Update migration documentation for every breaking release.

Make sure that the version does not exist on npm:

```bash
VERSION="2.0.0"
npm view "@microsoft/omnichannel-chat-widget@$VERSION" version
```

Run the commands that the pull-request workflow defines. At minimum, run these commands from `chat-widget`:

```bash
yarn install --frozen-lockfile
yarn build
yarn test:unit
if node -e 'process.exit(require("./package.json").scripts["test:cjs"] ? 0 : 1)'; then
  yarn test:cjs
fi
yarn build-storybook
yarn test:visual --forceExit
```

Open a pull request against `main`. Do not create the release tag before the pull request merges.

### 2. Create the official tag

After merge, review the exact merge commit. Then create an annotated tag on that commit:

```bash
VERSION="2.0.0"
MERGE_COMMIT="replace-with-full-merge-commit-sha"
git tag -a "w-v$VERSION" "$MERGE_COMMIT" -m "Release chat-widget $VERSION"
git push upstream "w-v$VERSION"
```

The workflow rejects a mismatched tag, a prerelease version, build metadata, or missing visible release notes.

### 3. Workflow result

The read-only `build-chat-widget` job checks the tag and release notes, builds and tests the package, and packs one tarball.
It checks the tarball version and module entries. It stores the tarball and notes as an artifact.

The checkout-free `publish-chat-widget` job downloads the artifact and publishes the tarball to `latest` with provenance and lifecycle scripts disabled.

The `create-chat-widget-github-release` job downloads the same tarball and the notes from the matching `# Chat-Widget` changelog section.

The job creates the GitHub Release and attaches the npm tarball.

### 4. Make sure that the release is correct

Run these commands:

```bash
VERSION="2.0.0"
npm view "@microsoft/omnichannel-chat-widget@$VERSION" version
npm view @microsoft/omnichannel-chat-widget dist-tags --json
npm view "@microsoft/omnichannel-chat-widget@$VERSION" dist.integrity
gh release view "w-v$VERSION" --repo microsoft/omnichannel-chat-widget
```

Download both copies of the package:

```bash
VERSION="2.0.0"
mkdir -p verification/github verification/npm
gh release download "w-v$VERSION" --repo microsoft/omnichannel-chat-widget --dir verification/github
npm pack "@microsoft/omnichannel-chat-widget@$VERSION" --pack-destination verification/npm
sha256sum verification/github/*.tgz verification/npm/*.tgz
```

The two SHA-256 values must match. Remove the `verification` directory after the comparison.

## Failure recovery

If a test or build fails, correct the error in a new pull request. Then create a new tag after that pull request merges.

If npm succeeds and the GitHub Release fails, rerun only the failed jobs. The rerun uses the stored tarball.

If npm contains the version, do not publish it again. Increment the package version and prepare a new release.

Do not force-move an official tag. Ask the repository owners before you delete an invalid remote tag.

## Instructions for release agents

Use this file as the source for the release procedure. Read the workflow and package files before you change them.

Prepare the release through a pull request. Do not create or push the official tag until the pull request merges.

If another release pull request exists, do not duplicate its package version, changelog, or migration changes.

After merge, stop before the tag push unless the requester explicitly authorizes the release.

Never use a manual npm publish as a substitute for the official tag workflow.
