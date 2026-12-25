# Document Designer — Roadmap

- Tanggal: 2026-12-24.
- Seluruh isi adalah usulan (ASUMSI). Ukuran relatif: S, M, L, XL; bukan jadwal.

> **Diputuskan di [ADR-0235](../decisions/0235-design-documents-with-one-wasm-layout-engine.md)
> (2026-12-25).** Tahap 1 sampai 3 selesai. Tahap 5 dan 7 selesai sebagai penyimpanan template dan halaman web
> `/document-designer`, tanpa aplikasi desktop. Tahap 6 tetap menunggu gate ADR-0122 dan tahap 8 menunggu sampel XDP.
> Meja kerja designer yang lengkap (menu, alat, penggaris, halaman induk, blok, laporan) diputuskan di
> [ADR-0236](../decisions/0236-give-the-form-designer-a-full-workbench.md). Formulir sederhana dan lengkap
> dipisah di [ADR-0237](../decisions/0237-keep-simple-and-advanced-forms-apart.md), dan cara agen memakainya
> ada di [`06-agents.md`](./06-agents.md).

## Urutan

```mermaid
flowchart LR
  T0[0 Keputusan] --> T1[1 Domain PO] --> T2[2 Snapshot] --> T3[3 Spike engine] --> T4[4 Vertical slice]
  T4 --> T5[5 Template + API] --> T6[6 Gate produksi] --> T7[7 Designer] --> T8[8 Impor XDP]
  S[S1, S2, S4] --> T6
```

Tahap 3 memakai data sintetis, jadi boleh berjalan paralel dengan tahap 1 dan 2.

## Tahap

| Tahap                 | Isi                                                                                                   | Kriteria lolos                                                                                                                          | Risiko                                                    | Ukuran          |
| --------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | --------------- |
| 0. Keputusan          | ADR amandemen ADR-0173, ADR penerbitan PO, ADR klien native                                           | ADR Accepted; tanggal tarif pajak PO diputuskan                                                                                         | Keputusan tertunda menahan semuanya                       | S               |
| 1. Domain PO          | `currency` (PO dan supplier price), `position`, `unit_of_measure`, nilai pajak; laporan data lama; S4 | Tes: PO tanpa mata uang ditolak; mata uang beda dari dasar ditolak; baris lama tetap NULL; migrasi lolos pada salinan data              | Payload API berubah memutus klien; migrasi pada data beku | M–L             |
| 2. Snapshot           | Snapshot saat konfirmasi, `PRC-DOC-1` baru, penanganan PO lama                                        | Ubah nama pemasok setelah konfirmasi, data dokumen tidak berubah; PO tanpa legal entity ditolak; snapshot tidak bisa diubah di database | Capability baca tambahan saat konfirmasi                  | M               |
| 3. Spike engine       | Fixture 200 baris di pdfnative lalu Typst; ADR engine                                                 | 8 kriteria di `03` §5                                                                                                                   | Keduanya gagal satu kriteria; keputusan kompromi          | S–M             |
| **4. Vertical slice** | **Satu PO 200 baris nyata (database sekali pakai) → snapshot → template tulisan tangan → job → PDF**  | Lihat di bawah                                                                                                                          | Batas ADR-0122; pajak > 500 baris                         | M               |
| 5. Template + API     | `document-templates`, `/designer/v1`, publish, preview sintetis, penetapan template                   | Publish dengan binding di luar schema ditolak; versi immutable; tes lintas tenant dan legal entity untuk tiap route                     | Format template terlalu sempit atau terlalu luas          | L               |
| 6. Gate produksi      | Gate rendering ADR-0122 (isolasi, crash recovery, beban, retensi, backup, monitoring), S1, S2         | Semua gate terukur; S1 dan S2 selesai; ADR aktivasi                                                                                     | S1 besar; pertumbuhan `bytea`                             | L               |
| 7. Designer MVP       | Login, keychain, `tumaata://`, kanvas, preview server, publish; installer                             | Pengguna membuat ulang template slice tanpa mengedit JSON; login lolos pada ZITADEL nyata; token tidak pernah tertulis di file biasa    | Dukungan IdP; code signing; versi klien tertinggal        | XL              |
| 8. Impor XDP          | Importer dan laporan                                                                                  | Butuh sampel. Kriteria ditetapkan setelah inventaris; tidak ada data sampel di template/laporan                                         | Kompatibilitas belum diketahui                            | BELUM DIKETAHUI |

## Vertical slice (tahap 4)

Lingkup: tanpa UI designer, tanpa desktop, tanpa produksi.

1. Buat PO 200 baris lewat API publik, dengan mata uang eksplisit dan campuran baris berpajak/tanpa pajak.
2. Konfirmasi (approval bila kebijakan meminta) → snapshot.
3. Job render merakit data dari `recordId`, memakai satu template native dari repo.
4. Worker terisolasi menghasilkan PDF dan artifact.

Lolos jika:

- 200 baris muncul sekali, berurutan menurut `position`;
- total net, pajak, dan gross di PDF sama persis dengan snapshot, dan renderer tidak melakukan aritmetika uang;
- header tabel di tiap halaman, "Halaman x dari y" benar;
- veraPDF PDF/A-2u lolos;
- render ulang dari snapshot yang sama menghasilkan hash yang sama;
- mengubah data master setelah konfirmasi tidak mengubah hasil;
- nilai pajak berlabel "estimasi pajak";
- draft mencetak watermark DRAFT; PO tanpa legal entity ditolak;
- ≤ 10 detik, ≤ 512 MiB;
- pengulangan job (idempotency key sama) tidak membuat artifact kedua.

## Yang sengaja tidak masuk

Multi-currency (D6), subtotal per halaman, font unggahan tenant, ekspor XDP, runtime XFA, script/formula, faktur pajak (output teregulasi).

## Menunggu Anda

1. Tanggal tarif pajak PO: tanggal konfirmasi, atau lain?
2. Sampel XDP: ada atau belum, dan di mana?
3. S1 wajib sebelum render produksi (usulan saya), atau pilot satu legal entity boleh jalan dulu?
