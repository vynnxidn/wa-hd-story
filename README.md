# WA HD Story v2 — WhatsApp Story HD Uploader + Web Dashboard

CLI tools untuk optimasi media (FFmpeg) lalu upload ke WhatsApp Story via Baileys (multi-device), plus manajemen kontak/grup dan riwayat Story.

**v2** menambahkan **Web Dashboard brutalist sederhana (krem/hitam/kuning)** yang ter-bind langsung ke `index.mjs`: satu proses, satu koneksi WhatsApp, dipakai bareng terminal **dan** browser. Upload story adalah area terbesar di tengah layar, **Tag Grup ada di samping upload** (daftarnya dibatasi tingginya dan bisa di-scroll), dan panel-panel lain (status/QR, grup, log, riwayat, kontak, penerima, export) tinggal di dalam **panel dashboard geser** yang bisa dibuka/ditutup kapan saja. Semua fitur CLI punya padanan di browser — semua pemilihan file & export lewat browser, tanpa dialog file sistem sama sekali.

> Clone: `https://github.com/vynnxidn/wa-hd-story.git`

## Screenshot

![Web UI WA HD Story](docs/screenshot.png)

_Tampilan Web UI: Upload Story di tengah (dropzone besar, jenis media, caption, tombol Kirim Story) dengan kolom Tag Grup di sebelah kanannya. Panel lain dibuka lewat tombol "Panel Dashboard" di kanan atas._

---

## Yang Baru di v2

- **Web UI ter-bind ke `index.mjs`** — jalankan `node index.mjs`, dashboard langsung online di `http://localhost:3000`. Tidak ada koneksi WhatsApp ganda.
- **Full-fitur di browser**: upload gambar/video (drag-&-drop), tag grup, daftar & cari kontak, daftar penerima story, riwayat + hapus story, **Group Explorer** (detail + anggota, refresh dari WA), **semua export CSV** sekali klik, refresh database, sinkronisasi grup, log server live, dan QR login langsung di halaman.
- **Tanpa dialog file sistem** — pemilihan file upload dilakukan browser (menu CLI `01`/`02` membuka Panel 01), dan export CSV diunduh dari browser ke folder **Downloads** (menu CLI tetap menyimpan salinan `.csv` di folder project). Pengguna Windows tidak perlu lagi mengetik path manual ber-backslash.
- **Pemilih port interaktif di CLI** — port tidak dibangun diam-diam: status port (tersedia/sibuk) dicek & ditampilkan, kamu memilih (default / port lain / matikan Web UI) lalu wajib konfirmasi *"Apakah kamu yakin?"*. Kalau port sibuk, ditawarkan secara eksplisit: **PAKSA pakai port itu** (proses pemiliknya — PID + nama prosesnya ditampilkan — dihentikan setelah konfirmasi kedua, lalu port dipakai persis), pakai port bebas berikutnya (nomornya disebutkan), atau batal. Mode non-interaktif memakai port default + pemberitahuan dan fallback otomatis ke port bebas berikutnya dengan URL final tercetak (browser langsung dibukakan ke URL yang benar).
- **Kunci satu-instance** (`.wa-instance.lock`) — hanya satu proses yang boleh memegang sesi `auth_info/`. Instance kedua ditolak dengan pesan berisi PID + port pemiliknya, mencegah loop connect/reconnect saling menendang sesi. Lock basi (proses pemilik sudah mati) diambil alih otomatis.
- **Sinkronisasi grup background yang diam** — sinkron otomatis saat connect tidak lagi mencetak apa pun ke terminal (tidak menimpa menu CLI) dan hanya jalan sekali per proses; hasilnya masuk Panel Log Web UI. Sinkronisasi manual (menu `13`/`16`) tetap menampilkan hasilnya di CLI.
- **Siklus koneksi WhatsApp diperbaiki** — soket lama dibersihkan (`end()` + lepas listener) sebelum soket baru dibuat, event dari soket basi diabaikan, dan shutdown (`00`/`Ctrl+C`/`SIGTERM`) menutup server + soket dengan bersih sehingga port langsung bebas.
- **`run.bat`** — pengguna Windows cukup double-click (termasuk penawaran otomatis membersihkan port 3000 yang masih ditempati proses lama, dan pemberitahuan bahwa CLI akan menanyakan pilihan port).
- **Menu CLI 17** — "Buka Web UI di Browser" membuka localhost otomatis (Windows: `cmd /c start`).
- **Riwayat kompatibel dua arah**: entry lama dari `upload.js` (tanpa `id`) tetap bisa dilihat & dihapus dari web.

