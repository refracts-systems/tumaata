# Document Designer — Langkah 1: Audit Repo

- Tanggal audit: 2026-12-24
- Basis: branch `main`, commit `f95e14e6`. Audit dimulai di `0fc4a7ed`; `main` bergerak di tengah jalan (tiga PR: draft baris PO bisa diubah, approval variance bill, larangan grant ke diri sendiri / ADR-0185). Klaim otorisasi dan PO dicek ulang di commit baru.
- Cakupan: hanya analisis. Tidak ada kode, dependency, konfigurasi, atau database yang diubah.

## Cara membaca label

| Label               | Arti                                                                                                                                                |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **TERVERIFIKASI**   | Dibaca langsung di kode. Jika ditulis **TERVERIFIKASI (dokumen)**, yang terbukti hanya bahwa dokumen itu menyatakannya, bukan bahwa sudah dibangun. |
| **ASUMSI**          | Kesimpulan saya dari bukti yang ada; bisa salah.                                                                                                    |
| **BELUM DIKETAHUI** | Tidak ditemukan atau tidak diperiksa. Untuk klaim "tidak ada", pola dan cakupan pencariannya disebut.                                               |

## Ringkasan

1. **TERVERIFIKASI** — Repo sudah punya fondasi rendering: kontrak snapshot → AST → renderer (`framework/foundation/document-rendering/contract.ts`), adapter `pdfnative` (`framework/platform/document-rendering/pdfnative.ts`, `makePdfNativeDocumentRenderer`), dan print layout per tenant (`framework/modules/print-layouts`).
2. **TERVERIFIKASI** — Jalur PDF belum aktif di produksi. Pemanggil `makePdfNativeDocumentRenderer` hanya `erp/runtime/worker/invoice-render-child.ts` (evaluasi) dan `tooling/document-rendering/benchmark.ts`. Lihat juga ADR-0122.
3. **TERVERIFIKASI** — Purchase Order, dokumen untuk vertical slice, **belum siap render**: tanpa mata uang, tanpa posisi baris, tanpa nilai pajak, tanpa snapshot nama/alamat, tanpa print layout, dan tanpa halaman cetak (§3.2).
4. **TERVERIFIKASI (dokumen)** — Designer bebas bertentangan dengan keputusan yang berlaku: ADR-0173 melarang HTML, CSS, script, formula, dan binding bebas. Perlu ADR baru (§5.3).
5. **TERVERIFIKASI** — Tidak ada kebijakan RLS di `db/`, `framework/`, `erp/`, `extensions/` (`git grep -liE 'create policy|row level security'` kosong; `db/policies/` hanya berisi `.gitkeep`), padahal dokumen menyebut RLS sebagai pertahanan berlapis.

## 1. Stack, modul, composition root, batas modul

### 1.1 Stack

| Pernyataan                                                                                   | Bukti                                                 | Label                   |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------- |
| Framework ERP (`framework/`) dengan ERP unggulan (`erp/`) di atasnya; TypeScript + Effect v4 | `README.md`, `AGENTS.md`, ADR-0091                    | TERVERIFIKASI           |
| Node ≥ 24.22.0, pnpm 12.14.0                                                                 | `package.json` (`engines`, `packageManager`)          | TERVERIFIKASI           |
| `effect` 4.1.4, `drizzle-orm` 1.0.0-rc.5, `pdfnative` 1.7.0 (MIT), `qr` 0.7.2                | `package.json`; `node_modules/pdfnative/package.json` | TERVERIFIKASI           |
| PostgreSQL 19+ sebagai satu-satunya sumber kebenaran                                         | `db/AGENTS.md`; `framework/platform/postgres`         | TERVERIFIKASI (dokumen) |
| Web: SolidJS 2.0 SPA berbasis Vite                                                           | `apps/web/AGENTS.md`, `apps/web/package.json`         | TERVERIFIKASI           |
| Deployment: Docker Compose self-host; Cloudflare Workers direncanakan                        | `deploy/entry/compose.yaml`, `README.md`              | TERVERIFIKASI (dokumen) |
| Belum siap produksi                                                                          | `README.md`                                           | TERVERIFIKASI (dokumen) |

### 1.2 Struktur modul

