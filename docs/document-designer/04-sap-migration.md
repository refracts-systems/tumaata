# Document Designer — Langkah 4: Migrasi SAP (XDP)

- Tanggal: 2026-12-24.
- **Sampel: belum ada.** Placeholder path di permintaan tidak diisi (TERVERIFIKASI), dan repo tidak berisi `*.xdp`/`*.xfa` (`git ls-files`, TERVERIFIKASI).
- Karena itu **tingkat kompatibilitas tidak dinilai**. Dokumen ini hanya berisi metode inventarisasi, cakupan, dan sampel yang harus dikumpulkan.

## 1. Cakupan yang sudah diputuskan

- Impor **satu arah**: XDP → template native. Tidak ada ekspor XDP, tidak ada runtime XFA.
- Script FormCalc/JavaScript diinventarisasi untuk **ditulis ulang** (biasanya jadi field yang dihitung server); tidak pernah dijalankan atau diterjemahkan otomatis.
- Hasil impor selalu **draft** disertai laporan; tidak pernah dipublikasikan otomatis.
- XFA disebut deprecated di PDF 2.0 oleh sumber sekunder; teks ISO tidak saya baca (BELUM DIKETAHUI dari sumber resmi). Keputusan "tanpa runtime XFA" tidak bergantung padanya.

## 2. Perilaku importer (usulan, ASUMSI)

- Berjalan lokal di Designer; file tidak diunggah.
- XDP diperlakukan sebagai input bermusuhan: DTD dan external entity dimatikan, batas ukuran dan kedalaman, tanpa mengikuti referensi eksternal.
- Data contoh yang tertanam (dataset, nilai default, preview data) **dibuang**, tidak disalin ke template atau laporan.
- Laporan menyebut jalur elemen, jenis, kelas, dan alasan. Isi teks statis hanya disalin ke template, tidak ke laporan.

## 3. Inventaris yang diisi per sampel

Kelas: **Otomatis**, **Perlu review**, **Tidak didukung**. Kolom kelas yang belum bisa ditentukan tanpa sampel ditulis "menunggu sampel".

| Kategori                                                                   | Yang dicatat                                        | Kelas                                                                         |
| -------------------------------------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------- |
| Ukuran halaman, master page, content area                                  | Jumlah, ukuran, margin, perbedaan halaman pertama   | menunggu sampel                                                               |
| Subform posisi tetap                                                       | Koordinat, tumpang tindih                           | menunggu sampel (bergantung `positioned`, lihat `03`)                         |
| Subform mengalir dan berulang                                              | Kedalaman nesting, `occur`, overflow leader/trailer | menunggu sampel                                                               |
| Tabel                                                                      | Lebar kolom, sel gabung, header berulang            | menunggu sampel                                                               |
| Binding                                                                    | Jalur data → field kontrak                          | Perlu review (pemetaan ke kontrak tumaata selalu keputusan manusia)           |
| Script FormCalc/JavaScript                                                 | Lokasi, event, tujuan                               | Tulis ulang (keputusan cakupan)                                               |
| Subtotal "dipindahkan"                                                     | Ada/tidak                                           | Tidak didukung di rilis pertama                                               |
| Field interaktif, tombol, signature interaktif, dynamic reflow oleh script | Ada/tidak                                           | Tidak didukung (dokumen cetak, tanpa runtime XFA)                             |
| Font                                                                       | Nama, gaya, di-embed atau tidak, lisensi            | Perlu review (lisensi font tidak ikut pindah)                                 |
| Image                                                                      | Tertanam atau referensi server/MIME repository      | menunggu sampel                                                               |
| Barcode                                                                    | Simbologi                                           | menunggu sampel (engine saat ini: Code128, QR — TERVERIFIKASI `DocumentNode`) |
| Locale dan format (picture clause)                                         | Pola tanggal/angka                                  | menunggu sampel                                                               |

## 4. Pekerjaan di luar XDP

XDP hanya layout. Berikut tidak ikut diimpor dan harus dikerjakan terpisah (pembagian objek SAP: ASUMSI dari pengetahuan umum; SAP Help yang ditemukan menyebut context sebagai penghubung interface dan layout di transaksi SFP).

| Bagian SAP                                         | Padanan yang harus dibuat                                | Pemilik                                              |
| -------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------- |
| Interface form (parameter, tipe)                   | Pemetaan ke Document Data Contract                       | Modul pemilik                                        |
| Context (struktur, kondisi tampil)                 | Field kontrak; kondisi menjadi data atau `hideWhenEmpty` | Modul pemilik                                        |
| Initialization / ABAP code di interface            | Logika server di modul pemilik                           | Modul pemilik                                        |
| Print program / driver                             | Render job                                               | tumaata                                              |
| Penentuan output (kondisi output, bahasa, printer) | Penetapan template, kirim, cetak                         | Keputusan terpisah                                   |
| Teks SAP (SO10, teks material/dokumen)             | Sumber data teks dan terjemahan                          | Belum ada di model (TERVERIFIKASI: PO tanpa catatan) |
| Image di SE78 / MIME                               | Aset template                                            | Designer                                             |
| Field SAP yang tidak ada di tumaata                | Perubahan domain atau custom field (ADR-0109)            | Keputusan bisnis                                     |

## 5. Sampel yang harus dikumpulkan

Per tipe dokumen prioritas (mulai dari Purchase Order):

1. File XDP layout dari SFP (SAP KBA [2360669](https://userapps.support.sap.com/sap/support/knowledge/en/2360669) membahas unduh layout; langkah persisnya per release BELUM DIKETAHUI).
2. Definisi interface dan context (ekspor atau tangkapan layar), termasuk kode inisialisasi.
3. Nama dan kode print program, serta kondisi output yang memilih form.
4. PDF hasil cetak **dengan data fiktif** dari sistem uji: satu halaman, banyak halaman, teks panjang, kasus kosong, tiap bahasa.
5. Daftar font yang terpasang di ADS beserta lisensinya.
6. Logo dan gambar yang dirujuk.
7. Versi SAP (ECC/S4), versi Designer, dan apakah form memakai Smart Forms atau SAPscript (keduanya **bukan** XDP dan di luar cakupan).
8. Jumlah form custom yang mau dipindahkan, diurutkan menurut volume cetak.

Minimum yang berguna: 3–5 form nyata dengan kerumitan berbeda, termasuk yang paling rumit.

**Penanganan data:** minta data uji fiktif sejak awal. Jangan memasukkan sampel ke repo ini (repo publik). Simpan di lokasi terbatas, dan periksa XDP dari data tertanam sebelum dibagikan.
