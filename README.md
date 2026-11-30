# FluxionLab

Studio desain **3D**, **PCB**, dan **sketsa CAD 2D** berbasis AI yang berjalan di komputer sendiri. Semua fitur AI bersifat opsional dan sepenuhnya Anda atur sendiri: pakai API key dari penyedia yang sudah Anda langgan (Claude atau layanan apa pun dengan API kompatibel OpenAI: OpenAI, OpenRouter, Ollama, dan lainnya). Semuanya juga bisa dikendalikan lewat MCP dan REST API.

## Menjalankan

Butuh Node.js 22.15 atau lebih baru.

```bash
npm ci
```

```bash
npm run dev
```

Untuk pemakaian sehari-hari, gunakan hasil build:

```bash
npm run build && npm start
```

Server hanya menerima koneksi dari komputer ini (`127.0.0.1:3000`). Isi API key Claude atau tambah koneksi model lain di tab **Pengaturan**, tanpa restart. Pemakaian API dikenai biaya oleh penyedianya.

### Pengaturan AI (tanpa environment)

Tidak ada konfigurasi AI lewat file `.env` atau environment. Semuanya di tab **Pengaturan** (ada di semua halaman):

- API key Claude, dan sebanyak mungkin koneksi API kompatibel OpenAI (alamat, nama model, kunci).
- **Perilaku AI**: batas waktu per panggilan (1 sampai 900 detik), batas token jawaban, temperature (khusus model kompatibel OpenAI), dan instruksi tambahan yang ditambahkan ke setiap permintaan AI (gaya jawaban atau preferensi; tidak mengubah format keluaran).
- Model yang dipakai dipilih di tiap panel AI. Fitur manual tidak butuh kunci sama sekali.

## Fitur

### Percakapan (3D dan PCB)
- Daftar percakapan terpisah untuk 3D dan PCB, di tab **AI**: buat baru, pindah, ganti nama, hapus. Judul diambil dari prompt pertama.
- Tiap percakapan punya riwayat chat **dan desainnya sendiri**. Pindah percakapan ikut mengganti desain di layar, dan riwayat urungkan/ulangi dikosongkan.
- AI menerima paling banyak 20 pesan terakhir dari percakapan aktif, termasuk lampiran lama (yang terbaru didahulukan, dalam batas satu permintaan). Riwayat yang lebih panjang menambah pemakaian token.
- Hanya permintaan yang berhasil yang dicatat. Percakapan tidak bisa diganti dari panel selagi AI bekerja.
- MCP dan REST selalu bekerja pada desain percakapan yang sedang aktif.

### Desain 3D (`/studio`)
- Buat dan revisi scene dari tulisan, gambar, PDF, atau file teks.
- Seret objek langsung di canvas untuk memindahkan secara mendatar; tahan `Shift` (atau tombol Naik-turun) untuk mengubah tinggi. Bidang datar harus dipilih dulu sebelum bisa diseret.
- Edit manual, duplikat, urungkan/ulangi. Pintasan: `Delete`, `⌘/Ctrl+Z`, tambah `Shift` untuk ulangi.
- Ekspor GLB, OBJ, STL, JSON. STL: sumbu Z ke atas, titik terendah di Z=0, 1 satuan = 1 mm, `plane` dilewati.

### Sketsa CAD 2D (`/cad`)
Untuk denah rumah, bagian mekanik, atau gambar apa pun. Kanvas SVG dengan sumbu Y ke atas dan satuan mm/cm/m.
- **Manual**: alat Garis, Dinding (tebal diatur, bersambung), Persegi, Lingkaran, Busur, Polyline, Teks, dan Ukuran (panjang dihitung otomatis). Tempel ke kisi dan ke ujung objek, `Shift` untuk lurus, seret untuk memindahkan, edit angka di tab Objek, layer (warna, tampil/sembunyi), urungkan/ulangi, gandakan.
- **AI (opsional)**: deskripsikan denah atau bagian, atau lampirkan foto sketsa tangan, gambar, atau PDF. Revisi dengan perintah lanjutan; objek yang tidak diminta berubah dipertahankan. Tiap percakapan punya sketsanya sendiri.
- Pintasan: `V` pilih, `L` garis, `W` dinding, `R` persegi, `O` lingkaran, `A` busur, `P` polyline (`Enter` selesai, `C` tutup), `T` teks, `D` ukuran, `Esc` batal, `Delete` hapus, `⌘/Ctrl+Z`, `⌘/Ctrl+A`.
- Ekspor **SVG** (siap cetak, hitam-putih), **DXF** (ASCII R12, terbaca aplikasi CAD; dimensi ditulis sebagai garis dan teks), dan JSON (juga bisa diimpor). Ukuran dari AI hanya sketsa kasar: cek sebelum dipakai membangun.

