# Document Designer — Langkah 2: Batas, Kontrak, dan Arsitektur

- Tanggal: 2026-12-24. Basis: `main` `f95e14e6`.
- Status: rancangan untuk disetujui. Belum ada kode, migrasi, atau ADR yang dibuat.
- Label: **semua butir rancangan adalah ASUMSI (usulan)** kecuali ditandai **TERVERIFIKASI** (fakta repo) atau **BELUM DIKETAHUI**.

> **Diputuskan di [ADR-0235](../decisions/0235-design-documents-with-one-wasm-layout-engine.md)
> (2026-12-25).** Designer adalah halaman web, bukan aplikasi desktop, karena engine berjalan sebagai WASM di
> browser dan pratinjau tidak perlu server. Layout cetak menyebut versi template yang terbit. Login
> native, `tumaata://`, installer, dan pratinjau lewat server di bawah ini tidak lagi berlaku.

## 1. Keputusan yang sudah Anda tetapkan

1. Template Designer berdampingan dengan print-layouts, lewat ADR baru yang mengamendemen ADR-0173.
2. Tanpa script dan formula di template. Server menghitung; renderer tidak menghitung pajak.
3. Mata uang PO eksplisit, tidak diturunkan diam-diam. Baris punya posisi, satuan, dan nilai pajak.
4. Data dibekukan saat konfirmasi; draft dibaca langsung dan diberi tanda DRAFT.
5. Preview final memakai engine yang sama dengan PDF resmi, lewat server.
6. Skema `tumaata://` untuk membuka app; login Authorization Code + PKCE dengan redirect loopback.

## 2. Batas sistem

```mermaid
flowchart LR
  subgraph Desktop["Repo terpisah: tumaata-designer"]
    UI[Kanvas designer<br/>layout perkiraan]
    IMP[Importer XDP<br/>lokal]
    KC[(Keychain OS)]
  end
  IdP[IdentityProvider OIDC]
  subgraph Tumaata["Repo tumaata"]
    API[API /designer/v1]
    TPL[framework/modules/document-templates]
    OWN[Modul pemilik<br/>procurement, billing, ...]
    Q[(process.jobs)]
    W[Worker render terisolasi<br/>engine + compiler template]
    DB[(PostgreSQL)]
  end
  UI -->|HTTPS + bearer| API
  UI -->|system browser, PKCE| IdP
  UI --- KC
  IMP --> UI
  ERP[apps/web] -->|tumaata://| UI
  ERP --> API
  API --> TPL
  API --> OWN
  API --> Q
  Q --> W
  TPL --> DB
  OWN --> DB
  W --> DB
```

- Designer tidak mengakses database. Satu-satunya jalur adalah HTTP API.
- Designer tidak punya renderer PDF. Kanvasnya hanya perkiraan; yang resmi adalah PDF dari server.
- **Core engine** (kontrak template, compiler template → AST, adapter renderer) ada di `framework/foundation/document-rendering` dan `framework/platform/document-rendering`. Ia tidak mengenal PO atau invoice; ia menerima JSON data yang lolos sebuah JSON Schema. `framework/` memang dilarang mengimpor `erp/` (TERVERIFIKASI: `AGENTS.md`, `boundary:lint`).
- Perakitan data milik modul pemilik (`erp/modules/<pemilik>`), bukan generic documents authority (mengikuti pola `ownerPrintLayoutLayer`; TERVERIFIKASI: `framework/modules/print-layouts/src/owner.ts`).

## 3. Perubahan domain Purchase Order (sebelum vertical slice)

[ADR-0188](../decisions/0188-record-purchase-order-facts-at-issuance.md) menetapkan perubahan ini lebih rinci. Jika berbeda dengan bagian ini, ADR-0188 yang berlaku.

### 3.1 Bisakah PO dalam mata uang asing?

**Tidak dengan aman, saat ini.** TERVERIFIKASI:

- `purchaseOrders`, `purchaseOrderLines`, dan `supplierPrices` tidak punya kolom mata uang (`db/schema/procurement.ts`).
- Multi-currency masih terbuka: ADR-0036 ("require a later superseding decision"), ADR-0130 (D6), ADR-0184 (batas yang diketahui).
- Billing menolak mata uang order penjualan yang beda dari mata uang dasar legal entity (`BIL-ISSUE-1`).

Harga pemasok dalam USD bisa saja diketik hari ini, dan sistem akan memperlakukannya sebagai mata uang dasar tanpa jejak. Itu alasan data lama tidak boleh diisi otomatis (§3.4).

### 3.2 Field baru

| Tabel                                   | Kolom                                                                     | Aturan                                                                                                                                                                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `procurement.purchase_orders`           | `currency text`                                                           | ISO 4217. Wajib dikirim pemanggil untuk PO baru (UI boleh mengisi awal dengan mata uang dasar, **terlihat** oleh pengguna). Selama D6 terbuka, konfirmasi ditolak jika beda dari mata uang dasar legal entity pemasok. |
| `procurement.supplier_prices`           | `currency text`                                                           | Sama. Draft menolak harga yang mata uangnya beda dari PO.                                                                                                                                                              |
| `procurement.purchase_order_lines`      | `position integer`                                                        | Unik per order, mulai 1, ditetapkan server menurut urutan input.                                                                                                                                                       |
| `procurement.purchase_order_lines`      | `unit_of_measure text`                                                    | Disalin dari `product.products.unit_of_measure` saat draft dibuat. Satuan produk bisa diubah (TERVERIFIKASI: `product/src/contract.ts`), jadi harus disalin.                                                           |
| `procurement.purchase_order_line_terms` | `tax_rate`, `net_amount`, `tax_amount`                                    | Dihitung `TaxService.computeTax`. Draft: perkiraan. Konfirmasi: dihitung ulang lalu dibekukan.                                                                                                                         |
| `procurement.purchase_orders`           | `tax_total`, `grand_total`                                                | `total` **tetap sebelum pajak**: trigger database, ambang approval, dan event `purchase_order.confirmed` memakainya (TERVERIFIKASI).                                                                                   |
| `procurement.purchase_orders`           | `issued_snapshot jsonb`, `template_version_id`, `print_layout_version_id` | Ditulis di transaksi konfirmasi, mengikuti pola `billing.invoices`. Paling banyak satu dari dua id versi terisi.                                                                                                       |

Aturan pajak:

