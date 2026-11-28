# WA Story HD Uploader

CLI tools untuk optimasi media (FFmpeg) lalu upload ke WhatsApp Story via Baileys (multi-device), plus manajemen kontak/grup dan riwayat Story.

## Fitur
- Upload Story gambar/video HD (optimasi FFmpeg)
- Manajemen kontak & grup (sinkronisasi, export CSV)
- Riwayat Story & hapus Story
- Tag grup pada Story
- Menu interaktif (`index.mjs`) dan menu shell (`story.sh`)

## Dependensi
- Node.js >= 18
- npm
- FFmpeg (termasuk ffprobe)
- Git (untuk clone)
- zenity (opsional, dialog pilih file GUI)
- mediainfo (opsional)

## Instalasi per OS

### Arch Linux
```bash
sudo pacman -S --needed ffmpeg nodejs npm git mediainfo zenity
```

### Debian / Kali / Ubuntu
```bash
sudo apt update
sudo apt install -y ffmpeg nodejs npm git mediainfo zenity
# Jika node versi lama:
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
```

### Fedora
```bash
sudo dnf install -y ffmpeg nodejs npm git mediainfo zenity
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
3. Install Git:
```powershell
winget install Git.Git
```
4. (Opsional) zenity tidak native di Windows; tools fallback ke input manual path.

## Setup Project
```bash
git https://github.com/vynnxidn/wa-hd-story.git
cd wa-hd-story
npm install
```

## Menjalankan

### Menu interaktif (semua fitur)
```bash
node index.mjs
```
Saat pertama kali, scan QR yang muncul di terminal: WhatsApp > Perangkat Tertaut.

### Menu shell (upload cepat) — Linux/macOS/Git Bash
```bash
chmod +x story.sh wa-hd.sh wa-kg.sh
./story.sh
```
Pilih:
- 01 Upload Gambar HD
- 02 Upload Video HD
- 03 Hapus Story Aktif

### Upload langsung
```bash
# Video
./wa-hd.sh /path/video.mp4 "Caption opsional"
# Gambar
./wa-kg.sh /path/gambar.jpg "Caption opsional"
```

###  untuk pengguna Windows (PowerShell/CMD) di saranakan 
```powershell
node index.mjs #kemungkinan akan ada bug kecil 
node upload.js C:\path\video.mp4 "Caption"  # masih bisa 
node upload-kg.js C:\path\gambar.jpg "Caption" # masih bisa
```
Disarankan untuk menjalankan node index.mjs terlebih dahulu guna menautkan akun WhatsApp Anda. Setelah terhubung, Anda dapat mengunggah media menggunakan perintah berikut:
• Upload Video:
node upload.js "C:\path\video.mp4" "Caption"
• Upload Gambar:
node upload-kg.js "C:\path\gambar.jpg" "Caption"
Catatan Penting:
Jika Anda memaksakan mengunggah file langsung melalui metode node index.mjs, kemungkinan akan terjadi bug kecil. Hal ini disebabkan oleh paket Zenity yang umumnya tidak terpasang secara bawaan di Windows, sehingga jendela pemilih folder/file (file picker) untuk memilih gambar atau video tidak akan muncul.
Sebagai solusinya, proses unggah tetap dapat berjalan normal menggunakan perintah upload.js dan upload-kg.js di atas.




Shell script `.sh` bisa dijalankan via Git Bash/WSL.

### Hapus Story via riwayat
```bash
node delete-story.js list
node delete-story.js delete <index>
```

## Penyimpanan Data (otomatis)
Semua data disimpan di folder project (`wahd-fullfitur`):
- `auth_info/` — sesi WhatsApp (dibuat saat login pertama)
- `contacts.json`, `contacts_cache.json` — kontak
- `groups_cache.json` — grup
- `history.json` — riwayat Story
- `temp_media/` — media sementara

Jangan commit atau ingin repost ke github folder `auth_info/` dan data `*.json`; hapus sebelum push 

## Troubleshooting
- `FFmpeg tidak tersedia`: pastikan `ffmpeg`/`ffprobe` ada di PATH (`ffmpeg -version`).
- QR tidak muncul / koneksi gagal: cek internet, coba ulang; hapus `auth_info/` lalu login ulang.
- Permission script: `chmod +x *.sh`.
- Windows path dengan spasi: gunakan tanda kutip `"C:\path\file name.mp4"`.

## Catatan Keamanan
- Jangan pernah membagikan folder `auth_info/`.
- Data kontak bersifat pribadi; jangan commit.