## Fitur Lengkap: CLI ↔ Web Dashboard

| # | Fitur | CLI (`index.mjs`) | Web Dashboard (browser) |
|---|-------|-------------------|-------------------------|
| 01 | Upload Story Gambar | Menu `01` membuka Panel 01 di browser | Panel **01 Upload** (pilih/drag file gambar) |
| 02 | Upload Story Video HD | Menu `02` membuka Panel 01 di browser | Panel **01 Upload** (video otomatis dikonversi 1080×1920) |
| 03 | Riwayat Story | Menu `03` | Panel **05 Riwayat Story** |
| 04 | Hapus Story | Menu `04` | Tombol **HAPUS** di tiap item riwayat |
| 05 | Daftar Kontak | Menu `05` | Panel **06 Database Kontak** (tabel + muat bertahap) |
| 06 | Cari Kontak | Menu `06` | Kotak cari di Panel 06 |
| 07 | Export Kontak CSV | Menu `07` (salinan di folder project) | Tombol export di Panel 06 / **08 Export Center** |
| 08 | Daftar Grup | Menu `08` | Panel **02 Daftar Grup** |
| 09 | Group Explorer | Menu `09` | Klik baris grup di Panel 02 → detail, anggota, refresh dari WA, export per-grup |
| 10 | Export Semua Grup CSV | Menu `10` (salinan di folder project) | **08 Export Center** |
| 11 | Export Semua Anggota Grup CSV | Menu `11` (salinan di folder project) | **08 Export Center** |
| 12 | Daftar Penerima Story | Menu `12` | Panel **07 Penerima Story** |
| 13 | Sinkronisasi Grup | Menu `13` | Tombol sinkron di Panel 01, 02 & 08 |
| 14 | Export Penerima Story CSV | Menu `14` (salinan di folder project) | Tombol export di Panel 07 / 08 |
| 15 | Export Riwayat Story CSV | Menu `15` (salinan di folder project) | Tombol CSV di Panel 05 / 08 |
| 16 | Refresh Database Kontak | Menu `16` | Tombol "Refresh Database" di Panel 06 & 08 |
| 17 | Buka Web UI | Menu `17` | Sudah di browser 🙂 (otomatis membuka tab) |
| — | Tag grup pada Story | Lewat Panel 01 (menu `01`/`02` membuka browser) | Centang grup di Panel 01 (bisa banyak sekaligus) |
| — | Scan QR login | QR ASCII di terminal | QR gambar di Panel 03 Koneksi (plus terminal) |
| — | Log aktivitas | Output terminal | Panel 04 Log Server (live via SSE) |

## Dependensi

- Node.js >= 18 (disarankan LTS terbaru)
- npm
- FFmpeg (termasuk ffprobe) — untuk konversi video HD
- Git (untuk clone)
- mediainfo — *opsional*

## Instalasi per OS

### Arch Linux
```bash
sudo pacman -S --needed ffmpeg nodejs npm git mediainfo
```

### Debian / Kali / Ubuntu
```bash
sudo apt update
sudo apt install -y ffmpeg nodejs npm git mediainfo
# Jika node versi lama:
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
```

### Fedora
```bash
sudo dnf install -y ffmpeg nodejs npm git mediainfo
```

### macOS (Homebrew)
```bash
brew install ffmpeg node git mediainfo
```

### Windows
1. Install Node.js (LTS) dari https://nodejs.org atau:
   ```powershell
   winget install OpenJS.NodeJS.LTS
   ```