- Pembulatan yang berlaku: half up per baris, lalu dijumlah per kode (TERVERIFIKASI: `tax/src/tax-decisions.ts` `computeTaxLines`).
- Tanggal tarif untuk PO: tanggal konfirmasi. **Perlu konfirmasi Anda/bisnis.** Supplier bill memakai tanggal pajaknya sendiri, jadi pajaknya bisa berbeda dari PO.
- Cetakan PO memberi label **"estimasi pajak"** pada nilai pajak; pajak yang mengikat ditentukan saat invoice. Label ini teks template bawaan, bukan data kontrak. Referensi: ERP lain tidak punya satu aturan baku untuk tanggalnya ([AX 2012 membuatnya bisa diatur](https://technet.microsoft.com/EN-US/library/aa556805.aspx), [pajak PO dan invoice bisa berbeda](https://technet.microsoft.com/en-us/library/hh292600.aspx), [forum SAP](https://archive.sap.com/discussions/thread/3814541); ringkasan pencarian). Aturan pajak Indonesia BELUM DIKETAHUI.
- Baris tanpa row di `line_terms` berarti "pajak tidak tercatat", bukan 0,00. Jalur lama `createPurchaseOrder` tidak menulis terms (TERVERIFIKASI: satu-satunya `insert(purchaseOrderLineTerms)` ada di `draftPurchaseOrder`, `documents.ts`); jalur itu harus ikut menulis atau dihapus.
- **Temuan:** `ComputeTaxInput` membatasi 500 baris, API menerima 1000 (TERVERIFIKASI: `tax/src/contract.ts`, `MaxApiCollectionItems`). Karena pajak dibulatkan per baris, perhitungan bisa dipecah per 500 tanpa mengubah hasil.
- `createPurchaseOrder` dan `draftPurchaseOrder` sama-sama harus diubah. Payload API jadi mewajibkan `currency`: ini perubahan yang memutus klien lama.
- Pemeriksaan mata uang terjadi **saat draft dan saat pengajuan approval** (`draftPurchaseOrder`, `requestPurchaseApproval`), bukan hanya saat konfirmasi: `PRC-DRAFT-1` mengajukan approval saat draft, sehingga total mata uang asing akan dibandingkan dengan ambang mata uang dasar.
- Event `purchase_order.confirmed` v1 membawa `total` tanpa mata uang. Menambah mata uang butuh versi event baru.

### 3.3 Pembekuan saat konfirmasi

- Isi snapshot = dokumen data kontrak §4 (penerbit, pemasok, alamat, baris, pajak, total), plus `checksum`.
- Konfirmasi sudah memanggil `party.getRelationship` dengan principal pengguna (TERVERIFIKASI). Membekukan nama, alamat, dan produk menambah kebutuhan capability baca milik Party, Product, dan Tax. Peran yang boleh konfirmasi tetapi tidak punya capability itu akan gagal. Usulan: modul pemilik data menyediakan query "fakta untuk penerbitan" yang diotorisasi oleh konfirmasi PO, diputuskan di ADR.
- `PRC-DOC-1` ("unconfirmed order is not rendered") harus diubah:
  - draft: data langsung, watermark **DRAFT**, tidak disimpan sebagai artifact resmi;
  - confirmed: dari snapshot;
  - cancelled: dari snapshot, watermark **DIBATALKAN**.
- Constraint database harus ikut: `issued_snapshot`, `currency`, `tax_total`, `grand_total`, `template_version_id`, `print_layout_version_id` masuk daftar kolom yang tidak boleh berubah saat `confirmed → cancelled`.

**Celah yang sudah ada** (TERVERIFIKASI: `db/migrations/20260822032204_protect_cancelled_purchase_orders`): saat cancel, trigger tidak melindungi `number` dan `legal_entity_id`; tidak ada trigger pada `purchase_order_line_terms`, sehingga kode pajak order terkonfirmasi bisa diubah di level database. Dikerjakan sebagai S4 (§8).

### 3.4 Data lama dan backfill

Prinsip: **baris beku tidak ditulisi tebakan.** Kolom baru nullable untuk data lama; `NOT NULL` untuk data baru ditegakkan dengan check pada transisi konfirmasi.

| Data              | Draft                                                     | Confirmed/cancelled lama                                                                                                                         |
| ----------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `currency`        | Pengguna wajib memilih sebelum konfirmasi                 | Tetap NULL = "tidak tercatat". Opsional: tabel terpisah `purchase_order_currency_attestations` (siapa, kapan, dasar), tanpa menyentuh baris beku |
| `position`        | Migrasi mengisi menurut `id`, terlihat sebelum konfirmasi | NULL; diurutkan menurut `id`, nomor baris tidak dicetak                                                                                          |
| `unit_of_measure` | Diisi dari produk, terlihat sebelum konfirmasi            | NULL; tidak diambil dari produk (bisa sudah berubah). Baris penerimaan yang punya `unitOfMeasure` hanya jadi informasi pendukung                 |
| Nilai pajak       | Dihitung ulang                                            | NULL = "tidak tercatat"                                                                                                                          |
| `issued_snapshot` | Dibuat saat konfirmasi                                    | Tidak dibuat                                                                                                                                     |

Laporan yang dijalankan sebelum migrasi: jumlah per tenant/legal entity untuk draft, confirmed, cancelled; yang tanpa `number`; yang tanpa `legal_entity_id`; yang sudah punya receipt atau bill (sebagai bukti untuk attestasi, bukan pengisian otomatis).

**Harga pemasok lama** (`supplier_prices`): `currency` tetap NULL. Harga tanpa mata uang tidak dipakai; draft gagal dengan error yang menyebut harganya, sampai seseorang dengan `supplier_price.configure` menyimpan ulang harga itu dengan mata uang (atau memakai harga eksplisit di baris). Sediakan daftar dan konfirmasi massal yang menampilkan setiap harga dan tercatat di audit.

**PO terkonfirmasi lama dengan `currency` NULL** tetap bisa diterima dan ditagih seperti hari ini (dalam mata uang dasar, perilaku yang tidak berubah). Aturan mata uang hanya berlaku untuk draft, approval, dan konfirmasi baru.

**Penanganan PO lama saat dicetak:**

| Kasus                                                    | Penanganan                                                                                                                                                           |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tanpa `legal_entity_id` (dikonfirmasi sebelum kolom ada) | PDF resmi ditolak: tidak ada penerbit yang sah. Hanya salinan tidak resmi dengan penerbit "tidak tercatat". Jika belum ada receipt, bisa dibatalkan dan dibuat ulang |
| Ada legal entity, tanpa snapshot                         | PDF resmi ditolak. Boleh "SALINAN TIDAK RESMI" berwatermark, data pihak dibaca saat cetak, field tak tercatat ditulis "tidak tercatat", tidak disimpan, masuk audit  |
| Tanpa `number`                                           | Dicetak "tanpa nomor". Nomor tidak dialokasikan mundur (seri gapless)                                                                                                |

Catatan: komentar di `db/schema/procurement.ts` menyebut `number` null untuk pemasok tanpa legal entity, padahal `party_relationships.legal_entity_id` NOT NULL (TERVERIFIKASI). Komentar itu usang.

## 4. Document Data Contract

### 4.1 Aturan

- Sumber kanonik: **Effect Schema** di modul pemilik; JSON Schema draft 2020-12 diturunkan dengan `Schema.toJsonSchemaDocument` (TERVERIFIKASI: tersedia di `effect`; ADR-0024).
- Identitas: `contract.type` = `owner.document` (sama dengan `PrintLayoutDocumentType`), `contract.version` integer.
- Menambah field opsional = versi minor di metadata; menghapus, mengganti nama, atau mengubah arti = versi baru. Template menunjuk satu versi. Server tetap merakit versi lama selama ada template aktif atau snapshot yang memakainya.
- Uang: `{ "amount": "<desimal>", "currency": "<ISO 4217>" }`. Amount string 2 desimal (batas domain saat ini).
- Kuantitas dan tarif juga string, tanpa floating point.
- Field wajib tidak pernah diisi tebakan. `null` hanya muncul di tempat yang diizinkan varian (§4.4) dan berarti "belum ada" (draft) atau "tidak tercatat" (data lama). Status pajak tidak pernah dinyatakan dengan `null`.

### 4.2 Asal field

| Field                                                         | Sumber                                                  | Status                                       |
| ------------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------- |
| `document.id`, `status`, `number`, `confirmedAt`              | `procurement.purchase_orders`                           | ADA                                          |
| `document.currency`                                           | kolom baru                                              | DIRENCANAKAN                                 |
| `issuer.name`                                                 | `party.legal_entities` → `party.parties.name`           | ADA                                          |
| `issuer.address`, `supplier.address`                          | `party.party_addresses` (`purpose`, `is_primary`)       | ADA; bisa kosong                             |
| `issuer/supplier.identifiers`                                 | `party.party_identifiers`                               | ADA; skema mana yang dicetak BELUM DIKETAHUI |
| `supplier.name`                                               | `supplier_accounts` → `party_relationships` → `parties` | ADA                                          |
| `lines[].item.code/name`                                      | `product.products`                                      | ADA                                          |
| `lines[].quantity`, `unitPrice`                               | `purchase_order_lines`                                  | ADA                                          |
| `lines[].position`, `unit`                                    | kolom baru                                              | DIRENCANAKAN                                 |
| `lines[].tax.code`                                            | `line_terms.tax_code_id` → `tax`                        | ADA                                          |
| `lines[].netAmount`, `tax.rate`, `tax.amount`, `totals` pajak | kolom baru                                              | DIRENCANAKAN                                 |
| `totals.net`                                                  | `purchase_orders.total`                                 | ADA                                          |

Tanggal kirim, alamat kirim, gudang, termin bayar, catatan, dan logo **tidak ada** di model PO, jadi tidak masuk v1.

### 4.3 Contoh lengkap: `procurement.purchase_order` v1

Semua data sintetis. Angka dihitung dengan skrip memakai aturan `computeTaxLines` (kode dan tarif pajak hanya contoh).

```json
{
  "contract": {
    "type": "procurement.purchase_order",
    "version": 1
  },
  "provenance": {
    "source": "snapshot",
    "capturedAt": "2026-12-24T03:00:00.000Z"
  },
  "document": {
    "id": "0199a000-0000-7000-8000-000000000001",
    "status": "confirmed",
    "number": "PO/2026/000001",
    "confirmedAt": "2026-12-24T03:00:00.000Z",
    "currency": "IDR"
  },
  "issuer": {
    "legalEntityId": "0199a000-0000-7000-8000-000000000010",
    "name": "PT Contoh Pembeli",
    "address": {
      "line1": "Jalan Contoh 1",
      "line2": null,
      "city": "Jakarta",
      "region": "DKI Jakarta",
      "postalCode": "10110",
      "countryCode": "ID"
    },
    "identifiers": [
      {
        "scheme": "tax_id",
        "value": "00.000.000.0-000.000"
      }
    ]
  },
  "supplier": {
    "accountId": "0199a000-0000-7000-8000-000000000020",
    "name": "CV Contoh Pemasok",
    "address": {
      "line1": "Jalan Sintetis 2",
      "line2": "Blok B",
      "city": "Bandung",
      "region": "Jawa Barat",
      "postalCode": "40111",
      "countryCode": "ID"
    },
    "identifiers": []
  },
  "lines": [
    {
      "id": "0199a000-0000-7000-8000-000000000101",
      "position": 1,
      "item": {
        "id": "0199a000-0000-7000-8000-000000000201",
        "code": "SKU-001",
        "name": "Kertas A4 80 gsm"
      },
      "quantity": "10",
      "unit": "BOX",
      "unitPrice": {
        "amount": "125000.00",
        "currency": "IDR"
      },
      "netAmount": {
        "amount": "1250000.00",
        "currency": "IDR"
      },
      "tax": {
        "status": "taxed",
        "code": "PPN11",
        "rate": "11.0000",
        "amount": {
          "amount": "137500.00",
          "currency": "IDR"
        }
      }
    },
    {
      "id": "0199a000-0000-7000-8000-000000000102",
      "position": 2,
      "item": {
        "id": "0199a000-0000-7000-8000-000000000202",
        "code": "SKU-002",
        "name": "Toner hitam"
      },
      "quantity": "3",
      "unit": "PCS",
      "unitPrice": {
        "amount": "40000.50",
        "currency": "IDR"
      },
      "netAmount": {
        "amount": "120001.50",
        "currency": "IDR"
      },
      "tax": {
        "status": "taxed",
        "code": "PPN11",
        "rate": "11.0000",
        "amount": {
          "amount": "13200.17",
          "currency": "IDR"
        }
      }
    },
    {
      "id": "0199a000-0000-7000-8000-000000000103",
      "position": 3,
      "item": {
        "id": "0199a000-0000-7000-8000-000000000203",
        "code": "SKU-003",
        "name": "Map arsip"
      },
      "quantity": "5",
      "unit": "PCS",
      "unitPrice": {
        "amount": "15000.00",
        "currency": "IDR"
      },
      "netAmount": {
        "amount": "75000.00",
        "currency": "IDR"
      },
      "tax": {
        "status": "untaxed"
      }
    }
  ],
  "taxSummary": [
    {
      "code": "PPN11",
      "rate": "11.0000",
      "base": {
        "amount": "1370001.50",
        "currency": "IDR"
      },
      "amount": {
        "amount": "150700.17",
        "currency": "IDR"
      }
    }
  ],
  "totals": {
    "net": {
      "amount": "1445001.50",
      "currency": "IDR"
    },
    "tax": {
      "amount": "150700.17",
      "currency": "IDR"
    },
    "gross": {
      "amount": "1595701.67",
      "currency": "IDR"
    }
  }
}
```

Status pajak per baris selalu eksplisit: `taxed`, `untaxed` (tanpa kode pajak), atau `not_recorded` (hanya draft lama dan salinan tidak resmi).

### 4.4 JSON Schema v1

Diturunkan dari Effect Schema dengan `Schema.toJsonSchemaDocument`, dan contoh §4.3 di-decode dengan skema yang sama (TERVERIFIKASI untuk skema usulan ini; skema belum ada di kode repo). Tiga varian, dibedakan oleh `provenance.source`:

| Varian            | Dipakai untuk                    | Yang boleh `null`                                                                            |
| ----------------- | -------------------------------- | -------------------------------------------------------------------------------------------- |
| `snapshot`        | PDF resmi (confirmed, cancelled) | hanya alamat dan sebagian isinya                                                             |
| `live_draft`      | Draft, watermark DRAFT           | `currency` (draft lama), `position`, `unit`, pajak; `number` dan `confirmedAt` selalu `null` |
| `unofficial_copy` | PO lama tanpa snapshot           | `number`, `currency`, `issuer`, `position`, `unit`, pajak                                    |

Aturan silang yang tidak bisa dinyatakan JSON Schema (total = jumlah baris, satu mata uang per dokumen) ditegakkan di server.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "urn:tumaata:contract:procurement.purchase_order:1",
  "anyOf": [
    {
      "$ref": "#/$defs/OfficialDocument"
    },
    {
      "$ref": "#/$defs/DraftDocument"
    },
    {
      "$ref": "#/$defs/UnofficialCopy"
    }
  ],
  "$defs": {
    "Address": {
      "type": "object",
      "properties": {
        "line1": {
          "type": "string"
        },
        "line2": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "null"
            }
          ]
        },
        "city": {
          "type": "string"
        },
        "region": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "null"
            }
          ]
        },
        "postalCode": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "null"
            }
          ]
        },
        "countryCode": {
          "type": "string"
        }
      },
      "required": ["line1", "line2", "city", "region", "postalCode", "countryCode"],
      "additionalProperties": true
    },
    "Issuer": {
      "type": "object",
      "properties": {
        "legalEntityId": {
          "type": "string",
          "pattern": "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|[fF]{8}-[fF]{4}-[fF]{4}-[fF]{4}-[fF]{12})$",
          "format": "uuid"
        },
        "name": {
          "type": "string"
        },
        "address": {
          "anyOf": [
            {
              "$ref": "#/$defs/Address"
            },
            {
              "type": "null"
            }
          ]
        },
        "identifiers": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "scheme": {
                "type": "string"
              },
              "value": {
                "type": "string"
              }
            },
            "required": ["scheme", "value"],
            "additionalProperties": true
          }
        }
      },
      "required": ["legalEntityId", "name", "address", "identifiers"],
      "additionalProperties": true
    },
    "Supplier": {
      "type": "object",
      "properties": {
        "accountId": {
          "type": "string",
          "pattern": "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|[fF]{8}-[fF]{4}-[fF]{4}-[fF]{4}-[fF]{12})$",
          "format": "uuid"
        },
        "name": {
          "type": "string"
        },
        "address": {
          "anyOf": [
            {
              "$ref": "#/$defs/Address"
            },
            {
              "type": "null"
            }
          ]
        },
        "identifiers": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "scheme": {
                "type": "string"
              },
              "value": {
                "type": "string"
              }
            },
            "required": ["scheme", "value"],
            "additionalProperties": true
          }
        }
      },
      "required": ["accountId", "name", "address", "identifiers"],
      "additionalProperties": true
    },
    "Item": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|[fF]{8}-[fF]{4}-[fF]{4}-[fF]{4}-[fF]{12})$",
          "format": "uuid"
        },
        "code": {
          "type": "string"
        },
        "name": {
          "type": "string"
        }
      },
      "required": ["id", "code", "name"],
      "additionalProperties": true
    },
    "Money": {
      "type": "object",
      "properties": {
        "amount": {
          "type": "string"
        },
        "currency": {
          "type": "string"
        }
      },
      "required": ["amount", "currency"],
      "additionalProperties": true
    },
    "Line": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|[fF]{8}-[fF]{4}-[fF]{4}-[fF]{4}-[fF]{12})$",
          "format": "uuid"
        },
        "item": {
          "$ref": "#/$defs/Item"
        },
        "quantity": {
          "type": "string"
        },
        "position": {
          "type": "integer",
          "maximum": 9007199254740991,
          "exclusiveMinimum": 0
        },
        "unit": {
          "type": "string"
        },
        "unitPrice": {
          "$ref": "#/$defs/Money"
        },
        "netAmount": {
          "$ref": "#/$defs/Money"
        },
        "tax": {
          "anyOf": [
            {
              "type": "object",
              "properties": {
                "status": {
                  "type": "string",
                  "enum": ["taxed"]
                },
                "code": {
                  "type": "string"
                },
                "rate": {
                  "type": "string"
                },
                "amount": {
                  "$ref": "#/$defs/Money"
                }
              },
              "required": ["status", "code", "rate", "amount"],
              "additionalProperties": true
            },
            {
              "type": "object",
              "properties": {
                "status": {
                  "type": "string",
                  "enum": ["untaxed"]
                }
              },
              "required": ["status"],
              "additionalProperties": true
            }
          ]
        }
      },
      "required": ["id", "item", "quantity", "position", "unit", "unitPrice", "netAmount", "tax"],
      "additionalProperties": true
    },
    "OfficialDocument": {
      "type": "object",
      "properties": {
        "contract": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": ["procurement.purchase_order"]
            },
            "version": {
              "type": "number",
              "enum": [1]
            }
          },
          "required": ["type", "version"],
          "additionalProperties": true
        },
        "provenance": {
          "type": "object",
          "properties": {
            "source": {
              "type": "string",
              "enum": ["snapshot"]
            },
            "capturedAt": {
              "type": "string"
            }
          },
          "required": ["source", "capturedAt"],
          "additionalProperties": true
        },
        "document": {
          "type": "object",
          "properties": {
            "id": {
              "type": "string",
              "pattern": "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|[fF]{8}-[fF]{4}-[fF]{4}-[fF]{4}-[fF]{12})$",
              "format": "uuid"
            },
            "status": {
              "type": "string",
              "enum": ["confirmed", "cancelled"]
            },
            "number": {
              "type": "string"
            },
            "confirmedAt": {
              "type": "string"
            },
            "currency": {
              "type": "string"
            }
          },
          "required": ["id", "status", "number", "confirmedAt", "currency"],
          "additionalProperties": true
        },
        "issuer": {
          "$ref": "#/$defs/Issuer"
        },
        "supplier": {
          "$ref": "#/$defs/Supplier"
        },
        "lines": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/Line"
          },
          "minItems": 1
        },
        "taxSummary": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "code": {
                "type": "string"
              },
              "rate": {
                "type": "string"
              },
              "base": {
                "$ref": "#/$defs/Money"
              },
              "amount": {
                "$ref": "#/$defs/Money"
              }
            },
            "required": ["code", "rate", "base", "amount"],
            "additionalProperties": true
          }
        },
        "totals": {
          "type": "object",
          "properties": {
            "net": {
              "$ref": "#/$defs/Money"
            },
            "tax": {
              "$ref": "#/$defs/Money"
            },
            "gross": {
              "$ref": "#/$defs/Money"
            }
          },
          "required": ["net", "tax", "gross"],
          "additionalProperties": true
        }
      },
      "required": [
        "contract",
        "provenance",
        "document",
        "issuer",
        "supplier",
        "lines",
        "taxSummary",
        "totals"
      ],
      "additionalProperties": true
    },
    "LegacyMoney": {
      "type": "object",
      "properties": {
        "amount": {
          "type": "string"
        },
        "currency": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "null"
            }
          ]
        }
      },
      "required": ["amount", "currency"],
      "additionalProperties": true
    },
    "LegacyLine": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|[fF]{8}-[fF]{4}-[fF]{4}-[fF]{4}-[fF]{12})$",
          "format": "uuid"
        },
        "item": {
          "$ref": "#/$defs/Item"
        },
        "quantity": {
          "type": "string"
        },
        "position": {
          "anyOf": [
            {
              "type": "integer",
              "maximum": 9007199254740991,
              "exclusiveMinimum": 0
            },
            {
              "type": "null"
            }
          ]
        },
        "unit": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "null"
            }
          ]
        },
        "unitPrice": {
          "$ref": "#/$defs/LegacyMoney"
        },
        "netAmount": {
          "$ref": "#/$defs/LegacyMoney"
        },
        "tax": {
          "anyOf": [
            {
              "type": "object",
              "properties": {
                "status": {
                  "type": "string",
                  "enum": ["taxed"]
                },
                "code": {
                  "type": "string"
                },
                "rate": {
                  "type": "string"
                },
                "amount": {
                  "$ref": "#/$defs/LegacyMoney"
                }
              },
              "required": ["status", "code", "rate", "amount"],
              "additionalProperties": true
            },
            {
              "type": "object",
              "properties": {
                "status": {
                  "type": "string",
                  "enum": ["untaxed"]
                }
              },
              "required": ["status"],
              "additionalProperties": true
            },
            {
              "type": "object",
              "properties": {
                "status": {
                  "type": "string",
                  "enum": ["not_recorded"]
                },
                "code": {
                  "anyOf": [
                    {
                      "type": "string"
                    },
                    {
                      "type": "null"
                    }
                  ]
                }
              },
              "required": ["status", "code"],
              "additionalProperties": true
            }
          ]
        }
      },
      "required": ["id", "item", "quantity", "position", "unit", "unitPrice", "netAmount", "tax"],
      "additionalProperties": true
    },
    "DraftDocument": {
      "type": "object",
      "properties": {
        "contract": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": ["procurement.purchase_order"]
            },
            "version": {
              "type": "number",
              "enum": [1]
            }
          },
          "required": ["type", "version"],
          "additionalProperties": true
        },
        "provenance": {
          "type": "object",
          "properties": {
            "source": {
              "type": "string",
              "enum": ["live_draft"]
            },
            "capturedAt": {
              "type": "string"
            }
          },
          "required": ["source", "capturedAt"],
          "additionalProperties": true
        },
        "document": {
          "type": "object",
          "properties": {
            "id": {
              "type": "string",
              "pattern": "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|[fF]{8}-[fF]{4}-[fF]{4}-[fF]{4}-[fF]{12})$",
              "format": "uuid"
            },
            "status": {
              "type": "string",
              "enum": ["draft"]
            },
            "number": {
              "type": "null"
            },
            "confirmedAt": {
              "type": "null"
            },
            "currency": {
              "anyOf": [
                {
                  "type": "string"
                },
                {
                  "type": "null"
                }
              ]
            }
          },
          "required": ["id", "status", "number", "confirmedAt", "currency"],
          "additionalProperties": true
        },
        "issuer": {
          "$ref": "#/$defs/Issuer"
        },
        "supplier": {
          "$ref": "#/$defs/Supplier"
        },
        "lines": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/LegacyLine"
          },
          "minItems": 1
        },
        "taxSummary": {
          "anyOf": [
            {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "code": {
                    "type": "string"
                  },
                  "rate": {
                    "type": "string"
                  },
                  "base": {
                    "$ref": "#/$defs/LegacyMoney"
                  },
                  "amount": {
                    "$ref": "#/$defs/LegacyMoney"
                  }
                },
                "required": ["code", "rate", "base", "amount"],
                "additionalProperties": true
              }
            },
            {
              "type": "null"
            }
          ]
        },
        "totals": {
          "type": "object",
          "properties": {
            "net": {
              "$ref": "#/$defs/LegacyMoney"
            },
            "tax": {
              "anyOf": [
                {
                  "$ref": "#/$defs/LegacyMoney"
                },
                {
                  "type": "null"
                }
              ]
            },
            "gross": {
              "anyOf": [
                {
                  "$ref": "#/$defs/LegacyMoney"
                },
                {
                  "type": "null"
                }
              ]
            }
          },
          "required": ["net", "tax", "gross"],
          "additionalProperties": true
        }
      },
      "required": [
        "contract",
        "provenance",
        "document",
        "issuer",
        "supplier",
        "lines",
        "taxSummary",
        "totals"
      ],
      "additionalProperties": true
    },
    "UnofficialCopy": {
      "type": "object",
      "properties": {
        "contract": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": ["procurement.purchase_order"]
            },
            "version": {
              "type": "number",
              "enum": [1]
            }
          },
          "required": ["type", "version"],
          "additionalProperties": true
        },
        "provenance": {
          "type": "object",
          "properties": {
            "source": {
              "type": "string",
              "enum": ["unofficial_copy"]
            },
            "capturedAt": {
              "type": "string"
            }
          },
          "required": ["source", "capturedAt"],
          "additionalProperties": true
        },
        "document": {
          "type": "object",
          "properties": {
            "id": {
              "type": "string",
              "pattern": "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|[fF]{8}-[fF]{4}-[fF]{4}-[fF]{4}-[fF]{12})$",
              "format": "uuid"
            },
            "status": {
              "type": "string",
              "enum": ["confirmed", "cancelled"]
            },
            "number": {
              "anyOf": [
                {
                  "type": "string"
                },
                {
                  "type": "null"
                }
              ]
            },
            "confirmedAt": {
              "type": "string"
            },
            "currency": {
              "anyOf": [
                {
                  "type": "string"
                },
                {
                  "type": "null"
                }
              ]
            }
          },
          "required": ["id", "status", "number", "confirmedAt", "currency"],
          "additionalProperties": true
        },
        "issuer": {
          "anyOf": [
            {
              "$ref": "#/$defs/Issuer"
            },
            {
              "type": "null"
            }
          ]
        },
        "supplier": {
          "$ref": "#/$defs/Supplier"
        },
        "lines": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/LegacyLine"
          },
          "minItems": 1
        },
        "taxSummary": {
          "anyOf": [
            {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "code": {
                    "type": "string"
                  },
                  "rate": {
                    "type": "string"
                  },
                  "base": {
                    "$ref": "#/$defs/LegacyMoney"
                  },
                  "amount": {
                    "$ref": "#/$defs/LegacyMoney"
                  }
                },
                "required": ["code", "rate", "base", "amount"],
                "additionalProperties": true
              }
            },
            {
              "type": "null"
            }
          ]
        },
        "totals": {
          "type": "object",
          "properties": {
            "net": {
              "$ref": "#/$defs/LegacyMoney"
            },
            "tax": {
              "anyOf": [
                {
                  "$ref": "#/$defs/LegacyMoney"
                },
                {
                  "type": "null"
                }
              ]
            },
            "gross": {
              "anyOf": [
                {
                  "$ref": "#/$defs/LegacyMoney"
                },
                {
                  "type": "null"
                }
              ]
            }
          },
          "required": ["net", "tax", "gross"],
          "additionalProperties": true
        }
      },
      "required": [
        "contract",
        "provenance",
        "document",
        "issuer",
        "supplier",
        "lines",
        "taxSummary",
        "totals"
      ],
      "additionalProperties": true
    }
  }
}
```

## 5. Format template native

- JSON deklaratif, berversi (`templateSchemaVersion`), menunjuk satu kontrak data.
- Struktur: `page` (ukuran, margin), `header`, `footer`, `body` (blok berurutan), `firstPage` opsional.
- Blok: `text`, `field`, `row`/`column`, `table` (terikat ke array), `image`, `barcode`, `qr`, `signature`, `divider`, `spacer`, `pageBreak`, `positioned` (kotak posisi absolut di header/halaman pertama; hanya jika engine lolos uji, lihat `03`).
- Binding: JSON Pointer ke field kontrak (`/supplier/name`; di dalam tabel relatif ke baris). Field di luar schema ditolak saat publish.
- Format tampilan dideklarasikan (`money`, `quantity`, `date`, locale). Format bukan perhitungan.
- Tanpa script, formula, atau ekspresi. Satu-satunya kondisi: `hideWhenEmpty`.
- Nomor halaman dan header tabel berulang adalah fitur engine.
- **Tidak didukung di rilis pertama:** subtotal per halaman ("dipindahkan"). Nilainya bergantung pagination, sehingga server tidak bisa menghitungnya lebih dulu. Ini lazim di form SAP; perlu keputusan tersendiri.

```json
{
  "templateSchemaVersion": 1,
  "contract": { "type": "procurement.purchase_order", "version": 1 },
  "page": { "size": "A4", "marginMm": 15 },
  "header": [{ "block": "field", "bind": "/issuer/name", "style": "title" }],
  "body": [
    {
      "block": "table",
      "rows": "/lines",
      "columns": [
        { "title": "No", "bind": "position", "widthFr": 1, "align": "right" },
        { "title": "Barang", "bind": "item/name", "widthFr": 6 },
        {
          "title": "Qty",
          "bind": "quantity",
          "format": "quantity",
          "widthFr": 2,
          "align": "right"
        },
        {
          "title": "Jumlah",
          "bind": "netAmount",
          "format": "money",
          "widthFr": 3,
          "align": "right"
        }
      ]
    },
    { "block": "field", "bind": "/totals/gross", "format": "money", "align": "right" }
  ],
  "footer": [{ "block": "text", "value": "Halaman {page} dari {pages}" }]
}
```

### 5.1 Hubungan dengan print-layouts

Urutan yang berlaku, dicatat **satu** saat konfirmasi:

1. Template Designer yang dipublikasikan dan ditetapkan untuk (tenant, legal entity, tipe dokumen) → `template_version_id`.
2. Jika tidak ada: versi print layout (`print_layout_version_id`) pada lembar cetak browser.
3. Jika tidak ada: lembar bawaan.

Perender resmi untuk order yang sudah terkonfirmasi:

| Kasus                                                       | Perender resmi                                                                                                                        |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `template_version_id` terisi                                | Versi template itu                                                                                                                    |
| `print_layout_version_id` terisi                            | Lembar cetak browser dengan versi layout itu                                                                                          |
| Keduanya kosong (belum ada yang ditetapkan saat konfirmasi) | Template bawaan yang dirilis procurement, versinya dicatat di artifact pada render pertama; sebelum gate lolos, lembar browser bawaan |
| Gate belum lolos                                            | Lembar browser dari snapshot, walau `template_version_id` terisi                                                                      |

Selama gate render belum lolos, langkah 1 hanya berlaku di non-produksi. Modul pemilik melepas tipe dokumennya lewat `extensionPoints` (`kind: "document-template"`).

### 5.2 ADR yang dibutuhkan (belum dibuat)

1. **Amandemen ADR-0173**: menambah jenis kedua (template Designer) dengan batas di atas; designer boleh di luar `apps/web`; kepemilikan `framework/modules/document-templates`; `Changes:` → `document-rendering.md`.
2. **PO issuance**: mata uang, posisi, satuan, pajak, snapshot, `PRC-DOC-1` (pola ADR-0154).
3. **Engine** (setelah spike di `03`), dan jika preview dibutuhkan di produksi sebelum gate penuh, amandemen ADR-0122.
4. **Klien native**: client OIDC desktop dan redirect loopback (pelengkap ADR-0169).

ADR penerbitan PO sekarang [ADR-0188](../decisions/0188-record-purchase-order-facts-at-issuance.md) (Proposed). Yang lain belum ditulis.

## 6. Kontrak API

Permukaan baru diberi versi `/designer/v1`, karena klien desktop bisa tertinggal dari server. API yang ada tidak berversi (TERVERIFIKASI). Semua route: bearer OIDC, header `x-tenant-id`, Problem Details, deny by default.

| Method dan path                                                                   | Fungsi                                                                              | Catatan                                                                                           |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `GET /designer/v1/document-types`                                                 | Tipe yang dilepas dan boleh dilihat pemanggil                                       | Dari manifest                                                                                     |
| `GET /designer/v1/document-types/{type}/contracts/{version}/schema`               | JSON Schema                                                                         | ETag                                                                                              |
| `GET /designer/v1/document-types/{type}/contracts/{version}/sample-data?variant=` | Data **sintetis**: `typical`, `long` (200 baris), `empty-optionals`, `extreme-text` | Dibangkitkan kode; tidak pernah membaca database                                                  |
| `GET /designer/v1/templates?documentType=&legalEntityId=`                         | Daftar                                                                              |                                                                                                   |
| `POST /designer/v1/templates`                                                     | Buat draft                                                                          |                                                                                                   |
| `PUT /designer/v1/templates/{id}/draft`                                           | Simpan draft                                                                        | `expectedVersion` → 409                                                                           |
| `POST /designer/v1/templates/{id}/publish`                                        | Versi immutable                                                                     | `expectedVersion`, `idempotencyKey`; validasi schema dan binding; capability `publish` terpisah   |
| `PUT /designer/v1/assignments/{type}/{legalEntityId}`                             | Tetapkan template aktif                                                             |                                                                                                   |
| `POST /designer/v1/assets`                                                        | Upload logo/gambar                                                                  | Batas body sendiri (global 1 MiB, TERVERIFIKASI); tipe dan ukuran divalidasi; font tenant ditunda |
| `POST /designer/v1/previews`                                                      | `{template, contract, sampleVariant}` → PDF                                         | **Hanya data sintetis**, tidak menerima `recordId`; rate limit; dirender di proses terisolasi     |
| `POST /designer/v1/render-jobs`                                                   | `{documentType, recordId, idempotencyKey}` → 202                                    | Server merakit data dan memilih template; klien tidak mengirim data                               |
| `GET /designer/v1/render-jobs/{id}`                                               | Status                                                                              |                                                                                                   |
| `GET /designer/v1/artifacts/{id}`                                                 | PDF, `no-store`, `x-content-sha256`                                                 | Dicatat di audit                                                                                  |

Aturan otorisasi:

- Template: `<owner>.document_template.configure` dan `.publish`.
- Render dan unduh: capability baca dokumen milik pemilik, ditambah pemeriksaan legal entity (S1).
- Template, job, dan artifact selalu difilter `tenant_id`; legal entity record harus sama dengan legal entity template.
- Preview menjalankan renderer pada input buatan pengguna. ADR-0122 melarang worker kandidat dikomposisikan ke produksi, jadi **preview hanya tersedia di non-produksi sampai gate lolos**, kecuali ADR baru mengatur lain.
- Error domain baru (contoh): `DocumentTemplateNotFound`, `DocumentTemplateVersionConflict`, `DocumentTemplateInvalid`, `DocumentNotRenderable` (alasan: legacy, tanpa legal entity), `DocumentRenderLimitExceeded`.

## 7. Login dan aktivasi

### 7.1 Login

Authorization Code + PKCE S256 di browser sistem, listener `http://127.0.0.1:{port acak}/callback`, `state` diverifikasi, listener ditutup setelah satu respons (RFC 8252 §7.3: server otorisasi wajib menerima port apa pun untuk loopback; §8.3: `localhost` tidak disarankan — TERVERIFIKASI dari teks RFC).

