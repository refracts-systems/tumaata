# Tumaata Internal Documents

> **Accepted on 6 December 2026.** The pilot covers one team's folder of standard operating procedures (SOPs). Self-hosted Docker uses SeaweedFS. Cloudflare Workers uses R2. [ADR-0166](../decisions/0166-evaluate-versioned-storage-for-internal-documents.md)
>
> **Related documents** · [ERP module boundaries](../decisions/0091-adopt-framework-and-flagship-erp.md) · [Authorization](../architecture/authorization.md) · [State and consistency](../architecture/state-and-consistency.md#internal-document-versions) · [Search architecture](../architecture/search-architecture.md)

A warehouse employee uploads a revised receiving procedure. A supervisor comments on that revision and approves it. Branch staff can find the approved copy while the next draft is under review. An external recipient can verify that an exported copy contains the exact bytes the organization signed.

## Storage by deployment target

| Aspect | SeaweedFS on self-hosted Docker | Cloudflare R2 on Workers |
| --- | --- | --- |
| Service type | Object storage on the operator's infrastructure | Managed object storage |
| API | S3-compatible | S3-compatible |
| Egress fees | Depend on the operator's network and hosting plan | Direct R2 egress is free. Storage and request charges can apply, as can retrieval charges for Infrequent Access. |
| Maintenance | The operator runs, patches and backs up the cluster. | Cloudflare runs the storage service. The deployment owner manages access, retention and recovery. |
| Vendor lock-in | Low at the API level. Export must preserve the exact SeaweedFS revision. | Low at the API level. Moving data requires copying and verifying each revision and remapping its object key. |

The application refers to a Tumaata version ID on either target. Provider-specific references stay inside the storage adapter and persistence layer. [SeaweedFS](https://github.com/seaweedfs/seaweedfs) · [R2 S3 compatibility](https://developers.cloudflare.com/r2/api/s3/api/) · [R2 pricing](https://developers.cloudflare.com/r2/pricing/)

## Components and priorities

| Priority | Component | Role |
| --- | --- | --- |
| Required | SeaweedFS or R2, selected by deployment | Store original files and derivatives. Browsers transfer files using short-lived URLs scoped to one operation and object. |
| Required | PostgreSQL and Tumaata authorization | Own folders, names, classification, versions, integrity metadata, links, sharing, comments, status and audit. Check read, share, review and export permissions. |
| Recommended | Tesseract and OCRmyPDF | Recognize text on scanned PDF pages. Keep the text and searchable PDF as derivatives of the source version. [OCRmyPDF](https://ocrmypdf.readthedocs.io/en/latest/introduction.html) |
| Recommended | PostgreSQL full-text search (FTS) | Search permitted titles and text, with folder, name and status filters. See [search by deployment model](../architecture/search-architecture.md#search-by-deployment-model). |
| Recommended | Minisign 2 | Sign final files and external exports. Recipients verify a detached signature with a trusted public key. [Minisign 2](https://github.com/jedisct1/minisign/releases/tag/2.0.0) |
| Optional | age | Encrypt highly confidential files for named recipients before upload. [age](https://github.com/FiloSottile/age) |
| Native | Version review, followed by Process Studio integration | The module owns the review decision. Process Studio can coordinate work across modules after engine activation. [Process Studio status](../architecture/architecture-spec-v4.md#process-studio-contract) |

## User workflow

1. **Upload.** The employee chooses a folder and classification. Tumaata checks permission, records an upload session in PostgreSQL and issues a short-lived PUT URL. Highly confidential files are encrypted on the client before upload.
2. **Publish a version.** On SeaweedFS, the adapter captures the exact uploaded object revision. On R2, it promotes the staged bytes to a fresh private key using a create-only write. Tumaata verifies the stored bytes' length and SHA-256, checks current permission and session state, and commits the version, audit entry and follow-up work together. If the response is lost, a retry for the same input returns the committed version. Conflicting input for that session is rejected. Cleanup removes only abandoned objects.
3. **Find and share.** Staff share internal links and comment on individual versions. Text extraction handles digital PDFs, and a background worker retries OCR for scanned pages. Word files and age-encrypted files remain discoverable through permitted metadata. Tumaata checks current access before returning titles, snippets, comments or download URLs.
4. **Review.** Versions move through `draft → review → approved → archived`. The reviewer needs read and approval rights on the folder and version. The submitter cannot approve their own submission. The decision and audit entry commit together while the version is under review. Rejection records a reason. Editing the content creates a fresh draft with its own review.
5. **Distribute.** Minisign signs the exact bytes the recipient will receive. For age-encrypted exports, it signs the ciphertext so the recipient can verify it before decryption. The distribution record links the version, checksum and signing key identity. The review history identifies the human approver.
6. **Archive and purge.** The archive preserves version and decision history. When the tenant's retention policy permits destruction, Tumaata closes access and records the deletion job together. The worker deletes the exact SeaweedFS version or R2 revision key, its OCR output and search entries, then verifies the result and records it.

An internal sharing link rechecks permission before issuing a presigned GET. A recipient who already holds a storage URL can start a download until it expires. Classes requiring immediate revocation go through an endpoint that checks access on each request. A downloaded copy remains with its recipient. [Presigned URL behavior](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html) · [R2 presigned URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)

## Ownership and scope

Internal Documents owns team files and their version history. The existing ERP Documents service reads sales and purchasing transaction chains from their owners. An order attachment refers to a specific file version through a public contract. Opening it from the order requires access to both the order and the file. The issuing domain owns the ERP transaction and its issued documents. [Documents contract](../../erp/modules/documents/mod.ts) · [ERP document ownership](../decisions/0036-define-p2-document-and-financial-baseline.md)

The pilot covers direct browser upload and download, folders, scoped internal sharing, version comments and review. Two-way desktop synchronization, real-time co-editing with OnlyOffice, a separate DMS such as Nextcloud and blanket age encryption are outside the initial scope.

## Feasibility tests

The following checks were performed on 6 December 2026 with synthetic files and disposable keys.

| Check | Evidence |
| --- | --- |
| SeaweedFS upload, download and expiry | On SeaweedFS 4.56 with bucket versioning enabled, the same presigned PUT uploaded A and then B. The two uploads returned different version IDs. A GET pinned to A returned its original SHA-256, while a GET by key returned B. A GET started after URL expiry returned HTTP 403. |
| SeaweedFS retention | Deleting the key created a delete marker. A remained readable by version ID. Deleting that exact version made GET A return HTTP 404 while B remained readable by its own ID. |
| Existing approval and access contracts | The public approval schema rejected a request without an amount and accepted a control with an amount. Three repository tests passed for the Approvals API, tiered approvals and tenant- and permission-scoped ERP document lookup. [Approval contract](../../framework/modules/approvals/src/contract.ts) · [Tiered approval test](../../tests/chains/tiered-approvals.postgres.test.ts) · [Documents lookup test](../../erp/modules/documents/tests/lookup.postgres.test.ts) |
| OCR and search | OCRmyPDF 17.15.1 and Tesseract 5.5.2 with the English model recognized an Indonesian warehouse-receiving phrase in a synthetic image-only PDF. The original checksum stayed the same. Separately, PostgreSQL 19rc1 FTS with the `simple` configuration matched the receiving phrase and excluded an unrelated supplier-contract query. Accuracy on real Indonesian scans still needs measurement. |
| Encryption and signing | age 1.4.0 encrypted the test file. Minisign 2.0.0 verified the ciphertext before decryption, and decryption restored the original bytes. Changing one byte caused signature verification to fail. |

The same FTS phrase check passed on PostgreSQL 19.0 GA in a separate disposable database.

**R2 validation is pending.** Cloudflare documents atomic create-only PUTs. Against a live R2 bucket, verify that a second write to an occupied revision key fails with HTTP 412, publishing B leaves A readable with its original digest, a presigned GET expires, and purging A preserves B. These are the Cloudflare target's acceptance checks. [R2 conditional operations](https://developers.cloudflare.com/r2/api/s3/api/)

## Pilot stages and acceptance criteria

| Stage | Evidence required |
| --- | --- |
| 1. Team folder, sharing, versions and review | A permitted reviewer can approve a revision. Self-approval and access from another tenant or folder are denied. Revocation stops finalization and new download URLs. Concurrent finalizations or a lost response produce one committed version. On each target, a coordinated restore recovers the exact bytes for live versions, verified against PostgreSQL digests, and preserves prior purges. |
| 2. Archive, search and distribution | Staff find a scanned PDF by a phrase in its contents. Revocation also hides titles and snippets. An export verifies successfully and a one-byte change fails verification. Retention removes originals and derivatives even when an OCR job was already running. |
| 3. Highly confidential documents, where needed | An intended recipient can open the file. OCR workers and the content index receive only documents eligible for plaintext processing. The operator rehearses key recovery before using real files. |
| 4. Process Studio attachments, after activation | A process continues to reference its approved revision after a newer one is uploaded. Opening the attachment checks current permission. Activation follows the Order-to-Cash and Procure-to-Pay prerequisites. |

Before using real files on either target, name the pilot team and recovery owner, set retention classes and URL lifetimes, and rehearse restoration of PostgreSQL and that target's stored originals. Before enabling signed distribution or encryption, assign key custody and agree how recipients obtain trusted public keys.
