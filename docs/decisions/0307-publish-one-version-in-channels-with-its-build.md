# ADR-0307: Publish One Version in Channels with Its Build

- Status: Accepted
- Implementation: Implemented
- Date: 2027-01-01
- Amends: ADR-0066 (versions with a channel, notes shared by the channels of one version, and the build that a release carries)
- Compatible with: ADR-0136, ADR-0164, ADR-0285
- Supersedes: None
- Superseded by: None
- Changes: `docs/development/releasing.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - How to release: [`../development/releasing.md`](../development/releasing.md)
> - The version authority: [`./0066-adopt-single-product-semver-authority.md`](./0066-adopt-single-product-semver-authority.md)
> - What makes a module an extension: [`./0285-place-a-module-by-what-the-core-needs.md`](./0285-place-a-module-by-what-the-core-needs.md)
> - Production gates: [`../roadmap/production.md`](../roadmap/production.md)

## Context

ADR-0066 knows one kind of version, `vX.Y.Z`, and publishes source only. The owner wants to release alpha, beta, and other
versions, and asked how a modular ERP should be released for enterprises. Published versions cannot be taken back, so the
rule has to be right before the first one.

Large ERPs give the whole product one release and let the customer choose when a feature starts: Oracle delivers features
turned off with a date on which they turn on, and Dynamics 365 applies an update to a test environment before production.

## Decision

1. **The core and the extensions of this repository share one version.** They are tested together, so there is one
   combination to support. What is modular is which module a company uses, not its number.

2. **A version goes through up to four channels:** `vX.Y.Z-alpha.N`, `-beta.N`, `-rc.N`, and `vX.Y.Z`.

   | Channel | Says                                         | May still change       |
   | ------- | -------------------------------------------- | ---------------------- |
   | alpha   | try the features that are there              | everything             |
   | beta    | the features of this version are complete    | details and faults     |
   | rc      | this becomes the version if nothing is found | only what blocks it    |
   | final   | the last candidate, unchanged                | nothing; patch instead |

   A small version may skip channels. A version never steps back: no alpha follows a beta of the same version.

3. **A final version is on the commit of its last release candidate.** What was tested is what is published.

4. **Everything before 1.0.0 is marked as a pre-release.** 1.0.0 is refused until the approved production profile is in the repository.

5. **The channels of one version share its notes,** grouped by module, so that a person reads only about their own work.

6. **A release carries its build.** The archive is unpacked and tried before it is published, has a checksum, and has a signed
   statement of the commit and workflow that made it. It is for evaluation until the production gates pass.

7. **One workflow publishes.** It rehearses by default, runs every check of `main` on the same commit, and makes the tag last. A tag
   that is pushed by hand goes through the same checks.

8. **An extension from someone else has its own version** and names the range of tumaata versions it works with. The migrator refuses a
   combination outside that range before it touches the database. The source says which version it becomes, and a tag must agree.

9. **An older line gets fixes from its own branch,** `release/X.Y`, and only patches of that line. So a company that stays on 0.5 gets a
   change of tax rules without the features of 0.6. A new rate needs no release at all: rates have dates, and a company enters them.

10. **No support period is promised before 1.0.0.** Then one is chosen that the maintainers can keep, and it is written in `SECURITY.md`.

## Alternatives Considered

- **A version for each module.** Fifteen core modules and four extensions give more combinations than can be tested, and one
  order touches several of them.
- **Versions by date,** such as `2027.1`. They say when, but not whether an upgrade breaks something.
- **A `next` branch for each channel.** A second line of code to keep in step. Channels are names for commits on `main`.
- **Notes written from commit messages.** They are for developers. Almost a thousand commits say less than a page by module.

## Consequences

- A fault in one module makes a new version of everything. A change of tax law is a patch version and need not wait.
- A fix for an older line is made twice: on `main`, and on the branch of the line.

## Validation

`tests/architecture/release-version.test.ts` covers the order of versions. `tests/production/build.postgres.test.ts` migrates
an empty database and starts the API from the unpacked archive, and the invoice test expects the same bytes from its renderer. The tests of the module manifest cover the range of an extension.