- **TERVERIFIKASI** — Modul ERP: `accounting`, `billing`, `communication`, `documents`, `insights`, `inventory`, `onboarding`, `party`, `process`, `procurement`, `product`, `sales`, `settlement`, `situations`, `tax` (`erp/modules/`).
- **TERVERIFIKASI** — Modul framework: `approvals`, `auth`, `authorization`, `custom-fields`, `http`, `identity`, `integrations`, `messaging`, `module`, `numbering`, `print-layouts` (`framework/modules/`).
- **TERVERIFIKASI** — Extension: `extensions/helpdesk`, `extensions/localization_id` (chart of accounts dan identifier; `git grep -niE 'pdf|faktur|coretax|xml|csv' -- extensions/localization_id` kosong).
- **TERVERIFIKASI** — `erp/modules/documents` bukan pembuat dokumen: tanpa tabel dan tanpa capability (`manifest.ts`, `DocumentsModule.schemas = []`). Isinya rantai/pipeline antardokumen (`src/contract.ts`, `DocumentNodeType`).

### 1.3 Composition root

| Proses                   | File                                                                                   | Label         |
| ------------------------ | -------------------------------------------------------------------------------------- | ------------- |
| HTTP API (+ Scalar docs) | `erp/runtime/api/mod.ts` (`HttpApiScalar.layer(TumaataApi)`), `erp/runtime/api/api.ts` | TERVERIFIKASI |
| Layer layanan            | `erp/runtime/layers.ts`                                                                | TERVERIFIKASI |
| Daftar modul (generated) | `erp/runtime/modules.gen.ts`                                                           | TERVERIFIKASI |
| Worker                   | `erp/runtime/worker/mod.ts`, `event-delivery-main.ts`, `situations-jobs-main.ts`       | TERVERIFIKASI |
| Web                      | `apps/web/src/app`                                                                     | TERVERIFIKASI |

### 1.4 Aturan batas

- **TERVERIFIKASI (dokumen)** — Permukaan publik modul hanya `mod.ts`; tabel dan repository privat; modul tidak boleh memutasi tabel modul lain; `framework/` tidak mengimpor `erp/` (`AGENTS.md`, "Module Boundaries").
- **TERVERIFIKASI** — Ditegakkan oleh `boundary:lint` (`package.json`: ast-grep, `fallow:boundaries`, `architecture:check`, `tooling/schema-ownership.ts`) dan `db/ownership.toml`.
- **TERVERIFIKASI (dokumen)** — Route HTTP ada di `http.ts` masing-masing modul (ADR-0094, `erp/runtime/api/AGENTS.md`).
- **ASUMSI** — Core engine Designer yang tidak bergantung pada domain ERP sejalan dengan arah ini; `framework/foundation/document-rendering` tidak mengimpor `erp/`.

## 2. Domain yang menghasilkan dokumen

Label di kolom terakhir tidak berlaku untuk sel yang ditandai ASUMSI. "Tidak ada" pada kolom snapshot untuk sales, procurement, dan settlement berarti kata `snapshot` tidak muncul di `db/schema/{sales,procurement,settlement}.ts`.

| Dokumen                     | Pemilik / tabel                     | Nomor          | Mata uang di data                     | Snapshot beku                                         | Cetak di web | Label         |
| --------------------------- | ----------------------------------- | -------------- | ------------------------------------- | ----------------------------------------------------- | ------------ | ------------- |
| Quotation                   | `sales.quotations`                  | `QT/`          | kolom nullable                        | tidak ditemukan                                       | tidak        | TERVERIFIKASI |
| Sales order                 | `sales.orders`                      | `SO/`          | kolom nullable                        | tidak ditemukan                                       | tidak        | TERVERIFIKASI |
| Delivery (surat jalan)      | `sales.deliveries`, `deliveryLines` | `DO/`          | tanpa nilai uang                      | tidak ditemukan                                       | tidak        | TERVERIFIKASI |
| Customer invoice            | `billing.invoices`                  | `INV/`         | di snapshot v2                        | **ya**, `issued_snapshot` (order berharga dari Sales) | ya           | TERVERIFIKASI |
| Customer credit note        | `billing.invoices`                  | `CN/`          | mata uang dasar legal entity (ASUMSI) | tidak                                                 | ya           | TERVERIFIKASI |
| Supplier bill / credit note | `billing.invoices`                  | `BILL/`, `DN/` | ASUMSI: mata uang dasar               | tidak                                                 | ya           | TERVERIFIKASI |
| Purchase order              | `procurement.purchase_orders`       | `PO/`          | **tidak ada**                         | tidak ditemukan                                       | **tidak**    | TERVERIFIKASI |
| Goods receipt               | `procurement.purchase_receipts`     | `GR/`          | tanpa nilai uang (ASUMSI)             | tidak ditemukan                                       | tidak        | TERVERIFIKASI |
| Purchase return             | `procurement.purchase_returns`      | `RET/`         | tanpa nilai uang (ASUMSI)             | tidak ditemukan                                       | tidak        | TERVERIFIKASI |
| Receipt / payment voucher   | `settlement.payments`               | `RCV/`, `PAY/` | tidak ada kolom mata uang             | tidak ditemukan                                       | tidak        | TERVERIFIKASI |