2. Install FFmpeg:
   ```powershell
   winget install Gyan.FFmpeg
   ```
   Atau download manual dari https://ffmpeg.org/download.html lalu tambahkan ke PATH.
3. Install Git: https://git-scm.com (atau `winget install Git.Git`).
4. Dialog file sistem **tidak diperlukan** — semua lewat browser.

## Setup Project
```bash
git clone https://github.com/vynnxidn/wa-hd-story.git
cd wa-hd-story
npm install
```

**Alternatif tanpa Git (download ZIP):**
1. Buka https://github.com/vynnxidn/wa-hd-story → tombol hijau **Code** → **Download ZIP**.
2. Extract ZIP-nya di folder tujuan.
3. Buka folder hasil extract (`wa-hd-story-main`).
4. Windows: double-click `run.bat`. Linux/macOS: jalankan `npm install` lalu `node index.mjs`.

## Menjalankan

### ⭐ Web Dashboard (disarankan) — ter-bind ke `index.mjs`
```bash
node index.mjs        # atau: npm start
# Lalu buka browser:
# http://localhost:3000
```
- CLI dan Web UI jalan dalam **satu proses** dengan satu koneksi WhatsApp yang sama.
- **Port dipilih di CLI, tidak asal bangun:** saat start (terminal interaktif) program mengecek port default (3000) — tercetak statusnya *tersedia* atau *sedang dipakai aplikasi lain* — lalu menawarkan menu `1) Pakai port default  2) Pakai port lain  3) Matikan Web UI`, dan **wajib konfirmasi "Apakah kamu yakin? [y/N]"** sebelum server dibangun. Batal/tidak yakin → balik ke pilihan port. Kalau port yang dipilih lagi sibuk, program **tidak pindah diam-diam**: ditawarkan secara eksplisit (a) **PAKSA pakai port itu** — proses pemilik port (PID-nya ditampilkan) dihentikan setelah konfirmasi kedua, lalu port dipakai, (b) pakai port bebas berikutnya (nomornya disebutkan), atau (c) batal. Di mode non-interaktif (pipe/background) program memakai port default dan memberi pemberitahuan; kalau sibuk otomatis pindah ke port bebas berikutnya (3001, 3002, …) dan URL finalnya tercetak di log `[WEB]` (browser juga langsung dibukakan ke URL yang benar).
- Di menu terminal pilih **`17. Buka Web UI di Browser`** untuk membuka localhost otomatis.
- Scan QR pertama kali tampil di terminal **dan** di Panel 03 halaman web (WhatsApp > Perangkat Tertaut).
- Pilihan environment:
  ```bash
  WEB_PORT=8080 node index.mjs   # ganti port (default 3000)
  NO_WEB=1 node index.mjs        # CLI saja, tanpa Web UI
  HOST=127.0.0.1 node index.mjs  # default; server hanya bind localhost
  ```

### 🪟 Tata Cara Windows — Pakai `run.bat` (paling gampang)

Khusus pengguna Windows: kamu tidak perlu Git (kalau pakai cara ZIP) dan tidak perlu mengetik path file. Semua lewat browser.

#### Persiapan (sekali saja, kalau belum punya)
1. **Install Node.js LTS** — download dari https://nodejs.org lalu Next… Next… Install (biarkan opsi *Add to PATH* tercentang). Lewat terminal juga bisa:
   ```powershell
   winget install OpenJS.NodeJS.LTS
   ```
2. **Install FFmpeg** — hanya wajib kalau mau upload **video** (upload gambar tetap jalan tanpanya):
   ```powershell
   winget install Gyan.FFmpeg
   ```
   Alternatif manual: download dari https://ffmpeg.org/download.html lalu tambahkan ke PATH.
3. **Tutup dan buka ulang CMD/Terminal** (penting, supaya Node & FFmpeg terbaca), lalu cek:
   ```powershell
   node -v
   ffmpeg -version
   ```
   Kalau kedua perintah itu membalas nomor versi, persiapanmu selesai. Git hanya perlu kalau mau cara clone di bawah — cara ZIP tidak butuh Git.