- `GET /auth/config` menambah blok klien native: `clientId`, `scopes` (termasuk `offline_access`), dan parameter `resource` bila perlu.
- Access token hanya di memori. Refresh token di keychain OS. Windows Credential Manager membatasi blob **2560 byte** (TERVERIFIKASI: dokumentasi `CREDENTIAL`); jika token lebih besar, simpan file terenkripsi dengan kunci di keychain.
- API memvalidasi RS256 dan satu audience (TERVERIFIKASI: `oidc.ts`), jadi token desktop harus memuat audience yang sama.

| IdP           | Yang terverifikasi dari dokumen resmi                                                                                                                                  | BELUM DIKETAHUI / uji wajib                                                                                                   |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| ZITADEL       | Tipe app Native dengan PKCE; token JWT bisa dipilih; scope `urn:zitadel:iam:org:project:id:{id}:aud` menambah project ke `aud`; `offline_access` memberi refresh token | Loopback port acak; dokumen menyebut mode development untuk redirect non-https. Uji pada instance nyata sebelum janji apa pun |
| Clerk         | Public client + PKCE; access token JWT; `aud` hanya ada jika "Include Audience" aktif **dan** klien mengirim `resource`                                                | Redirect loopback tidak dibahas di halaman yang dibaca                                                                        |
| IdP pelanggan | RFC 8252 mewajibkan port bebas                                                                                                                                         | Kepatuhan tiap IdP. Sediakan daftar port tetap sebagai cadangan                                                               |