Bukti: prefix di `erp/modules/sales/src/{documents,service}.ts`, `erp/modules/billing/src/service.ts` (`prefixes`), `erp/modules/procurement/src/{postgres,documents}.ts`, `erp/modules/settlement/src/service.ts`; tabel di `db/schema/{sales,billing,procurement,settlement}.ts`; aturan snapshot `erp/modules/billing/RULES.md` `BIL-ISSUE-1` dan ADR-0154; tombol cetak `apps/web/src/features/billing/billing.tsx` ("Print or save as PDF", `globalThis.print()`).

- **TERVERIFIKASI** — `globalThis.print` / `data-print-sheet` hanya ditemukan di `apps/web/src/features/billing/`.
- **BELUM DIKETAHUI** — Statement pelanggan sebagai dokumen keluar. `document-rendering.md` menyebut "statement", sedangkan `settlement.bankStatements` adalah statement bank yang masuk.
- **TERVERIFIKASI** — Tidak ada output faktur pajak / e-Faktur di `extensions/localization_id` (pencarian di §1.2). ADR-0173 butir 6 mengecualikan output teregulasi dari layout.
- **TERVERIFIKASI** — Billing sudah punya perakitan data cetak di server dari ID dokumen: `GET /billing/documents/:id/print` → `PrintedDocument` (dokumen, versi layout, fakta saat terbit), lewat `BillingService.getPrintedDocument` (`erp/modules/billing/{http.ts,src/service.ts}`). Ini preseden langsung untuk "server merakit data dari `recordId`".

## 3. Kode PDF, print, template, export, storage, job queue

### 3.1 Rendering

| Pernyataan                                                                                                                                                                            | Bukti                                                                                                     | Label                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------- |
| Kontrak netral: keluarga renderer, capability, `DocumentSnapshot`, AST, render request, policy, checksum, fencing                                                                     | `framework/foundation/document-rendering/contract.ts`                                                     | TERVERIFIKASI           |
| Node AST yang **ada di kode**: `text`, `image`, `table`, `divider`, `spacer`, `page_break`, `barcode`, `qr_code`, `signature`                                                         | `contract.ts`, `DocumentNode`                                                                             | TERVERIFIKASI           |
| Node yang ada di dokumen tetapi **tidak di kode**: Stack, Row, Column, Grid, Condition, Repeat, Header, Footer                                                                        | `docs/architecture/document-rendering.md` vs `DocumentNode`                                               | TERVERIFIKASI           |
| Batas default: 100.000 node, 100.000 baris tabel, 10.000 halaman, aset 50 MB, 20 MP per gambar, output 50 MB                                                                          | `pdfnative.ts` (policy default)                                                                           | TERVERIFIKASI           |
| Meminta PDF/A-2u (`tagged: "pdfa2u"`), `creationDate` deterministik, header tabel diulang (`repeatHeader: true`), gagal jika satu baris tidak muat di satu halaman (`validateLayout`) | `pdfnative.ts`                                                                                            | TERVERIFIKASI           |
| Font Noto untuk Arab, Jepang, Korea, dan lainnya didaftarkan lewat `registerFonts`                                                                                                    | `pdfnative.ts`                                                                                            | TERVERIFIKASI           |
| Kepatuhan PDF/A keluaran tidak divalidasi: `git grep -il verapdf` kosong                                                                                                              | pencarian                                                                                                 | TERVERIFIKASI           |
| Uji konformansi memeriksa fingerprint dan hash deterministik untuk invoice multi-halaman serta nama Jepang/Korea                                                                      | `erp/runtime/worker/invoice-render-conformance.test.ts`                                                   | TERVERIFIKASI           |
| Worker render terisolasi untuk invoice, hanya evaluasi                                                                                                                                | `erp/runtime/worker/invoice-render-{isolated,child,child-protocol}.ts`, `invoice-evaluation.ts`; ADR-0122 | TERVERIFIKASI           |
| Route `GET /billing/invoices/:id/artifact` mengembalikan PDF, tetapi tidak didaftarkan di manifest produksi                                                                           | `erp/modules/billing/http.ts`, `BillingArtifactEvaluationHttpGroup`                                       | TERVERIFIKASI           |
| Typst (publishing), WeasyPrint, Puppeteer disebut sebagai profil; Krilla ditunda                                                                                                      | `docs/architecture/document-rendering.md`                                                                 | TERVERIFIKASI (dokumen) |
| Tidak ada kode Odin (`git ls-files '*.odin'` kosong; kata `odin` hanya muncul di data kata di `vendor/`)                                                                              | pencarian                                                                                                 | TERVERIFIKASI           |