#### Download project (pilih salah satu cara)
**Cara A — ZIP (paling gampang, tanpa Git):**
1. Buka https://github.com/vynnxidn/wa-hd-story
2. Klik tombol hijau **Code** → **Download ZIP**.
3. **Extract** hasil download-nya (klik kanan file ZIP → *Extract All…*). Jangan menjalankan dari dalam ZIP — harus di-extract dulu, karena program perlu menulis file sesi/cache di foldernya.
4. Buka folder hasil extract (biasanya bernama `wa-hd-story-main`).

**Cara B — Git clone:**
1. Buka CMD di folder tujuan (misal `C:\tools`), ketik:
   ```powershell
   git clone https://github.com/vynnxidn/wa-hd-story.git
   cd wa-hd-story
   ```

#### Menjalankan (cara pakai sehari-hari)
1. Di dalam folder project, **double-click `run.bat`**.
   - Jendela hitam (CMD) akan terbuka — **biarkan jendela ini terbuka selama memakai tools**. Menutup jendela ini = mematikan server & koneksi WhatsApp.
   - Kalau Windows menampilkan peringatan SmartScreen ("Windows protected your PC") karena file dari internet: klik **More info → Run anyway** — hanya lakukan ini bila file benar-benar dari repo ini.
   - Tidak perlu *Run as administrator*.
2. **Pertama kali saja:** akan terlihat tulisan `Install dependensi dulu (npm install)…`. Tunggu sampai selesai (butuh internet, bisa beberapa menit) — jangan ditutup. Kali berikutnya langsung jalan.
3. Kalau FFmpeg belum terinstall akan muncul `PERINGATAN` — itu bukan error fatal: upload gambar tetap bisa, install FFmpeg kapan saja lalu ulangi langkah 1 dari atas.
4. **Pilih port:** jendela hitam akan menampilkan cek port (tersedia/sibuk) + menu pilihan. Ketik **`1`** lalu Enter untuk port default 3000 (atau `2` untuk port lain, `3` untuk mematikan Web UI), lalu ketik **`y`** saat ditanya "Apakah kamu yakin?". Kalau portnya sedang dipakai proses lain, kamu ditawari opsi eksplisit: **PAKSA** (proses pemilik port — PID + namanya ditampilkan — dihentikan setelah konfirmasi kedua, lalu port itu yang dipakai), pakai port bebas berikutnya (nomornya disebutkan), atau batal.
5. Buka browser, ketik **http://localhost:3000** (sesuaikan dengan port yang kamu pilih) — atau di jendela hitam ketik **`17`** lalu Enter untuk membukanya otomatis.
6. **Login pertama kali:** buka **Panel Dashboard** (tombol kanan atas) → di Panel **03 Koneksi WhatsApp** akan tampil QR. Di HP: WhatsApp → **Perangkat Tertaut** → **Tautkan Perangkat** → scan QR itu. Berhasil kalau pill status di kanan atas berubah hijau **TERHUBUNG**. Login berikutnya tidak perlu scan lagi selama folder `auth_info/` tidak dihapus.
7. **Upload story:** di **01 Upload Story** (tengah layar) — seret file (JPG/PNG/WEBP/MP4/dll) ke dropzone besar, atau klik kotaknya lalu pilih file → isi caption (boleh kosong) → centang grup yang mau di-tag di kolom **Tag Grup sebelah kanan upload** (boleh kosong) → klik **Kirim Story**. Tunggu sampai progress selesai. Video yang besar butuh waktu lebih lama karena dikonversi HD 1080×1920 dulu di komputer ini. Panel lain (koneksi/QR, grup, log, riwayat, kontak, penerima, export) ada di **Panel Dashboard** geser — buka pakai tombol di kanan atas.
8. **Selesai memakai:** di jendela hitam pilih menu **`00`** lalu Enter (atau tekan `Ctrl+C`), atau cukup tutup jendelanya.