Sumber: [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252); ZITADEL [aplikasi](https://zitadel.com/docs/guides/manage/console/applications-overview), [scope](https://zitadel.com/docs/apis/openidoauth/scopes), [claim](https://zitadel.com/docs/apis/openidoauth/claims); Clerk [OAuth](https://clerk.com/docs/guides/configure/auth-strategies/oauth/how-clerk-implements-oauth), [verifikasi token](https://clerk.com/docs/guides/configure/auth-strategies/oauth/verify-oauth-tokens); [Windows CREDENTIAL](https://learn.microsoft.com/en-us/windows/win32/api/wincred/ns-wincred-credentiala); [Tauri](https://github.com/tauri-apps/tauri) dan [plugin deep-link](https://v2.tauri.app/plugin/deep-linking/).

### 7.2 `tumaata://`

`tumaata://designer/open?server=<origin>&tenant=<id>&documentType=<type>&templateId=<id>`

- Hanya pengenal. Tidak pernah token, kode, atau rahasia.
- Perlakukan sebagai input tak tepercaya: argumen bisa dipalsukan (TERVERIFIKASI: dokumen plugin deep-link Tauri).
- `server` yang belum pernah ditambahkan pengguna harus dikonfirmasi eksplisit sebelum ada permintaan jaringan.
- Bukan lisensi, dan bukan jalur callback login.

### 7.3 Teknologi desktop

Usulan: **Tauri 2** (MIT/Apache-2.0, TERVERIFIKASI) dengan UI SolidJS; permintaan HTTP dari sisi Rust sehingga API tidak perlu CORS. Plugin deep-link mendukung Windows, macOS, Linux; di macOS skema harus terdaftar lewat konfigurasi (TERVERIFIKASI). Alternatif: Electron (lebih besar, satu bahasa). Keputusan di repo Designer.

## 8. Celah yang sudah ada: pekerjaan terpisah

| ID  | Pekerjaan                                                                                                                          | Wajib sebelum render produksi?                                                          | Alasan                                                                                                                                              | Ukuran |
| --- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| S1  | Akses per legal entity (grant role per legal entity sudah dibangun, ADR-0187; pembacaan dan perintah Procurement belum memakainya) | **Ya**                                                                                  | Render dari `recordId` menghasilkan salinan dokumen yang bisa dibawa keluar; hari ini pembaca PO melihat semua legal entity                         | L      |
| S2  | Audit cetak, unduh, preview, publish                                                                                               | **Ya**                                                                                  | Setelah PDF keluar, tanpa catatan tidak ada jejak                                                                                                   | S–M    |
| S3  | RLS                                                                                                                                | **Tidak** untuk tenant tunggal/self-host; **ya** sebelum layanan terkelola multi-tenant | RLS adalah pekerjaan seluruh repo; jalur render memakai query bertenant yang sama. Sebagai ganti: tes lintas tenant untuk tiap tabel dan route baru | L–XL   |
| S4  | Trigger: `number`, `legal_entity_id` saat cancel; `line_terms` setelah konfirmasi                                                  | **Ya**                                                                                  | Fakta yang dicetak harus tidak bisa berubah                                                                                                         | S      |

Jika pilot pertama hanya satu legal entity, Anda bisa memilih menunda S1; itu keputusan Anda, dan konsekuensinya berlaku begitu legal entity kedua ditambahkan.

## 9. Perubahan yang dibutuhkan di repo ini

| Lokasi                                                                                                     | Perubahan                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `db/schema/procurement.ts`, `db/migrations/`                                                               | Kolom §3.2, constraint, trigger §3.3, tabel attestasi                                                                                              |
| `erp/modules/procurement/src/{contract,documents-contract,documents,postgres,memory,errors}.ts`, `http.ts` | Mata uang, posisi, satuan, pajak, snapshot, payload API, query data dokumen                                                                        |
| `erp/modules/procurement/src/document.ts`                                                                  | Kontrak v1 menggantikan `PurchaseOrderDocumentPayload`                                                                                             |
| `erp/modules/procurement/{manifest.ts,RULES.md}`, tests                                                    | `extensionPoints`, aturan baru beserta tes ber-ID                                                                                                  |
| `erp/modules/procurement/{manifest.ts,src/print-layout.ts}`                                                | Extension point `print-layout` untuk `procurement.purchase_order` (dijanjikan ADR-0173, belum ada) dan lembar cetak bawaan                         |
| `apps/web/src/features/procurement`                                                                        | Input mata uang, tampilan pajak, cetak PO                                                                                                          |
| `framework/modules/document-templates/` (baru), `db/schema/document-templates.ts`, `db/ownership.toml`     | Template, versi, penetapan, aset                                                                                                                   |
| `framework/modules/module/src/manifest.ts`                                                                 | Extension point `document-template`                                                                                                                |
| `framework/foundation/document-rendering/contract.ts`                                                      | Node AST untuk lebar kolom, alignment, sel kosong, header/footer, grid (hari ini sel tabel `NonEmptyString`, tanpa lebar/alignment; TERVERIFIKASI) |
| `framework/platform/document-rendering/`                                                                   | Compiler template dan adapter engine terpilih                                                                                                      |
| `erp/modules/process` + migrasi `process_jobs_type_check`                                                  | Job type `documents.render`                                                                                                                        |
| `erp/runtime/worker/`                                                                                      | Worker render terisolasi generik                                                                                                                   |
| `erp/runtime/{config.ts,api/,layers.ts}`                                                                   | Blok klien native, group `/designer/v1`, batas body per route                                                                                      |
| `framework/modules/authorization`                                                                          | S1                                                                                                                                                 |
| `docs/`                                                                                                    | ADR §5.2, `document-rendering.md`, `api.md`, `identity-and-principals.md`                                                                          |

Repo Designer terpisah: UI, importer XDP, klien API yang dibangkitkan dari OpenAPI, login, keychain, deep link, installer dan updater.
