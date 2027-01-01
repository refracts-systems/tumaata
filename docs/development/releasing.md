# Releasing tumaata

> **Status:** Canonical release workflow
>
> **Owns:** product release preparation, the channels of a version, the build of a release, and
> release-record requirements.
>
> **Related documents**
>
> - Product release authority:
>   [`../decisions/0066-adopt-single-product-semver-authority.md`](../decisions/0066-adopt-single-product-semver-authority.md)
> - Channels and the build:
>   [`../decisions/0307-publish-one-version-in-channels-with-its-build.md`](../decisions/0307-publish-one-version-in-channels-with-its-build.md)
> - Capability release governance:
>   [`../decisions/0020-adopt-capability-release-and-runtime-governance.md`](../decisions/archive/0020-adopt-capability-release-and-runtime-governance.md)
> - Commit-message standard: [`./commit-message-guidelines.md`](./commit-message-guidelines.md)
> - Upgrading an installation: [`../operations/upgrading.md`](../operations/upgrading.md)
> - Roadmap index: [`../roadmap/README.md`](../roadmap/README.md)
> - Artifact evidence: [`../operations/release-artifact-evidence.json`](../operations/release-artifact-evidence.json)

## Product version authority

A product version is an annotated Git tag: `vX.Y.Z`, or the same with `-alpha.N`, `-beta.N`, or `-rc.N`. The tag and its
target commit are the identity of the release. Branch names, package versions, dependency versions, migration names, and
capability versions are not. [ADR-0307](../decisions/0307-publish-one-version-in-channels-with-its-build.md) says what
each channel means.

Everything before `1.0.0` is a pre-release, with or without a channel.

## Release status

| Release  | Source target                              | Published         |
| -------- | ------------------------------------------ | ----------------- |
| `v0.1.0` | `7befeb495567e926e32ab85a926c96d20c92ec37` | August 31, 2026   |
| `v0.2.0` | `72d233e006faaadee30a57b194b9752b32f79d68` | August 31, 2026   |
| `v0.3.0` | `8053dc81080826ef56f656d819de650d57180f73` | November 24, 2026 |
| `v0.4.0` | `dc293c018eb757a468edeecc475c007235aa393b` | November 24, 2026 |
| `v0.5.0` | in preparation                             |                   |

The first four are source-only snapshots without a supported upgrade path. From `v0.5.0` on, a release carries a build.

## Release a version

1. **Write the notes** in `.github/release-notes/vX.Y.Z.md`, with the title `# tumaata vX.Y.Z`. The alpha, beta, and candidates
   of that version share the file. Add a few lines to [`CHANGELOG.md`](../../CHANGELOG.md). Merge both to `main`.
2. **Rehearse.** On GitHub, open **Actions**, then **Release tumaata**, then **Run workflow**. Type the version, such as
   `0.5.0-alpha.1`, and leave "publish" off. It checks and builds everything and keeps the archive with the run, but makes no
   tag and no release.
3. **Publish.** Run it again with the same version and "publish" on. It makes the tag on the newest commit of `main` after all
   checks pass, then the release.

| To go from         | Type          | The commit                         |
| ------------------ | ------------- | ---------------------------------- |
| v0.4.0 to alpha    | 0.5.0-alpha.1 | the newest of `main`               |
| alpha to beta      | 0.5.0-beta.1  | the newest of `main`               |
| beta to candidate  | 0.5.0-rc.1    | the newest of `main`               |
| candidate to final | 0.5.0         | that of the last candidate, always |
| a fix afterwards   | 0.5.1         | the newest of `main`               |

The version in
[`product-version.ts`](../../framework/modules/module/src/product-version.ts) has to be the same, without the channel. Raise it with
the notes of the next version.

Pushing an annotated tag by hand starts the same workflow and publishes when the checks pass.

Do not move or reuse a tag. Correct a mistaken release with the next version.

## Fix an older line

A change of tax rules cannot wait for the next version, and a company on the older one should not get new features with it.

1. A new tax rate needs no release. Rates have dates: the company enters the new one with its first day.
2. For a new form or rule, make the branch `release/0.5` from the tag `v0.5.0` the first time it is needed.
3. Merge the fix to `main`, then bring it to the branch, with `product-version.ts` at `0.5.1` and its notes.
4. Run the workflow from that branch with the version `0.5.1`. The branch publishes patches of 0.5 only.

## Deliver a change of existing work

Declare it under `features` in the manifest of its module, so that a company turns it on when it is ready
([ADR-0308](../decisions/0308-turn-changes-on-by-company-and-rehearse-upgrades.md)). Name it in the notes with the day on which it is on for
all. After that day, remove the old way and the declaration.

## What the workflow checks

- The version is well formed, higher than the others of its line, and its commit is on `main`.
- The notes exist, and mention migration, upgrade, and, before 1.0.0, pre-release.
- All the checks of `main` pass on that commit, such as types, boundaries, and tests.
- The archive works outside the repository: it migrates an empty PostgreSQL 19, starts the API, and renders an invoice.

Check a tag that exists, or one that you plan, on your own machine:

```sh
pnpm run release:metadata v0.4.0
RELEASE_PLANNED_TARGET=HEAD pnpm run release:metadata 0.5.0-alpha.1
```

## The build

`tumaata-<version>.tar.gz` holds the API, the workers, the migrator, the migrations of the core and the extensions, the web
application, and the fonts and layout engine for documents. Its `manifest.json` lists every file with its hash, and
`THIRD-PARTY-LICENSES.txt` holds the license texts of the packages, fonts, and crates of others. After a change of the crates of the
document engine, run `node tooling/production/licenses.ts` on a machine with Rust. Anyone can check where the archive was built:

```sh
sha256sum --check tumaata-0.5.0-alpha.1.tar.gz.sha256
gh attestation verify tumaata-0.5.0-alpha.1.tar.gz --repo refracts-systems/tumaata
```

Make and try the same folder on your own machine. Copy it out of the repository first, so that it finds nothing by luck:

```sh
pnpm run production:artifacts
TUMAATA_TEST_BUILD=/path/to/the/copy pnpm run production:try
```

The build grants no production approval. That stays with the gates of the
[production roadmap](../roadmap/production.md).

## Migration and upgrade caveats

A release is not a promise that a database can be upgraded. Before using a release against
data or an existing deployment:

- review the migration graph and required PostgreSQL version;
- rehearse the upgrade on a copy of the data, as [Upgrading](../operations/upgrading.md) says;
- verify package, API, capability, and Process Studio compatibility separately;
- preserve backups and reconciliation evidence for invariant-sensitive data;
- treat missing deployment manifests and documented upgrade automation as a reason to stop rather than infer support.

No automatic compatibility claim follows from any release so far. Migration and upgrade support
must be documented explicitly when it becomes available.

## Release notes requirements

Each notes file should contain:

- a short summary, and who the version is for;
- the changes by module, in words for the people who use it;
- what needs action, such as renamed settings;
- known limits and what was left out on purpose;
- migration and upgrade caveats;
- references to the canonical roadmap or architecture documents where useful.

The notes summarize history; they do not replace architecture documents or capability contracts.
