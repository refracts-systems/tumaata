# ADR-0166: Use SeaweedFS and Cloudflare R2 for Internal Documents

- Status: Accepted
- Date: 2026-12-06
- Implementation: Not built (there is no module for internal documents)
- Amends: ADR-0164 (decision 3, custody of original internal-document files on Cloudflare)
- Compatible with: ADR-0036, ADR-0091, ADR-0103, ADR-0128
- Supersedes: None
- Superseded by: None
- Changes: `docs/deployment/README.md`, `docs/architecture/state-and-consistency.md`,
  `docs/proposals/internal-documents.md`

## Context

A warehouse team needs to distribute the exact revision of a standard operating procedure (SOP)
that its supervisor approved. Self-hosted operators control their storage infrastructure. On the
Cloudflare Workers target, the product owner wants Cloudflare to operate the storage service.
Both targets need the same document identity, review process and recovery guarantees.

## Decision

1. Use **SeaweedFS on self-hosted Docker** and **Cloudflare R2 on Cloudflare Workers** for the
   Internal Documents module. Select the backend at deployment. Use one S3-compatible storage
   adapter behind the module's storage contract, with target-specific handling of revision references.
   Public contracts identify a Tumaata document version.
2. Allow R2 to hold original uploaded bytes for this module. This narrows the rebuildable-files
   restriction in ADR-0164. PostgreSQL remains authoritative for version identity, the private
   object reference, byte length and SHA-256, permissions, reviews, retention, audit and jobs.
   The database commit publishes a verified version. Storage and recovery follow the
   [cross-store consistency rule](../architecture/state-and-consistency.md#internal-document-versions).
3. On SeaweedFS, pin the object key and storage version ID in a versioned bucket. On R2, allocate
   a fresh private key for each candidate revision. The browser can write only to staging. The
   adapter writes the candidate with a create-only PUT (`If-None-Match: *`) and verifies the
   bytes at that key before publication. Every operation on a published version uses its saved
   reference, including downloads, signing and deletion. [R2 S3 API compatibility](https://developers.cloudflare.com/r2/api/s3/api/)
4. The document owner records a review decision for one submitted version. The reviewer needs
   current access and approval rights for its scope and must differ from the submitter. The
   existing Approvals service routes financial requests by amount. Process Studio can invoke the
   document owner's transition when the process engine is activated.
5. Direct downloads use short-lived presigned URLs for classes that permit access until expiry.
   Classes requiring immediate revocation use an endpoint that checks permission on each request.

## Alternatives considered

- **SeaweedFS on both targets.** Operating a separate storage cluster on the Workers target would
  put service maintenance back on the operator. R2 supplies the managed service selected for that host.
- **Keep original files in PostgreSQL.** One backup would cover both metadata and bytes. Object
  storage supports direct browser transfers and lets self-hosted operators manage file capacity
  separately from the ERP database.
- **Keep only the current object at a shared key.** A later upload could change the bytes served
  for an approved version. Each target therefore needs a stable reference to those exact bytes.
- **Extend financial Approvals for the first SOP.** A version-scoped review meets the pilot's need
  without introducing a synthetic amount or changing existing approval policies.

## Consequences and validation

S3 compatibility keeps application-level switching costs low. Moving between providers still
requires copying originals, verifying their digests and updating private references. Self-hosted
operators maintain SeaweedFS. Cloudflare operates R2, and the deployment owner remains responsible
for bucket access, retention and recovery.

The product owner accepted both storage targets and the one-folder pilot. SeaweedFS passed the
synthetic revision, expiry and deletion checks. The R2 design was checked against Cloudflare's
published API. Run the same document-level checks against a live R2 bucket before using it for
real files. Each target needs its own restore rehearsal, including missing originals and previously
purged versions. [Pilot evidence](../proposals/internal-documents.md#feasibility-tests) ·
[Deployment targets](../deployment/README.md#deployment-targets)

## Implementation status

Compared with the code on 2026-12-25.

- [ ] The module, its storage adapter for SeaweedFS and R2, and its reviews