#### Kalau ada masalah (arti pesan di jendela hitam)
| Pesan di jendela hitam | Artinya & solusinya |
|--------------------------|---------------------|
| `Node.js belum terinstall atau belum masuk PATH` | Install Node.js LTS (langkah Persiapan 1), tutup CMD, buka lagi, lalu double-click `run.bat` lagi. |
| `PERINGATAN: FFmpeg belum terinstall` | Install FFmpeg (Persiapan 2). Video butuh ini; gambar bisa tetap jalan. |
| `npm install gagal` | Cek internet, lalu double-click `run.bat` lagi. |
| Jendela langsung tertutup sendiri | Errornya hilang terlalu cepat untuk dibaca. Buka CMD **di dalam folder project** (klik address bar Explorer, ketik `cmd`, Enter), jalankan `.\run.bat` — error akan terlihat dan tidak langsung hilang. |
| Browser bilang localhost tidak bisa dibuka | Server belum jalan: pastikan jendela hitam masih terbuka dan ada tulisan `[WEB] UI jalan di …`. Kalau port 3000 sibuk, server otomatis pindah ke 3001/3002 dst — pakai URL yang tercetak di log. `run.bat` juga akan menawari menutup proses lama di port 3000. |
| Popup Windows Firewall saat pertama jalan | Klik **Allow access** (network Private). Dashboard hanya jalan di localhost komputer sendiri. |
| QR tidak muncul / kedaluwarsa | Refresh halaman browser (F5) — QR baru dibuat otomatis ±20 detik. |
| Upload video selalu gagal, gambar berhasil | Hampir pasti FFmpeg belum terinstall/belum masuk PATH — jalankan `ffmpeg -version` di CMD baru untuk mengecek. |

> Ringkasan alur Windows: **extract ZIP → double-click `run.bat` → buka http://localhost:3000 → scan QR sekali → drag file → Upload.**

### Standalone Web UI (alternatif lama)
```bash
npm run web        # node web.mjs — server web tanpa menu CLI
```
> ⚠️ **Jangan jalankan `web.mjs` bersamaan dengan `index.mjs`** — keduanya memakai port yang sama dan folder sesi `auth_info/` yang sama. Pilih salah satu.

### Menu interaktif CLI (semua fitur)
```bash
node index.mjs
```
Menu `01`–`17` seperti tabel di atas. Upload langsung via CLI lama juga tetap bisa:
```bash
# Video
node upload.js "C:\path\video.mp4" "Caption opsional"      # Windows
./wa-hd.sh /path/video.mp4 "Caption opsional"              # Linux/macOS/Git Bash
# Gambar
node upload-kg.js "C:\path\gambar.jpg" "Caption opsional"  # Windows
./wa-kg.sh /path/gambar.jpg "Caption opsional"             # Linux/macOS/Git Bash
```

### Menu shell (upload cepat) — Linux/macOS/Git Bash
```bash
chmod +x story.sh wa-hd.sh wa-kg.sh web.sh
./story.sh
```

### Hapus Story via riwayat (CLI)
```bash
node delete-story.js list
node delete-story.js delete <index>
```

## Panduan Dashboard Web

| Panel | Isi |
|-------|-----|
| **01 Upload Story** | Area utama di tengah layar: dropzone besar drag-&-drop / klik pilih file, pilihan Gambar/Video, caption, tombol Kirim Story + progress bar. **Tag Grup ada di kolom samping upload** (filter + daftar centang banyak, tingginya dibatasi 300px dan bisa di-scroll). Video dikonversi HD 1080×1920 via FFmpeg; gambar JPG/PNG/WEBP dikirim apa adanya. |
| **02 Daftar Grup + Explorer** | Tabel semua grup — klik baris untuk detail (nama, ID, owner, tanggal dibuat, deskripsi, jumlah anggota), daftar anggota & role, tombol refresh dari WA, dan export CSV per-grup (anggota / info). |
| **03 Koneksi WhatsApp** | Status terhubung/terputus, akun yang dipakai, dan QR untuk login/scan ulang. |
| **04 Log Server** | Log aktivitas live (koneksi, sinkronisasi, upload, error). |
| **05 Riwayat Story** | Semua story yang pernah terkirim dari tools ini + tombol hapus per item + export riwayat CSV. |
| **06 Database Kontak** | Tabel kontak dengan pencarian nama/nomor/JID, muat bertahap, export kontak CSV, dan Refresh Database Kontak. |
| **07 Penerima Story** | Daftar penerima story valid saat ini (kontak tersinkron + anggota grup, tanpa akun sendiri), dengan pencarian & export CSV. |
| **08 Export Center** | Satu tempat untuk semua unduhan CSV: kontak, penerima, semua grup, semua anggota grup, riwayat — ditambah tombol Refresh Database & Sinkronisasi Grup. |