### 3.2 Purchase Order: celah untuk vertical slice

| Celah                                                                                                                                                                                                                                                                                        | Bukti                                                                                                                     | Label         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Tidak ada mata uang di header maupun baris                                                                                                                                                                                                                                                   | `db/schema/procurement.ts`, `purchaseOrders`, `purchaseOrderLines`                                                        | TERVERIFIKASI |
| Uang `numeric(24,2)`, dua desimal dipatok di kontrak                                                                                                                                                                                                                                         | `db/schema/common.ts` `money`; `erp/modules/procurement/src/contract.ts` `requireExactMajorToMinor(…, 2)`                 | TERVERIFIKASI |
| Tidak ada posisi baris; pembacaan mengurutkan menurut `id` (UUIDv7)                                                                                                                                                                                                                          | `purchaseOrderLines`; `documents.ts` (`orderBy(asc(purchaseOrderLines.id))`)                                              | TERVERIFIKASI |
| Urutan `id` sama dengan urutan input pengguna                                                                                                                                                                                                                                                | tidak diuji                                                                                                               | ASUMSI        |
| Kuantitas bilangan bulat (`bigint`); satuan ada di `product.products.unit_of_measure`, tidak disalin ke baris                                                                                                                                                                                | `db/schema/procurement.ts`, `db/schema/product.ts`                                                                        | TERVERIFIKASI |
| Ada kode pajak per baris, tetapi total PO = Σ qty × harga; tidak ada nilai pajak tersimpan                                                                                                                                                                                                   | `purchaseOrderLineTerms.taxCodeId`; filter `total` di `contract.ts` `PurchaseOrder`                                       | TERVERIFIKASI |
| Tidak ada tanggal kirim, alamat kirim, gudang tujuan, atau termin bayar pada PO                                                                                                                                                                                                              | `purchaseOrders`                                                                                                          | TERVERIFIKASI |
| `PurchaseOrder` publik tidak membawa `legalEntityId`                                                                                                                                                                                                                                         | `contract.ts` `PurchaseOrder`                                                                                             | TERVERIFIKASI |
| `PurchaseOrderDocumentPayload` tidak memuat nomor PO, nama pemasok, nama/kode barang, atau mata uang                                                                                                                                                                                         | `erp/modules/procurement/src/document.ts`                                                                                 | TERVERIFIKASI |
| `makePurchaseOrderDocumentSnapshot` / `…Ast` diekspor, tanpa pemanggil non-test di `erp/`, `framework/`, `tooling/`                                                                                                                                                                          | `erp/modules/procurement/mod.ts`                                                                                          | TERVERIFIKASI |
| Modul procurement tidak melepas print layout                                                                                                                                                                                                                                                 | `erp/modules/procurement/manifest.ts` (tanpa `extensionPoints`)                                                           | TERVERIFIKASI |
| `number` dan `legal_entity_id` bisa null pada PO yang dikonfirmasi sebelum kolom itu ada; PO seperti itu tidak punya penerbit dan mata uang dasar. Komentar skema juga menyebut "pemasok tanpa legal entity", tetapi `party_relationships.legal_entity_id` NOT NULL, jadi komentar itu usang | `db/schema/procurement.ts` `purchaseOrders`; `db/schema/party.ts` `partyRelationships`                                    | TERVERIFIKASI |
| Nama dan alamat pemasok tidak dibekukan saat konfirmasi, sehingga cetak ulang bisa berbeda                                                                                                                                                                                                   | tidak ditemukan kolom snapshot di `db/schema/procurement.ts`                                                              | ASUMSI        |
| PO 200 baris diterima API (maks. 1000 elemen per koleksi)                                                                                                                                                                                                                                    | `framework/modules/http/src/contract.ts` `MaxApiCollectionItems`; `erp/modules/procurement/http.ts` `createPurchaseOrder` | TERVERIFIKASI |

Data pihak yang sudah ada dan bisa dipakai: `party.parties.name`, `party_addresses` (per `purpose`), `party_contacts`, `party_identifiers`, `party_bank_accounts`, `legal_entities` → organisasi (`db/schema/party.ts`) — **TERVERIFIKASI**. Logo tidak disimpan di mana pun: **TERVERIFIKASI (dokumen)**, `document-rendering.md` menyebut logo, blok alamat legal entity, dan bahasa dokumen belum dibangun.

### 3.3 Template / layout

