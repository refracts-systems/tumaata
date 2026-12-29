# tumaata Document Rendering Architecture

> **Status:** Target design for the framework documents capability
>
> **Framework reset ([ADR-0091](../decisions/0091-adopt-framework-and-flagship-erp.md)):**
> [ADR-0081](../decisions/archive/0081-adopt-document-ast-rendering-platform.md) is superseded. The first
> ERP documents (invoice, delivery note, purchase order, statement) use PDF templates, and the
> existing code in `framework/foundation/document-rendering` and
> `framework/platform/document-rendering` moves to `framework/documents`
> ([`../proposals/framework-reset.md`](../proposals/framework-reset.md#4-target-structure)). This
> document stays the design source of truth for where that capability grows: snapshots, the
> renderer-independent AST, template versioning, and renderer capabilities are adopted step by step
> as ERP documents need them, not as a separate platform. References to workload isolation and
> command reserve (Section 8, gate 6) now mean the job table and separate worker pools that replaced
> workload cells. Nothing here activates renderer dependencies or production document routes.
>
> **Owns:** Document snapshots, renderer-independent Document AST, template and asset versioning,
> renderer capability selection, artifact reproducibility, rendering workload isolation, and
> rendering security.
>
> **Related documents**
>
> - Runtime architecture: [`./architecture-spec-v4.md`](./architecture-spec-v4.md)
> - Durable execution: [`./durable-execution.md`](./durable-execution.md)
> - Source-of-truth and derived-capability non-interference (superseded by ADR-0091):
>   [`../decisions/0083-enforce-non-interference-between-source-of-truth-and-derived-capabilities.md`](../decisions/archive/0083-enforce-non-interference-between-source-of-truth-and-derived-capabilities.md)
> - Framework and flagship ERP:
>   [`../decisions/0091-adopt-framework-and-flagship-erp.md`](../decisions/0091-adopt-framework-and-flagship-erp.md)
> - Staged invoice rendering:
>   [`../decisions/0122-stage-invoice-rendering-before-activation.md`](../decisions/0122-stage-invoice-rendering-before-activation.md)
> - Form templates and their layout engine:
>   [`../decisions/0235-design-documents-with-one-wasm-layout-engine.md`](../decisions/0235-design-documents-with-one-wasm-layout-engine.md)
> - State and consistency: [`./state-and-consistency.md`](./state-and-consistency.md)
> - External integration surface: [`./integration-architecture.md`](./integration-architecture.md)
> - Financial ledger: [`./financial-ledger.md`](./financial-ledger.md)
> - Documentation and financial baseline:
>   [`../decisions/0036-define-p2-document-and-financial-baseline.md`](../decisions/0036-define-p2-document-and-financial-baseline.md)
> - One semantic owner per invariant:
>   [`../decisions/0015-one-semantic-owner-per-invariant.md`](../decisions/0015-one-semantic-owner-per-invariant.md)
> - Owner-local business surface:
>   [`../decisions/0046-adopt-owner-local-business-surface-and-generated-ergonomics.md`](../decisions/0046-adopt-owner-local-business-surface-and-generated-ergonomics.md)
> - UUIDv7 persistent identities: [`../decisions/0051-adopt-uuidv7-for-persistent-identities.md`](../decisions/0051-adopt-uuidv7-for-persistent-identities.md)
> - Document platform versus Odoo-style rendering reference:
>   [`./reference/document-platform-vs-odoo.md`](./reference/document-platform-vs-odoo.md)
> - Document rendering decision (superseded by ADR-0091):
>   [`../decisions/0081-adopt-document-ast-rendering-platform.md`](../decisions/archive/0081-adopt-document-ast-rendering-platform.md)

## 1. Position

tumaata is a **Document Platform**, not an HTML-to-PDF wrapper and not a wrapper around one PDF
library.

The long-lived contract is:

```text
Business Context
      ↓
Document Schema
      ↓
Document AST
      ↓
Renderer Capability
      ↓
Artifact
```

A renderer is replaceable infrastructure. Customer templates must not encode a dependency on
Puppeteer, Chromium, WeasyPrint, Typst, `pdfnative`, Krilla, or any future backend.

The platform produces documents for PDF, print, email, archive, and other output channels. It does
not become the source of business truth. The owning domain remains authoritative for lifecycle,
amounts, status, tax meaning, posting, settlement, and corrections.

## 2. Ownership boundary

ADR-0036 remains in force: tumaata does not create a universal mutable `documents` table or a
catch-all generic document domain.

| Concern                                                 | Owner                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Business meaning, lifecycle, authorization, corrections | Owning domain such as Sales, Procurement, or Accounting                                                                                                                                                                                                                                                                                                                 |
| Issued-state transition and legal/business snapshot     | Owning domain                                                                                                                                                                                                                                                                                                                                                           |
| Document context and AST contracts                      | tumaata document-rendering capability, after owner contracts exist                                                                                                                                                                                                                                                                                                      |
| Print layouts and their immutable versions              | `framework/modules/print-layouts` (the documents capability's first persisted state; it joins `framework/documents` when that is created), per tenant, legal entity, and document type; the document's owner releases the layout point in its manifest and gates changes with its own capability ([ADR-0173](../decisions/0173-let-tenants-configure-print-layouts.md)) |
| Form templates, their versions, and their images        | `framework/modules/document-templates`, per tenant and document type; the owner releases the fields and gates designing and publishing ([ADR-0235](../decisions/0235-design-documents-with-one-wasm-layout-engine.md))                                                                                                                                                  |
| Layout engine of form templates                         | `framework/platform/document-engine`, one WebAssembly module for the designer, the browser print, and later the render worker                                                                                                                                                                                                                                           |
| Render job admission, retry, fencing, and orchestration | Runtime plus `framework/foundation/jobs`                                                                                                                                                                                                                                                                                                                                |
| Concrete renderer adapters                              | `framework/platform/` or approved runtime adapters                                                                                                                                                                                                                                                                                                                      |
| Artifact bytes and retention                            | Storage adapter and deployment profile                                                                                                                                                                                                                                                                                                                                  |
| Preview/designer UI                                     | `apps/web`; never authoritative                                                                                                                                                                                                                                                                                                                                         |
| External email, archive, or delivery protocols          | `framework/modules/integrations` through public contracts                                                                                                                                                                                                                                                                                                               |

The rendering capability owns an output projection and its operational metadata. It must not mutate
Sales, Procurement, Accounting, Inventory, Billing, or Tax facts directly. A future template registry
must not be introduced as a generic business domain merely because several domains render documents.

## 3. Core pipeline

```text
Owning Business Domain
        ↓
Immutable Document Snapshot
        ↓
Document Context
        ↓
Template Resolver
        ↓
Versioned Document Schema
        ↓
Renderer-independent Document AST
        ↓
Capability Resolver
        ↓
Bounded Renderer Worker
        ↓
Immutable Artifact + Render Metadata
```

For a normal transactional document:

```text
SalesOrder / PurchaseOrder / future Invoice
        ↓
owner-approved snapshot
        ↓
AST
        ↓
transactional renderer
        ↓
PDF
```

For imported HTML:

```text
Resolved HTML + resolved assets
        ↓
Capability declaration
        ↓
StaticHtmlRenderer or BrowserHtmlRenderer
        ↓
PDF
```

## 4. Contract layers

### 4.1 Document snapshot

The owning domain creates a snapshot at the business boundary that requires a stable document
representation. The snapshot contains the exact facts needed for rendering and references the
owner's contract and version.

A snapshot must not be rebuilt from mutable current state when reproducing an issued artifact.
Customer address, line descriptions, prices, tax values, currency, legal entity, and payment terms
must come from the issued snapshot, not a later database read.

The snapshot is not a second business authority. It is a versioned, auditable copy of owner-owned
facts for document output.

### 4.2 Document context

Templates receive a validated, tenant-scoped `DocumentContext` through an Effect Schema contract.
The context exposes business data and presentation-safe derived values, not repositories or
infrastructure.

Templates do not receive:

- PostgreSQL or Drizzle clients;
- domain repositories or service implementations;
- credentials, environment variables, filesystem access, or process handles;
- arbitrary tenant SQL or policy scripts;
- mutable live business state;
- remote network access.

Money remains exact. Templates consume formatted decimal strings or owner-approved minor-unit
values; floating-point arithmetic is not part of the document contract.

### 4.3 Document Schema and AST

A Document Schema describes the allowed structure and bindings. The compiler or resolver produces a
renderer-independent AST. The AST is the portable contract between template customization and
renderer adapters.

Initial node families are deliberately small:

```text
Text       Image        Stack        Row          Column
Grid       Table        Divider      Spacer       PageBreak
Condition  Repeat       Barcode      QRCode       Signature
Header     Footer
```

The AST must express pagination semantics where they affect correctness:

```text
repeatTableHeader
keepTogether
avoidRowSplit
pageBreakBefore
pageBreakAfter
minimumRowsBeforeBreak
```

The AST must not contain provider objects, browser DOM nodes, JSX, SQL, arbitrary JavaScript, or
renderer-specific layout handles.

### 4.4 Render request and artifact

A render request binds:

```text
snapshot_id
snapshot_version
template_id
template_version
document_schema_version
renderer_family
renderer_version
asset_versions
render_fingerprint
```

A rendered artifact records the immutable output location or bytes, content hash, media type, page
count when available, and the metadata needed for audit and reproduction. An artifact is not the
business document itself and cannot replace the owning domain's lifecycle.

## 5. Renderer taxonomy

Renderer selection is capability-based, not library-based.

| Capability family      | Proposed backend     | Intended use                                                        | Status                                                     |
| ---------------------- | -------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------- |
| `native-transactional` | `pdfnative`          | Invoice-like, order, receipt, voucher, and other bounded ERP output | Proposed default; requires benchmark and dependency review |
| `form-template`        | Typst in our own WebAssembly module | Documents that a tenant designs, printed in the browser | Accepted ([ADR-0235](../decisions/0235-design-documents-with-one-wasm-layout-engine.md)); not run by the server |
| `publishing`           | Typst                | Annual, audit, legal, regulatory, and long-form reports             | Proposed; separate publishing profile                      |
| `static-html`          | WeasyPrint           | HTML/CSS compatibility without browser semantics                    | Proposed compatibility path                                |
| `browser-html`         | Puppeteer + Chromium | JavaScript, dynamic DOM, canvas, browser-specific templates         | Proposed exception path                                    |
| `lightweight-browser`  | Lightpanda candidate | Future browser-compatible fast path                                 | Watchlist only                                             |
| `native-performance`   | Krilla candidate     | Future measured high-throughput native path                         | Deferred until profiling proves need                       |

No row authorizes a dependency installation. The proposed capability must meet the activation
gates in Section 12, subject to the framework reset described above.

### 5.1 Transactional default

The proposed default for bounded transactional documents is a native renderer without a browser:

```text
Document AST → NativeDocumentRenderer → PDF
```

This targets predictable resource use, low startup cost, bounded operational surface, and high
throughput for documents such as Purchase Orders, Sales Orders, receipts, delivery notes, and
payment vouchers. Invoices and tax documents remain subject to their owning domain decisions; the
renderer architecture does not activate Billing or Tax policy.

### 5.2 Publishing profile

Typst is a separate publishing profile for long-form documents with report semantics such as
cross-references, footnotes, table of contents, and complex pagination. It is not forced onto
transactional documents.

### 5.3 HTML compatibility profiles

HTML is an interoperability layer, not the internal representation.

Static HTML/CSS that declares no browser semantics may use:

```text
StaticHtmlRenderer → WeasyPrint → PDF
```

Templates that require JavaScript, dynamic DOM, canvas, browser APIs, or Chrome-specific behavior
may use:

```text
BrowserHtmlRenderer → Puppeteer → Chromium → PDF
```

Puppeteer and Chromium remain implementation details. A customer declares required capabilities,
not a library name.

Lightpanda can be evaluated behind `BrowserHtmlRenderer` only after it proves the required DOM,
JavaScript, CSS, font, image, paged-media, print, PDF, and determinism characteristics. Krilla can
be evaluated behind `NativeDocumentRenderer` only after measured profiling demonstrates that the
active renderer is a material bottleneck.

## 6. Template and asset versioning

Template resolution is deterministic:

```text
Company Template
      ↓ if absent
Industry Template
      ↓ if absent
tumaata Default Template
```

A template is immutable after release. A new layout creates a new template version. Issued output
records at least:

```text
template_id
template_version
document_schema_version
renderer_family
renderer_version
asset_versions
render_fingerprint
```

A template a tenant designs is a form template
([ADR-0235](../decisions/0235-design-documents-with-one-wasm-layout-engine.md)). A print layout names one
of its published versions, so the order above and the rules of
[ADR-0175](../decisions/0175-choose-among-print-layouts-by-closed-rules.md) choose the template too. A
document type without one prints with the browser sheet, where it has one. A browser that shows no PDF in
a page offers the file to download.

A form is simple or advanced for good
([ADR-0237](../decisions/0237-keep-simple-and-advanced-forms-apart.md)). A simple form holds closed settings
for the frame its document type releases, and publishing keeps the template they build. The only way across
makes a new advanced form from that template. Programs read the shape of a form, check drafts, and edit
parts by their ids under the rights of their user
([ADR-0238](../decisions/0238-let-programs-write-forms-by-their-parts.md)).

The accent color of a form is the color of the legal entity that issues the document, as it was at the
issuance ([ADR-0271](../decisions/0271-keep-the-color-of-a-printed-document-with-the-company.md)). Amounts,
numbers, dates, and fields marked `exact` print in black, and a form with a word that is too pale is not
published.

Templates are declarative. They may bind to approved context fields and use the safe node/style DSL,
but they may not execute arbitrary tenant code.

A tenant changes a document's look only through a print layout
([ADR-0173](../decisions/0173-let-tenants-configure-print-layouts.md)): closed settings (logo, header
and footer text, address block, the owner's optional fields and line columns, paper size, document
language) validated by an Effect Schema, with no HTML, CSS, script, formula, or binding to a field
the owner did not release. When an owner issues a document, it records the active layout version
with its issuance facts, and every later print of that document uses the recorded version. Output
whose content a regulation fixes accepts no layout.

A document type may have up to eight named layouts per legal entity, one of them the default
([ADR-0175](../decisions/0175-choose-among-print-layouts-by-closed-rules.md)):

- Every other layout has one selection rule from a closed list that its owner releases: a specific
  customer, a customer group, a document currency, a party language, or "chosen when printing".
  Rules resolve in that order, then the default. Two layouts never share a rule, and a rule kind is
  released only when its owner records the fact it reads.
  Customer invoices release every kind but the currency, because an invoice is always in the currency
  of its legal entity; several layouts may be chosen when printing. Sales records the customer group
  and Party the language
  ([ADR-0186](../decisions/0186-keep-customer-groups-in-sales-and-document-preferences-in-party.md)).
- An issued document records the resolved layout and its version. A layout chosen when printing an
  issued document uses that layout's version active at issue.
- The closed settings also cover paper (including receipt rolls and continuous form), language and
  number formats, line grouping, footers, copies, brand style, and presets. Stamps, conditional
  notes, and QR content come from the owner's facts, never from typed text.
- A layout names its channel: print, email to the party's billing contact, or both. The channel that
  Party records for the party wins over it. The channel never changes the content. Email waits for this renderer and ADR-0155 delivery.
- A layout is refused on save when its columns or fixed blocks do not fit its paper, measured
  against the owner's declared widest values. The renderer keeps its own overflow rejection
  (§ 10).
- Settings are released per document type only when the browser sheet applies them and a test
  covers them.

Assets follow the same version boundary:

```text
upload → validate → normalize → hash → store → render cache
```

Logo, signature, icon, image, and font assets must be tenant-scoped, size-limited, versioned, and
available without an uncontrolled remote fetch during rendering.

The evaluation render contract binds each referenced image or signature asset to a unique asset ID,
version, and SHA-256 content hash in its fingerprint. A resolver receives the tenant, asset ID,
and version; the adapter checks the returned bytes against the manifest before rendering. The
manifest must come from a trusted owner and the resolver must enforce tenant access: a matching
hash alone does not establish authorization. The current evaluation fingerprint and job payload
formats are version 2; version 1 evaluation inputs must be recreated.
The evaluation adapter uses a fixed layout; renderer-specific options are rejected until their
effects can be represented and versioned in the render input. Its renderer version identifies the
adapter and all byte-affecting rendering packages, and the adapter rejects requests for another version. Changes
that can affect PDF bytes require a new adapter version. The adapter is named
`tumaata-pdfnative` since [ADR-0153](../decisions/0153-rename-the-runtime-identifiers-to-tumaata.md).
The name is part of the version, so a request staged under the former name is a request for another
version.

## 7. Determinism and issued artifacts

The target reproducibility equation is:

```text
Document Snapshot
+ Template Version
+ Document Schema Version
+ Renderer Version
+ Asset Versions
= reproducible output
```

Render input must not depend on:

- current time unless it is an explicit snapshot field;
- randomness;
- mutable remote resources;
- remote fonts or images;
- runtime-loaded external JavaScript;
- unversioned environment configuration.

When a document is issued, its artifact is immutable. A later template version creates a new artifact
for a new render; it does not rewrite historical output. Reproduction may be byte-identical where the
backend guarantees it, or semantically equivalent under a documented renderer conformance policy.

A document issued before cutover has no snapshot, template, or renderer version to reproduce, so it
is not rendered again. The proposed rule is that its owning domain keeps an imported-artifact
record with provenance (source system, source reference, content hash, media type), never a rendered
artifact that carries a render fingerprint. Billing implements it as `billing.imported_artifacts`
(bytes in PostgreSQL, immutable, hash recomputed by the database; no HTTP route yet)
([ADR-0120](../decisions/0120-retain-imported-documents-and-record-historical-dispatch-outcomes.md)).

PDF is evidence/output, not source of truth:

```text
Owner Business State → Snapshot → Document AST → Artifact
```

The reverse path is not authoritative.

## 8. Workload and worker architecture

Rendering belongs to bounded asynchronous execution for bulk work and issued artifacts. A bounded
interactive request may reuse a ready artifact or submit a job, but an HTTP worker must not fan out
unbounded rendering work.

```text
HTTP request
    ↓
create or reuse idempotent render job
    ↓
bounded queue
    ↓
renderer worker
    ↓
object storage / artifact store
    ↓
READY or FAILED
```

The first lifecycle is:

```text
DRAFT → QUEUED → RENDERING → READY
                         └→ FAILED → QUEUED
READY → ISSUED → IMMUTABLE ARTIFACT
```

Workload classes remain the existing `command`, `query`, and `async` model. Creating a render job
is a protected command when it changes durable state; rendering, rebuild, export, and bulk generation
are bounded async work. Async-triggered business commands re-enter command admission,
authorization, idempotency, and the owning transaction boundary.

Renderer families use separate queues or protected worker budgets:

```text
Native Queue  → native workers
Report Queue  → publishing workers
Browser Queue → isolated browser workers
```

A browser worker may reuse a browser process, but it must isolate contexts, enforce timeouts, and
recycle processes by age, memory, document count, crash, or failure policy. Native and browser
concurrency must be benchmarked separately.

Render jobs require an idempotency key, a render fingerprint, retry policy, timeout, cancellation
behavior, and explicit unknown-outcome/manual-recovery handling. Job leases and stale-writer fencing
follow [`durable-execution.md`](./durable-execution.md); a lease token alone is not a fencing proof.

A batch must use bounded workers, never unbounded `Promise.all` fan-out.

### 8.1 Render cost and capacity economics

The architecture does not eliminate rendering cost. It avoids paying the most expensive rendering cost
for documents that do not require browser semantics.

The undesirable capacity model is:

```text
request count × full-browser rendering cost
```

The target model is:

```text
unique versioned render input × selected renderer cost
```

For an issued document, the normal lifecycle is:

```text
issue once
    ↓
render once
    ↓
store immutable artifact once
    ↓
serve the artifact many times
```

A repeated request with the same tenant-scoped render fingerprint should reuse the existing artifact
or idempotent render job rather than start another render. Render cost is therefore driven primarily
by unique combinations of snapshot, template/schema, renderer, asset, policy, locale, and output
format—not by the number of downloads or email deliveries of the same artifact.

This changes the capacity question from “PDF is inherently expensive” to “which bounded renderer
profile and resources limit this workload?” Native transactional rendering, publishing, and browser
compatibility can each receive separate worker budgets and admission limits. A slow browser fallback
must not determine the capacity of the native transactional queue.

Likely limiting resources include:

- native layout and pagination CPU;
- image decoding, scaling, and compression;
- font shaping and embedding, especially for CJK and RTL text;
- very large tables or ASTs;
- renderer memory and process startup;
- queue wait and worker concurrency; and
- artifact storage, network, and egress throughput.

Illustrative distributions such as “most documents use the native path and a small minority use
browser compatibility” are benchmark hypotheses, not architecture guarantees. Throughput claims
must be established per renderer family using the corpus and measurements in Section 11. The goal is
not to hide the remaining cost, but to make it linear, bounded, observable, and replaceable.

## 9. Security and resource limits

Tenant templates and HTML are hostile inputs. The renderer boundary must deny by default:

```text
filesystem access
process execution
environment variables
database access
internal network access
cloud metadata access
arbitrary external scripts
```

Resolved HTML should be self-contained or use an explicit asset allowlist. Browser rendering requires
process/container isolation, disabled or restricted network access, filesystem isolation, execution
timeouts, output-size limits, and crash/restart policy.

Each renderer declares quotas such as:

```text
max_ast_nodes
max_pages
max_table_rows
max_image_resolution
max_asset_bytes
max_total_asset_bytes
max_render_time
max_output_size
max_browser_memory
```

The native evaluation adapter checks the total table rows, encoded asset bytes, and each image's
pixel count before rendering, and rejects output beyond its byte limit after generation. For PNGs it
also checks PNG chunk boundaries and checksums, bounds zlib decompression to the size implied by the
image dimensions and color format, rejects invalid compressed data or row-filter values, and verifies
the decoded length. It rejects transparency chunks that the backend would ignore, unknown critical
chunks, and invalid critical chunk ordering. These checks do not prove that images are safe or cap the renderer process's
memory use: parsed input and output are allocated before their respective checks. Trusted asset
normalization and isolated resource limits remain required. The candidate JPEG path checks marker
framing through an image scan and an end marker, rejecting the previously observed header-only input.
It does not decode or validate JPEG pixels. A successful parse is therefore not JPEG-integrity
evidence; reject or normalize JPEG through a validated bounded decoder before production activation.

The evaluation adapter uses the pinned, dependency-free `qr` 0.7.2 encoder to produce QR matrices:
independent decoding found `pdfnative` 1.7.0's QR output unreadable even with a quiet zone. This
additional encoder is necessary to represent QR nodes safely; its license, security, distribution
and upgrade ownership remain part of the dependency gate. The encoder does not emit a UTF-8 ECI
declaration, so the adapter accepts only printable ASCII QR data up to 1,024 bytes; it rejects other
text instead of relying on scanner-specific charset guessing. It uses four quiet-zone modules and a
minimum module size of 1.2 points, limits a document to 25 QR nodes and 4,096 total QR bytes, and
binds the encoder version into the renderer identity. Scan evidence does not by itself pass the
conformance gate.

The capability resolver must reject a template whose declared requirements exceed the selected
renderer or tenant policy. A compatibility escape hatch must not become an authorization escape
hatch.

## 10. Pagination, fonts, and internationalization

Pagination is part of the AST contract, not an accidental renderer side effect. Conformance tests
must cover repeated headers, row splitting, keep-together behavior, page breaks, long text, images,
barcodes, signatures, and empty/large collections.

Font policy must cover:

```text
font registry
font validation
font fallback
font embedding or licensing
font subsetting
Unicode coverage
CJK and RTL coverage
font versioning
```

Issued output must not rely on a mutable remote font.

## 11. Observability and benchmark corpus

Each render records bounded metrics:

```text
document_render_duration_ms
document_render_cpu_ms
document_render_peak_memory_bytes
document_render_page_count
document_render_size_bytes
document_render_queue_wait_ms
document_render_success_total
document_render_failure_total
```

Browser workers additionally record process RSS, restarts, crashes, timeouts, active contexts, and
browser render duration. Tenant IDs, template IDs, and document IDs must not become uncontrolled
high-cardinality metric labels.

Every renderer release is evaluated against real-shaped fixtures, not only synthetic microbenchmarks:

```text
small invoice-like document
large order with many lines
multi-page statement
image-heavy document
barcode/QR document
Unicode, CJK, and RTL document
static legacy HTML
JavaScript/browser HTML
```

The benchmark compares cold start, warm render, CPU, peak memory, latency, throughput, PDF size,
pagination, font fidelity, layout fidelity, and failure rate. A renderer is not promoted because it
wins one synthetic benchmark.

## 12. Activation gates

No production renderer is activated until all relevant gates pass:

1. **Contract gate:** owner snapshot, context, schema, AST, and artifact contracts are typed and
   versioned.
2. **Ownership gate:** the pilot document has a decided owning domain and does not create a generic
   document authority.
3. **Security gate:** tenant isolation, asset allowlists, sandboxing, quotas, and failure behavior
   are tested.
4. **Determinism gate:** repeated renders of the same versioned input are reproducible under the
   declared equivalence policy.
5. **Conformance gate:** pagination, font, Unicode, asset, and renderer capability tests pass.
6. **Workload gate:** queues, admission, idempotency, retry, fencing, timeout, and command reserve
   behavior are measured.
7. **Operational gate:** storage, retention, cleanup, metrics, alerts, and manual recovery are
   documented.
8. **Dependency gate:** license, version, Deno/runtime compatibility, security posture, and upgrade
   ownership are reviewed.

## 13. Delivery sequence

The smallest safe sequence is:

1. Define the renderer-independent snapshot, context, AST, artifact, and fingerprint contracts.
2. Build a fixture corpus and conformance harness without adding a production renderer.
3. Select one already-decided owner document, such as Sales Order or Purchase Order, for a native
   renderer pilot. Do not start with an unresolved Invoice, Tax, or Settlement domain.
4. Add bounded render jobs, idempotency, artifact storage, and audit metadata.
5. Benchmark and activate the native transactional profile only if the gates pass.
6. Add static HTML compatibility and its security/asset policy.
7. Add browser compatibility as an explicit exception with a separate queue and isolation profile.
8. Add publishing and future backends only when their document class and evidence justify them.

## 14. Explicit non-goals

This architecture does not:

- create a universal business `Document` aggregate;
- decide ownership of Billing, Tax, Payment, Settlement, or Regulatory domains;
- make PDF bytes the source of truth;
- make HTML the canonical internal representation;
- make a browser the default renderer;
- authorize arbitrary tenant JavaScript or network access;
- install or activate `pdfnative`, Typst, WeasyPrint, Puppeteer, Chromium, Lightpanda, or Krilla;
- claim that a renderer is production-ready without the activation gates above.

## 15. Current implementation boundary

The current implementation slice is intentionally production-gated. It may add typed snapshot, AST,
capability, fingerprint, job-payload, benchmark, conformance, and test-artifact contracts, plus the
owner-local Purchase Order pilot and an evaluation-only adapter for the selected native candidate.
ADR-0122 also permits a candidate invoice-render job, migration, Billing-owned artifact store and
isolated worker for evaluation against disposable nonproduction databases. It does not authorize
applying an evaluation migration to production, production invoice enqueueing or worker composition,
a production PDF route, browser worker, template persistence model, or a production artifact-retention
promise before the gates pass.

[ADR-0173](../decisions/0173-let-tenants-configure-print-layouts.md) makes one exception to the
template persistence gate: `framework/modules/print-layouts` (schema `print_layouts`) may persist print
layouts and their versions, which the browser print sheet applies. It adds no render job, artifact,
or production PDF route. When the renderer is activated, it takes the recorded layout version as
part of its input and fingerprint. The first released document type is `billing.customer_invoice`
([`BIL-PRINT-1`](../../erp/modules/billing/RULES.md#bil-print-1-a-customer-invoice-prints-with-the-layout-it-was-issued-with));
the logo, the legal entity's address block, and the document language are not implemented yet.

[ADR-0235](../decisions/0235-design-documents-with-one-wasm-layout-engine.md) makes the second exception:
`framework/modules/document-templates` may persist form templates, their published versions, and their
images. The browser lays them out with `framework/platform/document-engine`. No server process renders
one until the gates pass. `billing.customer_invoice` and `procurement.purchase_order` release their fields,
and a printed document carries the resolved form its layout names.

Billing captures a version 2 snapshot for customer invoices from priced Sales orders during posting.
[Billing's issuance rule](../../erp/modules/billing/RULES.md#bil-issue-1-a-priced-order-invoice-has-an-immutable-issuance-snapshot)
owns the transaction and facts. The snapshot includes the issued names, billing address, currency,
terms and due date alongside the invoice number, lines and totals. The evaluation stage verifies
the submitted snapshot against the stored issuance checksum and identity.

Procurement keeps a snapshot of a purchase order the same way, taken at confirmation, and returns what an
order prints for a draft, an official document, and an unofficial copy
([its rule](../../erp/modules/procurement/RULES.md#prc-doc-2-a-purchase-order-prints-as-what-it-is)). No
renderer uses it yet.

Version 1 remains available for legacy evaluation. Its builder accepts names as input and omits
currency, billing address and payment terms. When first staging a version 1 invoice, Billing checks
the names under Party's authorized document-party lock. Subsequent staging uses the stored snapshot.
The current customer-invoice command takes a Sales order. The standalone case in
[ADR-0154](../decisions/0154-capture-invoice-facts-at-issuance.md) has no issuance command.

Its AST builder takes an explicit UUIDv7 identity so a retry can reuse the stored identity and
produce the same render request. Billing validates the snapshot checksum, reconstructs the AST
from that snapshot, and verifies the request's identities and fingerprint before staged persistence.
The staged Billing schema binds one immutable render input and one immutable PDF to each customer
invoice, verifies the PDF checksum in PostgreSQL, and rejects update, delete, and truncate.
Artifact rows record the fence scope and positive lease generation, but those columns alone do not
prove an active lease or atomic job completion; the candidate worker and owner service must enforce
those guarantees before activation. Evaluation databases containing artifacts must be recreated
before applying the fencing migration; production migration is not authorized.
An evaluation-only Billing layer stages and reads render inputs under the existing invoice-create
and document-read capabilities, respectively; artifact reads also require document-read. It validates
the input and compares the snapshot's Billing-owned facts with the stored invoice and lines within
the insertion transaction. It returns the existing input on an
identical replay, and reports a conflict for a different input. This layer is not composed into the
production runtime.

An evaluation-only queue service stages the input and enqueues the Process job in one transaction.
Its Billing-specific job payload adds the invoice ID to the generic render payload; a replay returns
the existing job only if its scope and payload match. Earlier evaluation jobs without the invoice ID
must be recreated in a disposable database. Production posting does not call this service.

The evaluation-only completion service validates the PDF signature and size, checks the current
Process lease and scope generation, matches the completed job to the stored input and render
fingerprint, and stores the artifact in the same transaction as job completion. A failed insertion
or mismatch rolls back completion. A retry after a committed completion receives a lease-lost error;
an authorized artifact read can reconcile the outcome. The production renderer and its activation
gates remain separate from the evaluation service.

The candidate evaluation worker claims the invoice job, verifies its payload against the staged
input, renders it and invokes atomic completion. It requires document-read permission before claim.
Ordinary failures are rescheduled with Process's attempt limit; after an uncertain completion the
worker checks the authorized artifact read for the same ID, fingerprint and content hash. Unresolved
database failures and lost leases are left for reconciliation or lease expiry. The worker attempts
to renew its lease while rendering. Fenced completion rejects a superseded lease.

An evaluation-only adapter runs the native renderer in a separate child process with a bounded
wall-clock deadline, a V8 heap limit, a reduced environment, and parent-side output verification.
It waits for the child to exit before reporting a timeout. Tests block a surrogate child synchronously
after startup and verify that timeout and interruption both wait for its exit. The PostgreSQL-to-SMTP
evaluation test covers a timed-out job, rescheduling, a renderer limit failure, and a successful PDF.
For its invoice fixture, a second fresh child reproduces the stored PDF byte for byte and with the
same fingerprint and content hash. The Latin and Japanese/Korean conformance fixtures also use
fixed input identities and assert their exact render fingerprint and SHA-256 of the PDF bytes.
Both references matched on Windows and on Ubuntu 26.04 under WSL with the cgroup-limited child,
using Node 24.22.0 and the pinned `tumaata-pdfnative@4` renderer. Within this evaluated profile,
the equivalence criterion for the fixtures is byte identity. Review any digest change alongside
its input or renderer version change. Target deployment and other asset and font profiles still
need their own determinism evidence before activation.
An 80-line Billing invoice fixture rendered through that child also retains every line in order,
including a long description, the totals, accented names, and repeated table headers in extracted
text across pages. The same fixture with Japanese and Korean party names exercises the fallback
fonts. Poppler raster review at 110 DPI covered both pages of both variants. The repeated headers,
wrapped line, page numbers and totals were visible without clipping or overlap. Japanese text
extraction can return a compatibility character for a correctly drawn glyph; the test compares the
issuer name after NFKC normalization. This evidence covers the fixture, and exact code-point
round-trip and the supported production script and asset set still need review.
The native evaluation adapter divides table width across the AST's actual column count, aligns wrapped
cells at the top, and leaves the visible title to the document AST. A local visual inspection of the
fixture confirmed the internal source ID no longer appears as a generated heading. Adapter version 4
changes PDF bytes; staged requests for earlier versions need an explicitly compatible renderer or
recreation in a disposable evaluation database. The fixture is not a production layout acceptance;
visual layout, all supported scripts, and the full invoice conformance gate remain open.
The candidate rejects content whose inspected layout exceeds the page. A separate per-table
inspection also rejects a row too tall for an empty page: pdfnative 1.7.0 otherwise reports zero
height for that row and can draw it beyond the page even though text extraction finds its contents.
This is a fail-closed limitation, not row-splitting support or complete proof of layout fidelity.
The adapter also rejects text requiring a fallback font that is not registered, instead of continuing
without that font. It checks visible code points against loaded font character maps and rejects an
uncovered glyph even when language detection chose no fallback. Layout controls and default-ignorable
characters do not require their own glyph; the adapter follows pdfnative's nonbreaking-space
normalization. A character-map hit alone does not establish correct shaping, visual ordering, or
conformance for every language.
The blocked child is a surrogate rather than a stuck `pdfnative` invocation. Other evaluation callers
can still inject the in-process renderer, where synchronous work may delay lease renewal.
The child process runs as the same operating-system user and uses the development TypeScript loader;
this is not an OS sandbox, a bound on native allocations, or proof that descendant processes are
contained. The worker is not composed into production, and the security, workload, dependency, and
operational gates remain open.

A local WSL Ubuntu 26.04 experiment ran the existing native renderer benchmark under bubblewrap
with separate namespaces, an empty environment, a temporary writable filesystem, and read-only
bind mounts. A synthetic probe could not reach a host loopback listener, write to a read-only mount,
read a marker hidden by the temporary filesystem, or see a synthetic parent environment variable.
The benchmark ran with a temporary Node 24.22.0 runtime and the repository's `tsx`/esbuild versions;
this exercised the renderer in that namespace, not the invoice worker's child-process composition.
The entire development repository was readable inside the namespace, including local configuration,
so this mount is unsuitable for production secrets isolation. A second local run mounted only the
framework, tooling, database sources, dependencies, and required root metadata; the same benchmark
completed, and a root file outside that allowlist was not visible. A separate experiment launched the
actual invoice-render child through the existing child supervisor under bubblewrap, using synthetic
invoice input and a narrower mount including the child files. The parent decoded the IPC response and
verified the PDF hash, tenant, and fingerprint. This was a direct supervisor invocation, not a
PostgreSQL job or the configured worker renderer. The opt-in
`invoice-evaluation.postgres.test.ts` rehearsal now injects that sandboxed supervisor into the
evaluation worker. On a disposable PostgreSQL database it exercised the real job and Billing
completion path, including competing workers, failed completion and uncertain commit. The test
compares the bytes from the first render with the one PDF stored after retry. This check passed
on Ubuntu 26.04 under WSL using Node 24.22.0 and the renamed `tumaata-pdfnative@4` identity.
On Linux with `/usr/bin/bwrap`, a Linux-compatible Node installation and dependencies,
and `DATABASE_URL` configured for a nonproduction PostgreSQL server whose account can create and drop
disposable databases, run:

```sh
TUMAATA_TEST_INVOICE_SANDBOX=1 pnpm exec varlock run -- vitest run erp/runtime/worker/invoice-evaluation.postgres.test.ts
```

The repeat rehearsal on 2026-12-04 covered the worker, the version 2 Order-to-Cash snapshot, and
conformance from a checkout beneath `/tmp`. The launcher mounts the private temporary filesystem
before binding its read-only source paths. A synthetic probe verified that a source write failed,
a host-only file and parent variable were hidden, and host loopback was unreachable.

For a resource-limited variant, also set `TUMAATA_TEST_INVOICE_CGROUP=1`. This test path requires
`/usr/bin/systemd-run`, a running systemd user manager and cgroup v2 resource controllers. Each
renderer launch enters a scope with a one-CPU quota, 512 MiB of memory, zero swap and 64 tasks.
The job and PostgreSQL stay outside that scope. The launcher receives a fixed `PATH` and only the
user-bus environment needed by systemd. Bubblewrap then clears the environment again for the
renderer child and sets the explicit IPC and loader values. The test passed with these limits on WSL Ubuntu
26.04. A separate probe with the same scope properties read back `cpu.max`, `memory.max`,
`memory.swap.max` and `pids.max`. Another synthetic probe exceeded the memory budget with a native
buffer allocation, and the kernel recorded a memory-cgroup kill. These limits are evaluation
parameters. The PostgreSQL test covers competing claims for one invoice, followed by two workers
that claim distinct queued invoices and both reach the renderer before either render proceeds.
On local PostgreSQL the two jobs completed and each stored PDF matched its own request fingerprint
and invoice number. The full test, including database setup, failed completion, retry and the
two-job batch, took 38.6 s in one WSL run. It does not measure normal Billing commands while queue
capacity is exhausted.

The Order-to-Cash PostgreSQL test also has a posting rehearsal. It launches two bounded child
renders of the first posted invoice, posts the second partial invoice through Billing after both
launchers have started, and checks that posting completes while both render calls are in flight.
The second posting took 23.8 ms in one WSL run. This is one posting sample that may overlap child
startup. It does not measure sustained layout load, queue saturation, or a deployment command reserve.

```sh
TUMAATA_TEST_INVOICE_POSTING_UNDER_RENDER=1 pnpm exec varlock run -- vitest run tests/chains/order-to-cash.postgres.test.ts --reporter verbose
```

To rehearse concurrent rendering, run the invoice conformance test with the resource-limited
renderer. It checks four distinct 80-line invoices with at most two child renders at once. Each PDF
must contain its own invoice number, all rows, totals, and repeated table headers. On WSL the two
renderer scopes were observed active concurrently. In one run, the four-invoice test took 11.5 s
including child startup, input construction and conformance assertions. This measures the local
child render path without PostgreSQL job claims or business commands.

```sh
TUMAATA_TEST_INVOICE_CGROUP=1 pnpm exec varlock run -- vitest run erp/runtime/worker/invoice-render-conformance.test.ts --reporter verbose
```

Check that the test passes rather than being skipped. The rehearsal is not the repository's configured
worker renderer. The mounts themselves were not audited for secrets, and the invoice worker does not
use this experimental setup. In a
separate timeout probe, the
supervisor killed a bubblewrap process running the existing synchronously blocked surrogate; the two
descendants observed in the host's process tree were no longer running after it returned. This one
surrogate does not prove containment of arbitrary descendants. These runs do not establish general
network denial, process-tree containment, CPU or native-memory limits, deployment behavior, or any
production activation gate.

On Windows, a sequential 10-iteration run of `pnpm run document:benchmark 10` with the renamed
renderer averaged about 39 ms for the six-page transactional pagination fixture and 279 ms for the
CJK and RTL fixture. Peak RSS for the whole benchmark process was about 528 MiB. The benchmark
includes AST and request construction. It does not measure isolated worker concurrency, peak RSS per
invoice, or the effect of a full render queue on posting transactions.

The installed package metadata lists `pdfnative` 1.7.0 as MIT and `qr` 0.7.2 as MIT or Apache-2.0.
Both ran on Node 24.22.0 in the evaluation, and `pnpm audit --prod` returned no advisories for the
checked lockfile on 2026-12-03. Target runtime compatibility and responsibility for dependency
updates still require review before activation.

`pdfnative` and its tumaata adapter are evaluation dependencies only until the activation gates pass.
The adapter is used for conformance and benchmark evidence; it does not activate a production
renderer profile. Browser compatibility remains documentation-only in this phase. Puppeteer,
Chromium, Lightpanda, and other browser backends remain uninstalled and unactivated until the
capability, sandbox, fidelity, determinism, dependency, and workload gates are separately proven.
Publishing backends remain unactivated as well.