Panel **01 (Upload + Tag Grup)** selalu tampil di tengah. Panel **02–08** ada di dalam **Panel Dashboard geser** di kanan layar: buka dengan tombol **Panel Dashboard** di kanan atas (atau klik pill status koneksi), tutup dengan tombol Tutup, klik area di luar panel, atau tombol `Esc`. Status terakhir panel (terbuka/tertutup) diingat browser.

## API Web (untuk pengembangan)

Server HTTP di `web-server.mjs` (dipakai `index.mjs` dan `web.mjs`) menyediakan:

| Method & Endpoint | Keterangan |
|-------------------|------------|
| `GET /` | Halaman dashboard (`public/index.html`) |
| `GET /api/status` | Status koneksi, akun, QR (data URL), jumlah kontak/grup/penerima |
| `GET /api/events` | Server-Sent Events: log + perubahan status secara live |
| `POST /api/upload` | Upload story; body = file mentah, header `x-filename`, `x-filetype`, `x-story-type`, `x-caption`, `x-group-jids` (JSON) |
| `GET /api/history` | Riwayat story (terbaru dulu) |
| `POST /api/delete` | Hapus story; body `{"id": "..."}` |
| `GET /api/contacts?q=&limit=&offset=` | Daftar/cari kontak (untuk Panel 06) |
| `GET /api/recipients?q=&limit=&offset=` | Daftar penerima story (Panel 07) |
| `GET /api/groups` | Daftar grup ringkas |
| `GET /api/groups/:id` | Detail grup + anggota dari cache |
| `POST /api/groups/:id/refresh` | Ambil ulang metadata grup langsung dari WhatsApp |
| `POST /api/sync-groups` | Sinkronisasi semua grup |
| `POST /api/refresh-database` | Muat ulang database kontak dari cache + sinkron grup |
| `GET /api/export/contacts.csv` | Export kontak |
| `GET /api/export/recipients.csv` | Export penerima story |
| `GET /api/export/groups.csv` | Export semua grup |
| `GET /api/export/all-group-members.csv` | Export semua anggota grup |
| `GET /api/export/history.csv` | Export riwayat story |
| `GET /api/export/group-members.csv?group=<id>` | Export anggota satu grup (Group Explorer) |
| `GET /api/export/group-info.csv?group=<id>` | Export info satu grup (Group Explorer) |

Semua CSV berformat sama dengan export CLI (header Bahasa Indonesia, BOM UTF-8 agar rapi di Excel) dan **terunduh langsung oleh browser ke folder Downloads** (server lokal membalas dengan `Content-Disposition: attachment`). Export dari menu CLI tidak lewat browser: file ditulis ke folder project ini apa adanya (`contacts.csv`, `groups.csv`, dst) dan terminal mencetak lokasinya.

## Struktur File