- **TERVERIFIKASI** — `PrintLayoutSettings` hanya berisi `headerText` (≤500), `footerText` (≤1000), `fields` (≤40), `columns` (1–40), `paperSize` (A4|Letter) (`framework/modules/print-layouts/src/contract.ts`).
- **TERVERIFIKASI** — Per tenant, legal entity, dan `documentType`; versi immutable; sampai 8 layout bernama dengan aturan `customer` atau `when_printing` (`maxPrintLayouts`, `PrintLayoutRule`; ADR-0175).
- **TERVERIFIKASI** — Otorisasi ada di pemilik dokumen (`src/owner.ts`, `ownerPrintLayoutLayer`). Satu-satunya pemakai: `billing.customer_invoice` (`erp/modules/billing/manifest.ts`).
- **TERVERIFIKASI** — Yang menerapkan layout adalah lembar cetak browser (`apps/web/src/features/billing/printable-document.tsx`).

### 3.4 Export, email, storage

| Pernyataan                                                                                                                                                                     | Bukti                                                                           | Label         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ------------- |
| Artifact PDF disimpan sebagai `bytea` di PostgreSQL                                                                                                                            | `db/schema/billing.ts`, `invoiceArtifacts`, `importedArtifacts`                 | TERVERIFIKASI |
| Tidak ada object storage (`presigned`, `s3`, `object storage` di `*.ts` `erp/`, `framework/`, `apps/web/src`)                                                                  | pencarian                                                                       | TERVERIFIKASI |
| Tidak ditemukan export CSV/`Content-Disposition` di server; CSV dipakai untuk **impor**                                                                                        | pencarian; `framework/foundation/tabular`, `erp/runtime/spreadsheet`            | TERVERIFIKASI |
| Email invoice dengan lampiran PDF ada di modul komunikasi                                                                                                                      | `erp/modules/communication/src/invoice-service.ts`, `invoice-email-renderer.ts` | TERVERIFIKASI |
| Jalur email invoice tidak dikomposisikan di produksi: hanya `InvoiceCommunicationEvaluationLive` yang ada, dan tidak dipakai di `erp/runtime/layers.ts` maupun `worker/mod.ts` | `erp/modules/communication/{mod.ts,src/invoice-service.ts}`                     | TERVERIFIKASI |

### 3.5 Job queue dan messaging

- **TERVERIFIKASI** — Antrian `process.jobs` dengan lease, `lease_generation`, `fence_scope`, dan unik `(tenant, job_type, idempotency_key)` (`db/schema/process.ts`; `erp/modules/process/src/postgres.ts`). Port netral: `DurableJobEnqueuer` (`framework/foundation/jobs`).
- **TERVERIFIKASI** — Daftar `job_type` **tertutup** oleh constraint `process_jobs_type_check`. Job render baru butuh migrasi. `billing.invoice.render` sudah ada di daftar.
- **TERVERIFIKASI (dokumen)** — Posting produksi tidak meng-enqueue job render (ADR-0122; `erp/modules/billing/src/render-queue.ts`).
- **TERVERIFIKASI (dokumen)** — Fakta terkomit lewat outbox dengan PgQue (ADR-0182).

## 4. Auth, authorization, multi-tenant, audit log, API

### 4.1 Autentikasi

| Pernyataan                                                                                                    | Bukti                                                                  | Label           |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------------- |
| Token akses OIDC, hanya RS256; issuer, **satu** audience, `exp`, `iat`, `nbf` divalidasi                      | `erp/runtime/authentication/oidc.ts`, `makeOidcIdentityProvider`       | TERVERIFIKASI   |
| Web sudah memakai Authorization Code + PKCE S256                                                              | `apps/web/src/app/auth-client.ts`, `beginOidcLogin`, `finishOidcLogin` | TERVERIFIKASI   |
| Konfigurasi hanya menampung satu `clientId` dan satu `redirectUri`; klien desktop butuh perubahan             | `erp/runtime/config.ts`; `GET /auth/config`                            | TERVERIFIKASI   |
| Scope default `openid profile email` (tanpa `offline_access`), jadi belum ada jalur refresh token             | `config.ts`                                                            | TERVERIFIKASI   |
| Provider mengizinkan public client dengan redirect custom scheme                                              | bergantung pada ZITADEL / IdP pelanggan / Clerk                        | BELUM DIKETAHUI |
| Profil `transitional-local` dengan `POST /auth/dev/login` masih ada dan dipakai Compose                       | `erp/runtime/api/api.ts`, `deploy/entry/README.md`                     | TERVERIFIKASI   |
| Step-up dan emergency issuer belum ada di kode (`StepUpRequired                                               | emergency`di`framework/`, `erp/`)                                      | pencarian       | TERVERIFIKASI |
| `ServicePrincipal` / identitas mesin belum ada di kode (pencarian `ServicePrincipal` di `framework/`, `erp/`) | pencarian                                                              | TERVERIFIKASI   |

