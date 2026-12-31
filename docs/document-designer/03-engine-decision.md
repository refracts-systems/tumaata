# Document Designer — Langkah 3: Keputusan Engine

- Tanggal: 2026-12-24. Basis: `main` `f95e14e6`.
- Label: **TERVERIFIKASI** = dibaca di sumber resmi atau kode; **ASUMSI** = penilaian saya; **BELUM DIKETAHUI** = perlu diuji.

> **Diputuskan di [ADR-0235](../decisions/0235-design-documents-with-one-wasm-layout-engine.md)
> (2026-12-25).** Engine: Typst 0.15.1, dibangun dari crate resminya menjadi satu modul WASM milik kita, tanpa
> `typst.ts`. Isi halaman ini tetap sebagai bukti perbandingannya. Sejak
> [ADR-0287](../decisions/0287-render-stored-pdfs-with-the-same-engine.md) (2026-12-31) `pdfnative` tidak dipakai lagi.

## 1. Rekomendasi

**Jangan putuskan di atas kertas. Jalankan spike kecil dengan urutan pdfnative → Typst, dengan fixture dan kriteria yang sama. Jangan membangun engine Odin.** (ASUMSI)

- pdfnative dipakai jika lolos semua kriteria §5.
- Perkiraan saya: ia gagal di posisi absolut / multi-kolom, sehingga **Typst menjadi renderer template Designer**, sementara jalur invoice `pdfnative` yang ada dibiarkan.
- Alasan menolak Odin: tidak ada penulis PDF di koleksi vendor, dan hampir semua yang sulit harus dibangun sendiri.

Spike lokal mendukung perkiraan ini: lihat §8.

## 2. Fakta yang diuji

### 2.1 pdfnative