```
wa-hd-story/
├── index.mjs        # CLI utama + Web UI ter-bind (utama, v2)
├── web-server.mjs   # Server HTTP bersama (API + SSE + static) + pemilih port & kunci instance
├── web.mjs          # Web UI standalone (npm run web) — alternatif
├── public/
│   └── index.html   # Web UI brutalist: upload di tengah + Tag Grup di samping, panel lain di drawer geser
├── docs/
│   └── screenshot.png # Screenshot Web UI (ditampilkan di README bagian atas)
├── upload.js        # Upload video langsung (warisan v1)
├── upload-kg.js     # Upload gambar langsung (warisan v1)
├── delete-story.js  # Hapus story via CLI
├── story.sh / wa-hd.sh / wa-kg.sh / web.sh
├── run.bat          # Launcher Windows (double-click)
├── .wa-instance.lock # Kunci satu-instance (dibuat otomatis saat program jalan)
├── auth_info/       # Sesi WhatsApp (RAHASIA — jangan dibagikan)
├── contacts.json / contacts_cache.json / groups_cache.json / history.json
└── temp_media/      # Media sementara (konversi & upload)
```

## Penyimpanan Data (otomatis)
Semua data disimpan di folder project:
- `auth_info/` — sesi WhatsApp (dibuat saat login pertama)
- `contacts.json`, `contacts_cache.json` — kontak
- `groups_cache.json` — grup
- `history.json` — riwayat Story
- `temp_media/` — media sementara
- `.wa-instance.lock` — kunci satu-instance (PID + port proses yang sedang jalan; terlepas otomatis saat program mati, basi diambil alih)
- `*.csv` di folder project — salinan hasil export dari menu CLI (export dari browser masuk ke folder **Downloads** sistem, bukan ke sini)

Jangan commit atau repost ke GitHub folder `auth_info/`, `node_modules/`, dan data `*.json` — lihat `.gitignore` di repo. Hapus sebelum push bila perlu.

## Troubleshooting
- **`FFmpeg tidak tersedia`**: pastikan `ffmpeg`/`ffprobe` ada di PATH (`ffmpeg -version`). Windows: `winget install Gyan.FFmpeg`.
- **QR tidak muncul / koneksi gagal**: cek internet, coba ulang; hapus `auth_info/` lalu login ulang. QR juga tampil di Panel 03 dashboard.
- **Port sibuk / nabrak**: biasanya instance WA HD Story lama belum tertutup (jendela hitam/terminal yang lama masih jalan). Sekarang server **otomatis pindah** ke port berikutnya (3000 → 3001 → … → 3009) dan mencetak URL finalnya di log `[WEB]` — pakai URL yang tercetak itu. Cara membersihkan port 3000 secara manual:
  - Windows: `run.bat` menawarkannya otomatis saat start; atau manual: `taskkill /PID <PID> /F` (PID dari `netstat -ano | findstr :3000`).
  - Linux: `fuser -k 3000/tcp`
  - macOS: `lsof -ti:3000 | xargs kill`
  
  Di terminal interaktif, prompt port di awal program juga menampilkan status port (tersedia/sibuk) dan meminta konfirmasi sebelum server dibangun — pilih port lain di situ kalau tabrakan, atau pilih opsi **PAKSA** kalau memang mau memakai port itu juga (proses pemilik port ditampilkan PID + nama prosesnya dan hanya dihentikan setelah konfirmasi kedua; khusus mode interaktif — mode background tidak pernah menghentikan proses apa pun). Tutup juga instance lamanya dengan benar (menu `00` atau `Ctrl+C`) supaya tidak ada dua koneksi WhatsApp.