### 4.2 Authorization dan multi-tenant

- **TERVERIFIKASI** — Deny by default berbasis capability bisnis, contoh `procurement.purchase_order.read` (`erp/modules/procurement/src/capabilities.ts`).
- **TERVERIFIKASI** — `authorize` memfilter grant menurut user, tenant, dan capability saja (`framework/modules/authorization/src/postgres.ts`). Scope grant hanya literal `"tenant"` (`contract.ts` `DirectCapabilityGrant`, `role-contract.ts`).
- **TERVERIFIKASI** — Akibatnya, pemegang `purchase_order.read` dapat membaca semua PO di tenant; `getPurchaseOrder` tidak memeriksa legal entity (`erp/modules/procurement/src/postgres.ts`).
- **TERVERIFIKASI** — Tenant dipilih lewat header `x-tenant-id` (`TenantHeaders`), diperlakukan sebagai selektor tak tepercaya (`docs/architecture/api.md`). Tabel memakai composite key `(tenant_id, id)`.
- **TERVERIFIKASI** — `RelationshipEngine` (cek relasi objek) ada di `framework/modules/authorization/src/relationship.ts`, tetapi tidak dipakai domain mana pun dan tidak ada di `erp/runtime/layers.ts` (`git grep RelationshipEngine` hanya menemukan `mod.ts` dan `layers.ts` modul itu). Bisa dipakai untuk membatasi render dari `recordId`.
- **TERVERIFIKASI** — RLS tidak diimplementasikan (lihat Ringkasan 5). `docs/operations/database-roles.md` ("RLS Context") menuliskannya sebagai syarat.

### 4.3 Audit log

- **TERVERIFIKASI** — Tidak ditemukan tabel audit umum di `db/schema`. Yang ada khusus: `integration.external_governance_audit` dan `process.release_audits`; riwayat lain melekat pada tabel domain.
- **TERVERIFIKASI** — `authorization.md` ("Audit and Explainability") mensyaratkan bukti keputusan; pencarian `audit` di `framework/modules/authorization/src` kosong.
- **TERVERIFIKASI** — Tidak ada catatan siapa mencetak atau mengunduh dokumen (`git grep -niE 'printedAt|printed_at|downloadedAt|downloaded_at|print_log|download_log|print_count' -- db/schema erp framework apps/web/src` kosong).

### 4.4 Konvensi API dan versioning

| Pernyataan                                                                                                                                                                                                        | Bukti                                                                                         | Label                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------- |
| Effect `HttpApi`; handler tipis; error dipetakan ke Problem Details (RFC 9457)                                                                                                                                    | `erp/runtime/api/AGENTS.md`                                                                   | TERVERIFIKASI (dokumen) |
| Tanpa prefix versi (`/v1`, `/api/v`, `apiVersion` di `erp/runtime/api`)                                                                                                                                           | pencarian                                                                                     | TERVERIFIKASI           |
| Body maks. 1 MiB (membatasi publish template berisi font/gambar)                                                                                                                                                  | `erp/runtime/api/request-limits.ts`, `MAX_REQUEST_BODY_BYTES`                                 | TERVERIFIKASI           |
| Teks ≤ 4096, koleksi ≤ 1000                                                                                                                                                                                       | `framework/modules/http/src/contract.ts`                                                      | TERVERIFIKASI           |
| Tidak ada konfigurasi CORS di `erp/runtime`, `framework/modules/http` (penting jika desktop memakai webview)                                                                                                      | pencarian `cors`                                                                              | TERVERIFIKASI           |
| Konfirmasi PO memakai `idempotencyKey`; pembuatan PO tidak punya                                                                                                                                                  | `contract.ts` `ConfirmPurchaseOrderInput`; `http.ts`                                          | TERVERIFIKASI           |
| Kontrak integrasi eksternal membawa `version`, `stability`, `compatibility_range`; event eksternal juga berversi. Standar eksternal masuk lewat adapter berversi, tidak pernah menjadi skema persistence internal | `docs/architecture/integration-architecture.md`; ADR-0013                                     | TERVERIFIKASI (dokumen) |
| Kontrak dokumen berversi lewat `schemaVersion` pada snapshot (invoice memakai `"2"`)                                                                                                                              | `DocumentSnapshotInput.schemaVersion`; constraint `issued_snapshot` di `db/schema/billing.ts` | TERVERIFIKASI           |

## 5. Dipakai ulang, harus dibuat, penghambat