| Klaim                                                                                                                                       | Sumber                                                                                                      | Label                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Lisensi MIT; font Noto bawaan berlisensi SIL OFL 1.1                                                                                        | `node_modules/pdfnative/{package.json,THIRD-PARTY-NOTICES.md}`; [repo](https://github.com/Nizoka/pdfnative) | TERVERIFIKASI                                                |
| Repo memakai 1.7.0; npm `latest` 1.9.0                                                                                                      | `package.json`; [registry](https://registry.npmjs.org/pdfnative)                                            | TERVERIFIKASI                                                |
| Satu maintainer di npm; 19 bintang, 2 fork                                                                                                  | registry; repo                                                                                              | TERVERIFIKASI                                                |
| Rilis pertama sekitar April 2026                                                                                                            | ringkasan otomatis registry, teks aslinya terpotong                                                         | BELUM DIKETAHUI (belum dikonfirmasi langsung)                |
| 1.7.0 mendukung lebar dan alignment kolom, wrap, border, header tabel berulang, template header/footer dengan `{page}`/`{pages}`, watermark | `dist/index.d.ts` (`ColumnDef`, `TableBlock`, `PageTemplate`)                                               | TERVERIFIKASI                                                |
| Posisi absolut teks atau layout multi-kolom                                                                                                 | tidak ditemukan di dokumen yang dibaca                                                                      | BELUM DIKETAHUI                                              |
| PDF/A-1b, 2b, 2u, 3b diklaim                                                                                                                | repo                                                                                                        | TERVERIFIKASI (klaim), kepatuhan **tidak** diuji di repo ini |

**Batas adapter bukan batas library.** Kolom sama lebar, rata kiri, tanpa header/footer, dan sel tidak boleh kosong berasal dari adapter dan AST kita (`framework/platform/document-rendering/pdfnative.ts` `toStaticPdfBlock`; `DocumentTableNode`) — TERVERIFIKASI.

### 2.2 Typst

| Klaim                                                                                 | Sumber                                                                                                       | Label                                               |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| Apache-2.0                                                                            | [repo](https://github.com/typst/typst)                                                                       | TERVERIFIKASI                                       |
| Rilis terbaru 0.15.1 (2026-07-17)                                                     | [releases](https://github.com/typst/typst/releases)                                                          | TERVERIFIKASI                                       |
| Semua level PDF/A-1 s.d. 4 dan PDF/UA-1; PDF bertag secara default                    | [blog 0.14](https://typst.app/blog/2025/typst-0.14/), [referensi PDF](https://typst.app/docs/reference/pdf/) | TERVERIFIKASI                                       |
| Posisi absolut lewat `place` (`dx`, `dy`), termasuk di `page.foreground`/`background` | [place](https://typst.app/docs/reference/layout/place/)                                                      | TERVERIFIKASI                                       |
| `table.header` berulang secara default                                                | [table](https://typst.app/docs/reference/model/table/), hanya dari ringkasan otomatis                        | BELUM DIKETAHUI (belum dikonfirmasi langsung)       |
| Subtotal berjalan per halaman secara bawaan                                           | tidak disebut di halaman tabel                                                                               | BELUM DIKETAHUI (kemungkinan harus ditulis sendiri) |
| Teks kanan-ke-kiri didukung (`dir`)                                                   | [text](https://typst.app/docs/reference/text/text/)                                                          | TERVERIFIKASI                                       |
| Tidak ada jaminan stabilitas API saat ditanam sebagai library                         | [docs.rs](https://docs.rs/typst/latest/typst/) tidak menyatakannya                                           | ASUMSI                                              |

**Sumber Typst adalah kode.** Tenant tidak boleh pernah menulis atau mengunggah `.typ`. Template native tetap deklaratif; server membangkitkan Typst darinya, data tenant masuk hanya sebagai data (tidak pernah diinterpolasi ke sumber), tanpa akses file, package, atau jaringan, di proses terisolasi dengan batas waktu dan memori. Ini syarat, bukan opsi (ASUMSI; selaras `AGENTS.md` "never accept tenant … scripts").

### 2.3 Engine Odin sendiri

| Klaim                                                                                                | Sumber                                                                          | Label         |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------- |
| Lisensi zlib                                                                                         | [repo](https://github.com/odin-lang/Odin)                                       | TERVERIFIKASI |
| Tidak ada penulis PDF di `vendor/`                                                                   | [vendor README](https://github.com/odin-lang/Odin/blob/master/vendor/README.md) | TERVERIFIKASI |
| `kb_text_shape` (zlib): segmentasi dan shaping; **tidak** menangani layout paragraf atau rasterisasi | [repo kb](https://github.com/JimmyLefevre/kb)                                   | TERVERIFIKASI |
| Tidak ada jaminan stabilitas bahasa 1.0                                                              | [FAQ](https://odin-lang.org/docs/faq/)                                          | TERVERIFIKASI |
| Tidak ada kode Odin di repo                                                                          | `git ls-files '*.odin'` kosong                                                  | TERVERIFIKASI |

Harus dibangun sendiri: penulis PDF, subsetting dan embedding font, line breaking, pagination, tabel lintas halaman, gambar, barcode, tagging, PDF/A, dan seluruh pengujiannya, plus toolchain bahasa baru.

## 3. Perbandingan

Penilaian di tabel ini ASUMSI, didasarkan pada fakta §2.

| Kriteria                  | pdfnative (perluas AST)                                | Typst                                                                          | Odin sendiri                      |
| ------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------ | --------------------------------- |
| Pagination                | Ada; adapter sudah punya penjaga overflow              | Matang, typesetting penuh                                                      | Dibangun dari nol                 |
| Tabel panjang             | Header berulang; baris lebih tinggi dari halaman gagal | Header berulang (perlu dikonfirmasi di spike)                                  | Dibangun                          |
| Font                      | Noto bawaan untuk 22 skrip (klaim)                     | Font disediakan sendiri, shaping dan RTL                                       | Shaping ada, sisanya dibangun     |
| PDF/A                     | 2u dipakai hari ini, belum divalidasi                  | Semua level (klaim resmi)                                                      | Dibangun; paling berisiko         |
| Kebutuhan designer visual | Alur blok cocok; posisi absolut belum terbukti         | Alur dan absolut                                                               | Apa saja, jika dibangun           |
| Integrasi                 | Sudah di repo, TypeScript                              | Binary/library eksternal di image worker; Workers hanya lewat WASM, lihat §4.1 | Binary eksternal, toolchain baru  |
| Effort                    | **M**                                                  | **M**                                                                          | **XL**                            |
| Risiko utama              | Proyek muda, satu maintainer                           | Compiler template harus aman terhadap injeksi; breaking change antar versi     | Tidak selesai; bug font dan PDF/A |

Mitigasi untuk keduanya: pin versi, simpan hasil render resmi sebagai artifact immutable (tidak dirender ulang), dan uji golden per versi engine.

## 4. Preview lewat server

- Desktop tidak perlu renderer: `POST /designer/v1/previews` dengan data sintetis, hasilnya identik karena engine, versi, dan font sama (ASUMSI).
- Kanvas desktop hanya perkiraan; pengguna harus melihat itu dengan jelas.
- Target latensi preview: ≤ 3 detik untuk 3 baris, ≤ 10 detik untuk 200 baris (ASUMSI, diukur di spike).
- Preview tunduk pada gate ADR-0122 (lihat `02` §6).

### 4.1 Opsi WASM

Engine yang dikompilasi ke WASM bisa dijalankan di server, browser, atau worker dengan build yang sama.

| Klaim                                                                                                                                                       | Sumber                                                               | Label         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------- |
| [typst.ts](https://github.com/Myriad-Dreamin/typst.ts) (Apache-2.0, pihak ketiga, bukan proyek Typst resmi) menyediakan compiler WASM dan addon Node native | repo; registry npm                                                   | TERVERIFIKASI |
| Rilis stabil 0.7.0 memakai Typst 0.14.2; Typst 0.15.1 baru ada di pra-rilis 0.8.0                                                                           | [releases](https://github.com/Myriad-Dreamin/typst.ts/releases)      | TERVERIFIKASI |
| [Compiler WASM](https://registry.npmjs.org/@myriaddreamin/typst-ts-web-compiler/latest) sekitar 28 MB (ukuran paket), belum termasuk font                   | registry npm                                                         | TERVERIFIKASI |
| Cloudflare Workers: bundle maksimum 64 MiB tak terkompresi, memori 128 MB per isolate termasuk WebAssembly                                                  | [limits](https://developers.cloudflare.com/workers/platform/limits/) | TERVERIFIKASI |
| Render invoice hari ini berjalan di proses anak Node, bukan Workers                                                                                         | `erp/runtime/worker/invoice-render-isolated.ts`                      | TERVERIFIKASI |

Arti bagi rencana (ASUMSI):

- **Preview lokal jadi mungkin** di `apps/web` atau desktop, instan dan tanpa beban server, memakai data sintetis. Ini memperkuat opsi web (§6).
- **"Sama dengan PDF resmi"** hanya berlaku jika versi engine, font, dan compiler template identik di kedua sisi. Jika tidak bisa dijamin, preview lokal ditandai perkiraan dan preview server tetap ada.
- **Sandbox:** WASM tidak punya akses file atau jaringan kecuali diberikan. Batas waktu tetap butuh worker terpisah yang bisa dimatikan.
- **Workers belum terbukti cukup:** 200 baris harus muat di 128 MB, jauh di bawah batas 512 MiB di §5. Ukur di spike.
- **pdfnative** adalah TypeScript, jadi tidak memerlukan WASM. **Odin** bisa menargetkan WASM (belum diperiksa), tetapi itu tidak mengurangi pekerjaan membangun engine.

Usulan: spike Typst diuji dalam dua bentuk, native dan WASM, dengan fixture yang sama. Catat memori puncak, waktu, ukuran unduhan, dan apakah hash keduanya sama. Urutan tetap: preview server dulu, preview WASM sebagai peningkatan.

## 5. Spike dan kriteria lolos

Versi yang diuji: pdfnative **1.9.0** (terbaru), dengan 1.7.0 (terpasang) sebagai pembanding. Jika hanya 1.9.0 yang lolos, kenaikan versi adalah perubahan dependency tersendiri yang juga mengubah hash render invoice yang ada. Typst: 0.15.1.

Fixture: kontrak PO v1 sintetis dengan 200 baris, termasuk nama barang panjang (dua baris atau lebih), teks non-Latin, logo, blok penerima berposisi tetap, footer "Halaman x dari y".

| #   | Kriteria                                                    | Cara uji                                                                                                                       |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 1   | 200 baris, tidak ada yang hilang atau ganda, urutan benar   | Ekstraksi teks                                                                                                                 |
| 2   | Header tabel di setiap halaman; tidak ada baris terbelah    | Inspeksi layout                                                                                                                |
| 3   | Lebar kolom dan rata kanan sesuai template                  | Golden image                                                                                                                   |
| 4   | Blok posisi absolut di halaman pertama tanpa merusak aliran | Golden image                                                                                                                   |
| 5   | Lolos veraPDF PDF/A-2u                                      | [veraPDF](https://github.com/veraPDF/veraPDF-library) (GPLv3+/MPLv2+, TERVERIFIKASI; dipakai sebagai alat uji, tidak dibundel) |
| 6   | Deterministik: dua render, hash sama                        | Tes                                                                                                                            |
| 7   | ≤ 10 detik dan ≤ 512 MiB per render (ASUMSI)                | Benchmark; batas child saat ini 30 detik (TERVERIFIKASI: `invoice-render-isolated.ts`)                                         |
| 8   | Input jahat (teks mirip markup/kode) tercetak sebagai teks  | Tes injeksi                                                                                                                    |

## 6. Apa yang hilang jika designer dibuat di `apps/web`

Terus terang: **karena preview dan render ada di server, sebagian besar alasan untuk desktop hilang** (ASUMSI).

| Desktop memberi                                                                 | Seberapa berarti                              |
| ------------------------------------------------------------------------------- | --------------------------------------------- |
| Impor XDP tanpa mengunggah file (yang mungkin berisi data pelanggan)            | Berarti; di web bisa juga diproses di browser |
| Template sebagai file lokal (bisa masuk version control, dipindah antar server) | Sedang; web bisa ekspor/impor                 |
| Satu app untuk banyak server (dev, uji, produksi)                               | Berarti bagi konsultan migrasi                |
| Menyimpan draft saat offline                                                    | Kecil: preview final tetap butuh server       |
| Integrasi OS: `tumaata://`, multi-window, drag file                             | Kecil                                         |
| Siklus rilis terpisah dari ERP                                                  | Dua sisi: juga sumber ketidakcocokan versi    |

| Yang dihindari jika di web                                        |     |
| ----------------------------------------------------------------- | --- |
| Client OIDC kedua, loopback, keychain                             |     |
| Installer, code signing (berbayar), auto-update, dukungan tiga OS |     |
| Versi API terpisah untuk klien tertinggal                         |     |
| Repo, design system, dan pipeline kedua                           |     |

`document-rendering.md` menempatkan designer di `apps/web` (TERVERIFIKASI). Saya tetap merencanakan desktop sesuai permintaan. Jika alasannya bukan konsultan migrasi atau file lokal, web lebih murah. Inti (format template, API, engine) sama untuk keduanya, jadi keputusan ini bisa ditunda sampai tahap 5 roadmap.

## 7. Referensi ERP lain

Dilihat 2026-12-24, hanya untuk perbandingan.

| ERP              | Cara mengubah layout                                                                                                                                                                                                                                                                                               | Tempat designer                | Label                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ | ------------------------------------------------------------------------- |
| Odoo             | Editor visual di Studio dan edit XML; [dokumentasi](https://www.odoo.com/documentation/19.0/applications/studio/pdf_reports.html) memperingatkan edit XML bisa bermasalah saat upgrade. Laporan QWeb dirender [wkhtmltopdf](https://www.odoo.com/documentation/saas-19.2/developer/reference/backend/reports.html) | Browser                        | Studio: sebagian dari ringkasan halaman; wkhtmltopdf: ringkasan pencarian |
| ERPNext / Frappe | [Print Format Editor](https://docs.frappe.io/framework/user/en/printing/print-format-editor): drag-and-drop, draft dan publish terpisah, renderer Chromium atau Typst; Typst tidak bisa merender blok HTML custom                                                                                                  | Browser                        | TERVERIFIKASI                                                             |
| Business Central | [Layout](https://learn.microsoft.com/en-us/dynamics365/business-central/ui-manage-report-layouts) Word, RDLC, Excel, atau eksternal; layout bawaan extension tidak bisa diubah, hanya dibuat turunannya                                                                                                            | File layout diunggah ke server | TERVERIFIKASI (tempat designer: ASUMSI)                                   |
| NetSuite         | [Template Editor](https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/chapter_4453550706.html): WYSIWYG atau source code                                                                                                                                                                                 | Browser                        | TERVERIFIKASI; FreeMarker/BFO dari ringkasan pencarian                    |
| SAP S/4HANA      | [Unduh template, edit di Adobe LiveCycle Designer, unggah lagi](https://learning.sap.com/courses/implementing-sap-s-4hana-cloud-public-edition/using-key-user-in-app-extensibility-to-customize-output-management-templates)                                                                                       | Desktop                        | Ringkasan pencarian                                                       |

Pelajaran (ASUMSI):

- Designer di browser lazim. Desktop yang ditemukan adalah jalur SAP (dan alat Office), jadi alasan desktop terkuat tetap konsultan migrasi (§6).
- Typst sebagai renderer template sudah dipakai Frappe.
- Versi template immutable dan kontrak berversi mengurangi masalah upgrade seperti yang diperingatkan Odoo.
- Odoo, Frappe, dan NetSuite mengizinkan kode di template. Tumaata sengaja tidak.
- [frappe/print_designer](https://www.github.com/frappe/print_designer) berlisensi AGPL-3.0 (ringkasan pencarian): jangan salin kodenya tanpa menilai kewajibannya.

## 8. Hasil spike lokal (2026-12-24)

PO sintetis 200 baris di Windows, Node 24, dengan file font yang sama (Noto Sans, JP, KR). Kode spike ada di luar repo (`tumaata-engine-spike`), jadi angka ini belum bisa diulang dari repo ini.

| Engine                                              | Halaman | veraPDF PDF/A-2u                               | Blok posisi absolut               |
| --------------------------------------------------- | ------- | ---------------------------------------------- | --------------------------------- |
| pdfnative 1.9.0                                     | 5       | lolos                                          | tidak ada di API-nya; tidak diuji |
| Typst 0.14.2 native (typst.ts 0.7.0)                | 7       | lolos                                          | ya                                |
| Typst 0.14.2 WASM (typst.ts 0.7.0)                  | 7       | gagal: opsi PDF/A tidak ditemukan di build ini | ya                                |
| Typst 0.15.1 native (typst.ts 0.8.0-rc4, pra-rilis) | 7       | lolos                                          | ya                                |
| Typst 0.15.1 WASM (typst.ts 0.8.0-rc4, pra-rilis)   | 7       | lolos                                          | ya                                |

Lolos di kelimanya: 200 baris lengkap dan berurutan, header tabel berulang, tidak ada baris terbelah, "Halaman x dari y", total sama dengan fixture, teks Jepang dan Korea terekstrak, teks mirip kode tercetak apa adanya, render ulang menghasilkan hash sama. Selisih jumlah halaman berasal dari spasi dan gaya, bukan kemampuan.

Temuan:

- Typst 0.15.1 **native dan WASM menghasilkan file identik byte per byte** pada mesin ini. Versinya pra-rilis, jadi belum untuk produksi.
- pdfnative gagal kriteria 4, sehingga menurut aturan §1 **Typst dipilih untuk template Designer** (usulan; keputusan tetap lewat ADR).
- Teks Jepang dan Korea di hasil pdfnative tampak lebih pudar; penyebabnya belum diperiksa.

Pengukuran (median tiga kali, sebelum dua perbaikan kecil di template Typst):

|                      | pdfnative | Typst native  | Typst WASM    |
| -------------------- | --------- | ------------- | ------------- |
| Render pertama       | 0,4 detik | 0,2–0,3 detik | 0,6–1,0 detik |
| Memori puncak proses | 278 MB    | 147–148 MB    | 252–268 MB    |
| Memori WASM          | -         | -             | 56–57 MB      |

Untuk preview di browser (Typst 0.15.1): engine 29 MB (sekitar 11 MB gzip), font 22 MB sebelum kompresi.

Belum diuji: WASM di browser, kesamaan hash di Linux, Cloudflare Workers (memori WASM di bawah 128 MB belum membuktikan muat, karena heap JavaScript ikut dihitung), pdfnative 1.7.0, pemblokiran akses file dan package di Typst, serta golden image. Tampilan yang dilihat mata hanya pdfnative dan Typst 0.15.1 WASM.