- **Rate limit sinkron grup (`rate-overlimit`)**: tunggu beberapa menit lalu ulangi sinkronisasi; cache grup lama tetap bisa dipakai.
- **Permission script**: `chmod +x *.sh` (Linux/macOS).
- **Windows — pilih file & export**: semua lewat browser (`run.bat` → http://localhost:3000), tidak ada dialog file di terminal. Path dengan spasi hanya relevan untuk CLI lama `upload.js`/`upload-kg.js`: `"C:\path\file name.mp4"`.
- **Menu CLI tertimpa teks saat program jalan**: sinkronisasi grup otomatis sekarang berjalan **diam di background** (tidak mencetak ke terminal, hanya ke Panel Log Web UI) dan hanya sekali per proses, jadi prompt menu tidak lagi tertimpa judul/hasil sinkronisasi. Sinkronisasi manual tetap bisa lewat menu `13`/`16` atau tombol web.
- **Koneksi WA putus-menyambung berulang (connect/reconnect loop)**: penyebab tersering adalah **dua instance jalan bareng** memakai `auth_info/` yang sama — keduanya saling menendang sesi. Program sekarang punya kunci satu-instance (`.wa-instance.lock`): instance kedua ditolak dengan pesan PID + port pemiliknya. Tutup instance lama dulu (menu `00`/`Ctrl+C`), jangan dobel-klik `run.bat`, dan jangan jalankan `index.mjs` + `web.mjs` bersamaan. Di luar itu, program menutup soket lama sebelum membuat yang baru dan mengabaikan event soket basi, jadi reconnect tidak menumpuk soket; kalau sesekali terputus lalu tersambung lagi ±5 detik itu jalur normal reconnect (badge status Web UI akan menunjukkan "menyambung ulang" — sesi tersimpan, tidak perlu scan QR kecuali sudah logout).

## Catatan Keamanan
- Jangan pernah membagikan folder `auth_info/` — sesi itu setara akses penuh ke akun WhatsApp kamu.
- Data kontak/grup bersifat pribadi; jangan commit.
- Web UI hanya bind ke `127.0.0.1` (localhost), tidak terbuka ke jaringan luar.
- Opsi **PAKSA** di prompt port hanya ada di terminal interaktif dan butuh dua kali konfirmasi dengan PID + nama proses pemilik port ditampilkan — program tidak pernah menghentikan proses apa pun di mode background/non-interaktif.
- File `.csv` hasil export berisi nomor & nama kontak/grup (data pribadi) — perlakukan sama seperti `*.json` di atas: jangan commit (sudah masuk `.gitignore`), jangan dibagikan sembarangan.

## Riwayat Versi
- **v1.0** — CLI interaktif (`index.mjs`), upload HD via FFmpeg + Baileys, manajemen kontak/grup, export CSV, riwayat & hapus story, script shell, dan uploader langsung `upload.js`/`upload-kg.js`.
- **v2.0** — Web Dashboard brutalism biru ter-bind ke `index.mjs` (satu koneksi WA untuk CLI + browser): upload drag-&-drop tanpa dialog file sistem (terutama untuk Windows), QR di browser, Group Explorer, Database Kontak & Penerima Story di browser, Export Center semua CSV, Refresh Database, log live, `run.bat` untuk Windows, dan `web-server.mjs` sebagai layer HTTP bersama.
- **v2.1** — Penyempurnaan operasional: dialog file sistem (zenity) dihapus total — pilih file & export semua lewat browser (menu CLI `01`/`02` membuka Panel 01, export browser masuk folder Downloads); pemilih port interaktif di CLI dengan cek sibuk + konfirmasi yakin + opsi **PAKSA** menghentikan pemilik port (Windows/Linux/macOS, hanya mode interaktif); kunci satu-instance `.wa-instance.lock` mencegah dua proses berebut `auth_info/` (penyebab loop connect/reconnect); siklus soket WA dibersihkan (soket lama di-`end()` sebelum yang baru, event soket basi diabaikan, shutdown SIGINT/SIGTERM bersih); sinkronisasi grup background dibuat diam (tidak menimpa menu CLI, sekali per proses, log hanya di Panel Log web); `run.bat` membersihkan port 3000 yang ditempati proses lama; `.gitignore` merapikan perlindungan file sesi, data pribadi, hasil export `*.csv`, dan lock file.
- **v2.2** — Perombakan tampilan Web UI jadi brutalist sederhana (krem/hitam/kuning): Upload Story jadi area terbesar di tengah, Tag Grup pindah ke kolom di samping upload dengan tinggi daftar dibatasi (300px, bisa di-scroll), dan panel lain (status/QR, grup, log, riwayat, kontak, penerima, export) dipindah ke panel dashboard geser yang bisa dibuka/ditutup. Screenshot UI ditampilkan di README, dan `.gitignore` kini juga mengabaikan `*.csv` hasil export.
