# Document Designer: panduan untuk agen

> Diputuskan di [ADR-0238](../decisions/0238-let-programs-write-forms-by-their-parts.md) dan
> [ADR-0237](../decisions/0237-keep-simple-and-advanced-forms-apart.md). Semua alamat memakai token
> pengguna dan header `x-tenant-id`. Agen tidak punya hak sendiri.

## Urutan kerja lewat API

| Langkah | Alamat | Hasil |
| --- | --- | --- |
| 1. Lihat jenis dokumen dan hak | `GET /document-templates` | `documentType`, `mayDesign`, `mayPublish` |
| 2. Baca bentuk formulir | `GET /document-templates/:documentType/schema` | JSON Schema `simple`, `advanced`, `edit` |
| 3. Baca data dan contohnya | `GET /document-templates/:documentType/fields` | Data yang boleh dicetak, labelnya, kerangka, dan dokumen contoh |
| 4. Periksa tanpa menyimpan | `POST /document-templates/:documentType/check` | `problems`: `kind`, `node`, `detail` |
| 5. Buat | `POST /document-templates/:documentType/templates` | Formulir dengan `id` dan `revision` |
| 6. Ubah per bagian | `POST /document-templates/:documentType/templates/:id/edits` | Formulir terbaru dan `problems` yang tersisa |
| 7. Naikkan ke versi lengkap | `POST /document-templates/:documentType/templates/:id/advanced` | Formulir lengkap yang baru |

Menerbitkan (`POST …/versions`) butuh hak sendiri. Biasanya itu keputusan orangnya.

## Contoh perubahan

Formulir sederhana:

```json
{
  "expectedRevision": 3,
  "edits": [
    { "edit": "change", "id": "title", "values": { "id": "TAGIHAN" } },
    { "edit": "change", "id": "look", "values": { "style": "band", "accent": "#2e5a87" } },
    { "edit": "change", "id": "facts.currency", "values": { "shown": true } },
    { "edit": "move", "id": "closing.2", "place": 1 }
  ]
}
```

Formulir lengkap:

```json
{
  "expectedRevision": 1,
  "edits": [
    { "edit": "change", "id": "main", "values": { "paper": { "margin": { "top": 35 } } } },
    {
      "edit": "insert",
      "into": "main",
      "place": 1,
      "node": { "id": "sapaan", "kind": "text", "runs": [{ "text": { "id": "Dengan hormat," } }] }
    },
    { "edit": "remove", "id": "in-words" }
  ]
}
```

- `values` mengikuti JSON Merge Patch: objek digabung, daftar diganti utuh, dan `null` menghapus nilai
  opsional.
- Semua perubahan masuk, atau tidak satu pun. Penolakan `409` membawa `problems` dengan `id` bagiannya.
- `DocumentTemplateRevisionConflict` berarti orang lain menyimpan lebih dulu: baca ulang, lalu ulangi.
- `DocumentTemplateLevelFixed` berarti tingkatnya salah: sederhana tetap sederhana, lengkap tetap lengkap.

## Lewat layar

- `/document-designer?type=<documentType>&form=<id>` membuka formulir di layar sesuai tingkatnya.
- Setiap bagian adalah tombol atau butir pohon dengan nama yang terbaca. Deskripsinya adalah `id` yang sama
  dengan di API, juga di atribut `data-part`.
- "Isi formulir (JSON)" menampilkan seluruh formulir sebagai teks. Tempel hasil ubahan, lalu "Terapkan".
  Teks yang salah ditolak dengan alasannya, dan perubahan yang masuk bisa diurungkan.
- Hasil pemeriksaan selalu berupa teks: "Semua contoh tercetak utuh." atau daftar masalah.
