# FluxionLab

**Studio desain 3D dan PCB berbantuan AI yang berjalan di komputer Anda sendiri.**

[![CI](https://github.com/joeinus134131/fluxionlab/actions/workflows/ci.yml/badge.svg)](https://github.com/joeinus134131/fluxionlab/actions/workflows/ci.yml)
![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2022.15-5FA04E?logo=nodedotjs&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)

FluxionLab membantu Anda membawa ide menjadi file untuk mesin cetak 3D dan pabrik PCB. Anda bisa memakai Claude atau layanan apa pun dengan API kompatibel OpenAI (OpenAI, OpenRouter, Ollama, dan lainnya). Desain 3D dan PCB juga bisa dikendalikan lewat MCP dan REST API.

> [!IMPORTANT]
> FluxionLab adalah aplikasi untuk **satu pengguna di komputer sendiri**. Jangan di-deploy ke publik: belum ada login, pemisahan data antar-pengguna, atau pembatasan per pengguna.

## Daftar isi

- [Fitur](#fitur)
- [Memulai](#memulai)
- [Konfigurasi](#konfigurasi)
- [Integrasi MCP dan REST](#integrasi-mcp-dan-rest)
- [Arsitektur](#arsitektur)
- [Data dan keamanan](#data-dan-keamanan)
- [Pengembangan](#pengembangan)
- [Batasan yang diketahui](#batasan-yang-diketahui)

## Fitur

### Studio 3D (`/studio`)

- **Desain dengan AI:** buat dan revisi scene dari tulisan, gambar, PDF, atau file teks.
- **Edit langsung:** seret objek di canvas untuk memindahkannya secara mendatar. Tahan `Shift` (atau pakai tombol Naik-turun) untuk mengubah tinggi. Bidang datar harus dipilih dulu sebelum bisa diseret.
- **Edit manual:** atur properti, duplikat, urungkan, dan ulangi.
- **Ekspor:** GLB, OBJ, STL, dan JSON. Pada STL, sumbu Z menghadap ke atas, titik terendah berada di Z=0, 1 satuan = 1 mm, dan objek `plane` dilewati.
- **Simulasi CFD (tab CFD):** uji aliran udara dan panas pada desain Anda, misalnya enclosure dengan kipas dan lubang ventilasi. Beri tiap objek peran (padat, sumber panas dengan daya dalam W, kipas dengan arah dan kecepatan, atau rongga udara), pilih mode terowongan angin atau udara terbuka (konveksi alami), lalu jalankan. Hasilnya tampil langsung di canvas sebagai irisan suhu atau kecepatan, garis aliran, dan suhu tertinggi tiap sumber panas. Solver berjalan di Web Worker pada browser Anda dan berhenti sendiri saat sudah stabil. Peran objek tersimpan di browser (bukan di scene).

### Desain PCB (`/pcb`)

- **Desain dengan AI:** AI memilih komponen, netlist, lebar jalur per net, dan tata letak. Tersedia juga review AI dan perbaikan masalah.
- **Perbaiki otomatis** (bisa dimatikan): bila hasil gagal cek, model dipanggil satu kali lagi. Hasil perbaikan dipakai hanya jika masalahnya berkurang tanpa membuang komponen.
- **Footprint dari pustaka:** bentuk pad berasal dari [`lib/pcb.ts`](lib/pcb.ts), bukan dari AI.
- **Modul siap colok:** `ARDUINO_NANO`, `DFPLAYER_MINI`, dan `RTC_DS3231` (tipe ZS-042, colok di sisi 6 pin), lengkap dengan batas badan modul untuk cek tabrakan. Ukurannya nominal, jadi cocokkan dengan modul fisik sebelum memesan PCB.
- **Autorouter dua lapis** dengan lebar jalur per net, dijalankan di Web Worker.
- **DRC geometris** yang terpisah dari router: korsleting, jarak tembaga, jarak ke tepi, dan net terputus.
- **Ekspor fabrikasi (ZIP):** Gerber (tembaga, mask, silkscreen dengan teks dan penanda pin 1, garis papan), bor Excellon, BOM, posisi komponen, dan ringkasan fabrikasi.
- **Tampilan 2D:** seret latar untuk menggeser, roda atau cubit untuk zoom, putar tampilan per 90° tanpa mengubah desain, dan seret komponen untuk memindahkannya.
- **Tampilan 3D:** seret untuk memutar, klik kanan untuk menggeser, roda untuk zoom, dan seret komponen untuk memindahkannya. Tersedia posisi Miring, Atas, dan Bawah. Bentuk komponen hanya ilustrasi.

> [!WARNING]
> Pemeriksaan di aplikasi **tidak menilai benar tidaknya rangkaian**. Sebelum memesan PCB, cocokkan pinout dan nilai komponen dengan datasheet, buka ZIP di penampil Gerber, lalu jalankan DFM pabrik.

### Percakapan

- Daftar percakapan untuk 3D dan PCB terpisah, tersedia di tab **AI**: buat baru, pindah, ganti nama, dan hapus. Judul diambil dari prompt pertama.
- Tiap percakapan punya riwayat chat **dan desainnya sendiri**. Pindah percakapan ikut mengganti desain di layar dan mengosongkan riwayat urungkan/ulangi.
- AI menerima paling banyak 20 pesan terakhir dari percakapan aktif, termasuk lampiran lama (yang terbaru didahulukan, dalam batas satu permintaan). Riwayat yang lebih panjang menambah pemakaian token.
- Hanya permintaan yang berhasil yang dicatat. Percakapan tidak bisa diganti dari panel selagi AI bekerja.

### Pintasan keyboard

| Bagian | Pintasan | Aksi |
|---|---|---|
| 3D | `Delete` | Hapus objek |
| 3D | `⌘/Ctrl` + `Z` | Urungkan (tambah `Shift` untuk ulangi) |
| PCB | `R` | Putar komponen |
| PCB | `Delete` | Hapus komponen |
| PCB | Tombol panah | Geser 0,5 mm (dengan `Shift`: 2,54 mm) |

PCB juga mendukung urungkan dan ulangi.

## Memulai

### Prasyarat

- [Node.js](https://nodejs.org) 22.15 atau lebih baru, beserta npm
- Untuk fitur AI: API key Claude, atau koneksi ke layanan dengan API kompatibel OpenAI

### Instalasi

```bash
git clone https://github.com/joeinus134131/fluxionlab.git
```

```bash
cd fluxionlab
```

```bash
npm ci
```

### Menjalankan

Untuk pengembangan:

```bash
npm run dev
```

Untuk pemakaian sehari-hari, gunakan hasil build:

```bash
npm run build && npm start
```

Buka <http://localhost:3000>. Server hanya menerima koneksi dari komputer ini (`127.0.0.1:3000`).

### Menghubungkan model AI

Buka tab **Pengaturan** di studio, lalu isi API key Claude atau tambahkan koneksi model lain. Perubahan berlaku tanpa restart. Pemakaian API dikenai biaya oleh penyedianya.

## Konfigurasi

API key model diisi lewat tab **Pengaturan**. Variabel lingkungan berikut bersifat opsional. Simpan di `.env.local` (lihat [`.env.example`](.env.example)), lalu restart server.

| Variabel | Default | Keterangan |
|---|---|---|
| `FLUXION_API_TOKEN` | kosong | Mengizinkan akses API scene, PCB, AI, dan MCP dari host non-lokal dengan header `Authorization: Bearer <token>`. Server tetap hanya mendengarkan di `127.0.0.1`. |
| `FLUXION_AI_TIMEOUT_MS` | `280000` | Batas waktu permintaan AI, dalam milidetik. |
| `FLUXION_LOG` | aktif | Isi `silent` untuk mematikan log server. |

## Integrasi MCP dan REST

MCP dan REST selalu bekerja pada desain milik percakapan yang sedang aktif.

Contoh menghubungkan Claude Code ke server MCP (Streamable HTTP) saat aplikasi berjalan:

```bash
claude mcp add --transport http fluxion3d http://localhost:3000/api/mcp
```

| Bagian | Tool MCP | REST (`GET`/`POST`) |
|---|---|---|
| 3D | `get_scene`, `set_scene`, `add_objects`, `update_object`, `remove_objects`, `undo`, `redo` | `/api/scene`, dengan operasi `add`, `update`, `remove`, `replace`, `undo`, `redo` |
| PCB | `get_board`, `set_board`, `move_component`, `remove_component`, `undo_board`, `redo_board` | `/api/pcb`, dengan operasi `replace`, `move`, `remove`, `rules`, `undo`, `redo` |

`GET /api/health` tersedia untuk memeriksa apakah server hidup.

## Arsitektur

```mermaid
flowchart LR
    UI["Browser<br/>Studio 3D dan PCB"] --> API["Next.js<br/>Route Handlers"]
    EXT["Klien MCP dan REST"] --> API
    API --> AI["Penyedia model<br/>Claude / kompatibel OpenAI"]
    API --> DATA[("Penyimpanan lokal<br/>.data/")]
```

**Teknologi:** Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, three.js, Zod, Anthropic SDK, dan MCP SDK.

```text
fluxionlab/
├── app/
│   ├── api/          # Endpoint AI, scene, PCB, MCP, pengaturan, percakapan
│   ├── components/   # Komponen UI bersama
│   ├── pcb/          # Editor PCB
│   └── studio/       # Studio 3D, termasuk panel dan worker CFD
├── lib/              # Logika inti: model AI, penyimpanan, router, DRC, ekspor
│   └── cfd/          # Voxelisasi scene, solver lattice Boltzmann + suhu, streamline
├── tests/            # Test otomatis (node:test)
└── .github/          # Workflow CI
```

## Data dan keamanan

### Penyimpanan

Semua data berada di `.data/`, yang tidak masuk git dan filenya berizin `600`. **Cadangkan folder ini bila desain Anda penting.**

| File atau folder | Isi |
|---|---|
| `scene.json`, `pcb.json`, dan riwayatnya | Desain 3D dan PCB |
| `settings.json` | Pengaturan dan koneksi model |
| `conversations-*.json` | Riwayat chat |
| `attachments/` | Lampiran yang pernah dikirim; terhapus bersama percakapannya |

Penulisan file bersifat atomik. File yang rusak dipindahkan ke `*.rusak-*`, bukan ditimpa.

> [!CAUTION]
> API key disimpan sebagai **teks biasa** di `.data/settings.json`. Kunci tidak dikirim balik ke browser dan disensor dari pesan galat.

### Perlindungan

- API menolak permintaan lintas situs. Host non-lokal ditolak, kecuali permintaan ke API scene, PCB, AI, atau MCP yang membawa `FLUXION_API_TOKEN` yang benar. Pengaturan dan riwayat percakapan selalu hanya lokal.
- Ukuran badan permintaan dibatasi, dan paling banyak 2 permintaan AI boleh berjalan bersamaan.
- Permintaan AI dibatasi 280 detik secara bawaan, dan pengalihan dari penyedia model ditolak.
- Header keamanan, termasuk Content Security Policy (CSP), dipasang.
- Log server berupa satu baris JSON per kejadian, termasuk pemakaian token, tanpa kunci, prompt, atau lampiran.

## Pengembangan

| Perintah | Fungsi |
|---|---|
| `npm run dev` | Menjalankan server pengembangan |
| `npm run typecheck` | Memeriksa tipe TypeScript |
| `npm run lint` | Menjalankan ESLint |
| `npm test` | Menjalankan test otomatis |
| `npm run build` | Membuat build produksi |
| `npm run check` | Menjalankan typecheck, lint, test, dan build sekaligus |

Test memakai `node:test`, penyedia model tiruan, dan folder data sementara, sehingga tidak menyentuh `.data/` dan tidak memanggil API berbayar. Salah satunya adalah uji acak 150 papan yang hasil routing-nya wajib lolos DRC.

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) berjalan pada setiap push dan pull request: typecheck, lint, test, build, serta `npm audit` untuk dependensi produksi (tingkat `high` ke atas).

### Berkontribusi

1. Buat branch baru dari `main`.
2. Lakukan perubahan, dan sertakan test bila relevan.
3. Pastikan `npm run check` lolos.
4. Buka pull request ke `main`.

## Batasan yang diketahui

**PCB**
- Komponen hanya ditempatkan di lapisan atas, dan footprint terbatas pada pustaka.
- Belum ada copper pour, editor jalur manual, ERC, simulasi, atau impor/ekspor KiCad.
- Router bisa gagal pada papan padat. Sambungan yang gagal dilaporkan sebagai "belum tersambung".

**3D**
- Bentuk masih berupa primitif, dan belum ada operasi boolean.
- Bentuk yang bertumpuk tidak digabung saat ekspor STL.

**CFD**
- Hasilnya kualitatif, untuk membandingkan desain dan menemukan titik panas, bukan angka final. Solver memakai lattice Boltzmann D3Q19 dengan model turbulensi Smagorinsky, lapisan batas tidak terurai, dan konduktivitas padatan yang sangat tinggi dibatasi demi kestabilan.
- Fitur yang lebih tipis dari satu sel grid tampil lebih tebal, dan objek yang jauh lebih kecil dari satu sel tidak muncul (panel CFD memberi peringatan). Naikkan resolusi bila perlu.
- Belum ada radiasi, kelembapan, atau tekanan jatuh kipas dari kurva P-Q. Kipas dimodelkan sebagai daerah yang mendorong udara ke kecepatan target.
- Peran objek tersimpan di `localStorage` browser, belum di scene, sehingga tidak ikut ekspor JSON dan tidak terlihat oleh AI atau MCP.

**Percakapan**
- Hanya ada satu percakapan aktif per bagian (3D dan PCB). Semua tab browser, MCP, dan REST berbagi percakapan aktif tersebut.
- Paling banyak 50 percakapan per bagian dan 200 pesan per percakapan.