### 5.1 Bisa dipakai ulang

| Komponen                                                         | Untuk                                                  | Label         |
| ---------------------------------------------------------------- | ------------------------------------------------------ | ------------- |
| `DocumentSnapshot`, checksum, `render_fingerprint`               | Dasar Document Data Contract dan reproduksibilitas     | ASUMSI        |
| Policy batas dan `validateLayout`                                | Pengaman render job                                    | ASUMSI        |
| Antrian `process.jobs` + fencing; pola worker terisolasi invoice | Render job                                             | ASUMSI        |
| Pola `ownerPrintLayoutLayer` dan `extensionPoints`               | Tiap modul melepas field dan template miliknya sendiri | ASUMSI        |
| PKCE S256 dan `/auth/config`                                     | Login desktop                                          | ASUMSI        |
| Effect `HttpApi` + OpenAPI                                       | Schema, sample data, publish, job                      | ASUMSI        |
| `FinancialMajorAmount` (string desimal)                          | Uang di kontrak                                        | TERVERIFIKASI |
| `getPrintedBillingDocument` / `PrintedDocument`                  | Pola perakitan data dari ID di server                  | ASUMSI        |
| `RelationshipEngine` (belum dipakai)                             | Membatasi akses per objek saat render                  | ASUMSI        |

### 5.2 Harus dibuat

Semua butir ini **ASUMSI** (rancangan rinci ada di Langkah 2):

1. Document Data Contract (JSON Schema) berversi per tipe dokumen.
2. Read model dokumen per modul pemilik, mulai dari PO lengkap: nomor, pihak, alamat, baris berposisi, nama barang, satuan, mata uang, pajak.
3. Penyimpanan template berversi untuk format native, di luar `PrintLayoutSettings`.
4. Endpoint schema, sample data sintetis, publish template, render job, unduh artifact.
5. Aktivasi render job dan artifact store (lewat gate ADR-0122), plus jejak audit render/unduh.
6. Client OIDC kedua (desktop), redirect custom scheme, penanganan refresh token.
7. Aplikasi desktop dan engine layout/pratinjau (repo terpisah).
8. Importer XDP satu arah.

### 5.3 Penghambat

| #   | Penghambat                                                                                           | Mengapa menghambat                                                                                                      | Label                   |
| --- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| 1   | ADR-0173 (setting tertutup) dan `document-rendering.md` baris 86 ("Preview/designer UI: `apps/web`") | Designer desktop dengan desain bebas butuh ADR baru. ADR-0173 sendiri mencatat risiko "tenants expect a full designer". | TERVERIFIKASI (dokumen) |
| 2   | Gate aktivasi rendering (ADR-0122) belum lolos                                                       | Tidak boleh ada job produksi, artifact produksi, atau route PDF produksi                                                | TERVERIFIKASI (dokumen) |
| 3   | Data PO tidak lengkap (§3.2)                                                                         | Kontrak PO "berdasarkan data yang benar-benar ada" akan tanpa mata uang                                                 | TERVERIFIKASI           |
| 4   | Otorisasi hanya setingkat tenant                                                                     | Render dari `recordId` mewarisi akses seluruh tenant                                                                    | TERVERIFIKASI           |
| 5   | Tanpa RLS dan tanpa audit umum                                                                       | Batas tenant hanya di query aplikasi; akses dokumen tidak terlacak                                                      | TERVERIFIKASI           |
| 6   | Body 1 MiB                                                                                           | Aset template butuh jalur upload tersendiri atau batas per route                                                        | ASUMSI                  |
| 7   | Belum ada sampel XDP (`git ls-files '*.xdp' '*.xfa'` kosong)                                         | Kompatibilitas SAP tidak bisa dinilai                                                                                   | TERVERIFIKASI           |

## 6. Perbedaan yang harus dilaporkan

### 6.1 Kode berbeda dengan dokumentasi (semua TERVERIFIKASI)