### Desain PCB (`/pcb`)
- AI memilih komponen, netlist, lebar jalur per net, dan tata letak. Ada review AI dan perbaikan masalah.
- **Perbaiki otomatis** (bisa dimatikan): bila hasil gagal cek, model dipanggil satu kali lagi. Hasil perbaikan dipakai hanya jika masalahnya berkurang tanpa membuang komponen.
- Bentuk pad berasal dari pustaka footprint (`lib/pcb.ts`), bukan dari AI.
- Autorouter dua lapis dengan lebar jalur per net, dijalankan di Web Worker.
- DRC geometris yang terpisah dari router: korsleting, jarak tembaga, jarak ke tepi, net terputus.
- Ekspor ZIP: Gerber (tembaga, mask, silkscreen dengan teks dan penanda pin 1, garis papan), bor Excellon, BOM, posisi komponen, ringkasan fabrikasi.
- Canvas 2D: seret latar untuk geser, roda/cubit untuk zoom, putar tampilan per 90° (tidak mengubah desain), seret komponen untuk memindahkan.
- Canvas 3D: seret untuk memutar, klik kanan untuk geser, roda untuk zoom, seret komponen untuk memindahkan, plus posisi Miring/Atas/Bawah. Bentuk komponen hanya ilustrasi.
- Pintasan: `R` putar, `Delete` hapus, panah geser 0,5 mm (`Shift` 2,54 mm), urungkan/ulangi.

#### Inspeksi PCB (tab **Inspeksi**)
- **Foto papan** (1 sampai 4 gambar, bisa tempel atau seret): AI mencari jembatan solder, solder dingin atau kurang, komponen hilang/salah/terbalik, pad terangkat, jalur rusak, kotoran, dan cacat silkscreen. Tiap temuan punya tingkat, kategori, keyakinan, dan kotak penanda di foto. Foto yang buram atau miring membuat AI menjawab "belum pasti". Opsional: kirim komponen dan net desain sebagai pembanding.
- **Inspeksi desain**: AI memeriksa desain di layar bersama hasil cek otomatis (pinout, dekopling, polaritas, lebar jalur, penempatan) dan memberi temuan per komponen.
- **Manual**: tambah temuan sendiri, gambar kotak di foto dengan menyeret, ubah status (terbuka, dikonfirmasi, diabaikan, selesai), beri catatan, dan atur penilaian akhir. Tanpa AI pun bisa dipakai.
- Menjalankan ulang AI hanya mengganti hasil AI sebelumnya dari jenis yang sama; temuan manual tidak hilang. Laporan bisa diunduh sebagai Markdown. Tersimpan di `.data/inspection.json` (tanpa foto; foto hanya ada di browser selama halaman terbuka).
- Hasil AI adalah bantuan, bukan pengganti inspeksi visual/AOI oleh orang.

#### BOM (tab **BOM**)
- Baris digabung per nilai, footprint, dan isian. Isi **MPN**, **deskripsi**, dan **harga satuan** sendiri; total biaya dihitung dan baris tanpa harga dilaporkan. Isian ikut urungkan/ulangi, ekspor JSON, `bom.csv` di ZIP Gerber, dan tombol Unduh BOM (CSV).
- **Saran AI (opsional)** hanya mengisi MPN/deskripsi yang masih kosong dan tidak menimpa isian Anda. Nomor part dari AI bisa keliru: cek ke datasheet dan toko.
- AI perancang tidak melihat atau mengubah isian BOM; isian dipertahankan untuk komponen yang tidak berubah.

## Integrasi

**MCP** (Streamable HTTP):

```bash
claude mcp add --transport http fluxion3d http://localhost:3000/api/mcp
```