| Dokumen                                                                      | Kode                                                                                                                            | Dampak                                                                                                                                          |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| ADR-0173 butir 1: PO salah satu dari dua tipe pertama                        | `procurement/manifest.ts` tanpa `extensionPoints`                                                                               | PO tidak bisa diberi layout                                                                                                                     |
| ADR-0173 butir 2: `framework/documents`                                      | `framework/modules/print-layouts`                                                                                               | Nama usang di ADR                                                                                                                               |
| ADR-0173 butir 3: logo, alamat, bahasa                                       | `PrintLayoutSettings` tidak punya (`document-rendering.md` sudah mengakuinya)                                                   | Belum dibangun                                                                                                                                  |
| `document-rendering.md`: node Stack, Row, Grid, Repeat, Header, Footer, dst. | `DocumentNode` hanya 9 jenis                                                                                                    | Dokumen berstatus target                                                                                                                        |
| `procurement/RULES.md` (±baris 244): model saat ini tidak punya tax          | `purchase_order_line_terms.tax_code_id`                                                                                         | Aturan usang                                                                                                                                    |
| `PRC-PO-1`: order terkonfirmasi tidak bisa berubah                           | Trigger `20260822032204` tidak melindungi `number` dan `legal_entity_id` saat cancel; `purchase_order_line_terms` tanpa trigger | Fakta yang dicetak bisa berubah di level database                                                                                               |
| API menerima 1000 baris per order                                            | `ComputeTaxInput` membatasi 500 (`erp/modules/tax/src/contract.ts`)                                                             | Supplier bill atau invoice di atas 500 baris gagal saat diposting (`billing` `post` memanggil `computeTax`); drafting PO tidak menghitung pajak |
| `README.md`: lokalisasi Indonesia termasuk modul di `erp/modules/`           | Ada di `extensions/localization_id`                                                                                             | Dokumen usang                                                                                                                                   |
| `api.md`: pemeriksaan scope dan relasi objek                                 | Grant hanya tenant; `getPurchaseOrder` hanya capability                                                                         | Celah akses antar legal entity                                                                                                                  |
| `api.md`: hanya menerima token OIDC                                          | `transitional-local` + `/auth/dev/login` (dokumen identitas menyebutnya belum diubah)                                           | Profil lokal masih hidup                                                                                                                        |
| `AGENTS.md`, `identity-and-principals.md`, `database-roles.md`: RLS          | Tidak ada policy                                                                                                                | Pertahanan berlapis belum ada                                                                                                                   |
| `ARCHITECTURE.md:70`: `extensions/` "empty until one exists"                 | `helpdesk`, `localization_id`                                                                                                   | Dokumen usang                                                                                                                                   |

Tidak ada yang saya perbaiki, karena fase ini hanya boleh menulis di `docs/document-designer/`.

### 6.2 Repo berbeda dengan prompt

| Prompt                              | Kenyataan                                                                                                                             | Label                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| "Baca … CLAUDE.md"                  | `CLAUDE.md` tidak ada; yang berlaku `AGENTS.md`                                                                                       | TERVERIFIKASI           |
| Aktivasi `novaform://`              | `git grep -il novaform` kosong; produk bernama tumaata                                                                                | TERVERIFIKASI           |
| Bandingkan Typst dengan engine Odin | Repo sudah memilih `pdfnative` sebagai default transaksional (usulan) dan Typst untuk publishing; `pdfnative` perlu ikut dibandingkan | TERVERIFIKASI (dokumen) |
| Designer standalone                 | Dokumen rendering menempatkan designer di `apps/web`                                                                                  | TERVERIFIKASI (dokumen) |
| Sampel XDP: `[ISI PATH…]`           | Placeholder belum diisi                                                                                                               | TERVERIFIKASI           |

## 7. Pertanyaan yang menentukan desain

| #   | Pertanyaan                                                                                                                        | Usulan saya                                                                                                                             |
| --- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Designer **menggantikan** print-layouts atau **berdampingan**?                                                                    | Berdampingan: setting tertutup tetap untuk tenant biasa; template Designer jadi jenis kedua lewat ADR baru yang mengamendemen ADR-0173. |
| 2   | Mata uang PO: diturunkan dari mata uang dasar legal entity, atau field baru di PO?                                                | Turunkan untuk slice pertama dan tolak render PO tanpa legal entity; field baru menyusul sebagai perubahan domain tersendiri.           |
| 3   | Data PO dibekukan saat konfirmasi (seperti invoice), atau dibaca langsung saat cetak ulang?                                       | Dibekukan saat konfirmasi.                                                                                                              |
| 4   | Pratinjau desktop harus identik dengan PDF server? Render resmi tetap di worker Tumaata di bawah gate ADR-0122?                   | Ya untuk keduanya: satu engine yang sama di dua tempat. Ini paling menentukan pilihan engine.                                           |
| 5   | "Aktivasi" lewat `novaform://` artinya apa: membuka app dari ERP, callback OAuth, atau aktivasi lisensi? NovaForm nama produknya? | Membuka app dan callback OAuth; tanpa lisensi.                                                                                          |
| 6   | Di mana sampel XDP, atau tulis "belum ada"?                                                                                       | Jika belum ada, `04-sap-migration.md` hanya berisi daftar sampel yang harus dikumpulkan.                                                |

Langkah 2–4 dan roadmap menunggu jawaban atas pertanyaan di atas.