| Bagian | Tool MCP | REST |
|---|---|---|
| 3D | `get_scene`, `set_scene`, `add_objects`, `update_object`, `remove_objects`, `undo`, `redo` | `GET/POST /api/scene` (`add`, `update`, `remove`, `replace`, `undo`, `redo`) |
| PCB | `get_board`, `set_board`, `move_component`, `remove_component`, `undo_board`, `redo_board` | `GET/POST /api/pcb` (`replace`, `move`, `remove`, `rules`, `undo`, `redo`) |
| BOM dan inspeksi PCB | `get_bom`, `get_inspection` (baca saja) | `GET/POST /api/inspection` (`add`, `update`, `remove`, `verdict`, `clear`, `undo`, `redo`) |
| Sketsa CAD | `get_sketch`, `set_sketch`, `add_entities`, `update_entity`, `move_entities`, `remove_entities`, `undo_sketch`, `redo_sketch` | `GET/POST /api/sketch` (`replace`, `add`, `update`, `remove`, `move`, `layer`, `removeLayer`, `meta`, `undo`, `redo`) |

`GET /api/health` untuk pengecekan hidup.

## Data dan keamanan

- Semua data ada di `.data/` (tidak masuk git, file berizin 600): `scene.json`, `pcb.json`, `sketch.json`, `inspection.json`, riwayatnya, `settings.json`, riwayat chat (`conversations-*.json`), dan lampiran yang pernah dikirim (`attachments/`, terhapus bersama percakapannya). Penulisan bersifat atomik; file rusak dipindahkan ke `*.rusak-*`, tidak ditimpa. Cadangkan folder ini bila desainnya penting.
- **API key disimpan sebagai teks biasa** di `.data/settings.json`. Kunci tidak dikirim balik ke browser dan disensor dari pesan galat.
- API menolak permintaan lintas situs dan host non-lokal. `FLUXION_API_TOKEN` (di `.env.local`) mengizinkan akses scene/PCB/MCP dengan `Authorization: Bearer …`; pengaturan dan riwayat percakapan selalu hanya lokal.
- Ukuran badan permintaan dibatasi, paling banyak 2 permintaan AI bersamaan, batas waktu AI 280 detik, pengalihan dari penyedia model ditolak, dan header keamanan (termasuk CSP) dipasang.
- Log server berupa satu baris JSON per kejadian, termasuk pemakaian token, tanpa kunci, prompt, atau lampiran.

**Ini aplikasi untuk satu pengguna di komputer sendiri.** Jangan di-deploy publik: belum ada login, pemisahan data antar-pengguna, atau pembatasan per pengguna.

## Pengembangan

```bash
npm run check
```

Menjalankan typecheck, lint, test, dan build. CI (`.github/workflows/ci.yml`) menjalankan hal yang sama ditambah `npm audit`. Test memakai `node:test`, penyedia model tiruan, dan folder data sementara, jadi tidak menyentuh `.data/` dan tidak memanggil API berbayar. Termasuk uji acak 150 papan yang hasil routing-nya wajib lolos DRC.

## Sebelum memesan PCB

Cek di aplikasi tidak menilai benar tidaknya rangkaian. Cocokkan pinout dan nilai komponen dengan datasheet, buka ZIP di penampil Gerber, lalu jalankan DFM pabrik.

## Batasan yang diketahui

- PCB: komponen hanya di lapisan atas; footprint terbatas pada pustaka; tanpa copper pour, editor jalur manual, ERC, simulasi, atau impor/ekspor KiCad. Router bisa gagal pada papan padat (dilaporkan sebagai "belum tersambung").
- Sketsa CAD: hanya 2D; tanpa pola arsir, blok/simbol, trim/offset, atau impor DXF. Paling banyak 500 objek dan 20 layer per sketsa. Dimensi di DXF berupa garis dan teks, bukan entitas DIMENSION.
- Inspeksi PCB: bergantung pada kualitas foto dan penyedia model yang dipilih; foto tidak disimpan di server dan nomor foto mengikuti urutan saat inspeksi dijalankan.
- 3D: bentuk masih primitif; belum ada operasi boolean. Bentuk bertumpuk tidak digabung saat ekspor STL.
- Hanya satu percakapan aktif per bagian (3D, PCB, dan sketsa); semua tab browser, MCP, dan REST berbagi yang aktif itu. Paling banyak 50 percakapan per bagian dan 200 pesan per percakapan.
