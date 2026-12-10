@echo off
REM =====================================================
REM  WA HD Story - Windows launcher (semua lewat browser)
REM  Double-click file ini, lalu buka http://localhost:3000
REM  Web UI ter-bind ke index.mjs (satu koneksi WhatsApp).
REM =====================================================
cd /d "%~dp0"
title WA HD Story

where node >nul 2>nul
if errorlevel 1 (
  echo [!] Node.js belum terinstall atau belum masuk PATH.
  echo     Download Node.js LTS di https://nodejs.org lalu jalankan file ini lagi.
  pause
  exit /b 1
)

where ffmpeg >nul 2>nul
if errorlevel 1 (
  echo [!] PERINGATAN: FFmpeg belum terinstall / belum masuk PATH.
  echo     Video tidak bisa dikonversi HD. Install via: winget install Gyan.FFmpeg
  echo.
)

if not exist node_modules (
  echo [*] Install dependensi dulu ^(npm install^)...
  call npm install
  if errorlevel 1 (
    echo [!] npm install gagal. Pastikan Node.js LTS terinstall: https://nodejs.org
    pause
    exit /b 1
  )
)

REM --- Cek port 3000: kalau masih dipakai proses lama, tawarkan ditutup ---
set PORT_PID=
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "(Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess"`) do set PORT_PID=%%P
if not defined PORT_PID goto after_port_check
echo [!] Port 3000 sedang dipakai proses dengan PID %PORT_PID%.
echo     Biasanya itu WA HD Story lama yang jendela hitamnya belum ditutup.
set /p PILIH_PORT=Tutup proses lama itu dan lanjutkan? [Y/N] 
if /I "%PILIH_PORT%"=="Y" (
  taskkill /PID %PORT_PID% /F >nul 2>nul
  echo [*] Proses lama ditutup, port 3000 dibersihkan.
  timeout /t 2 /nobreak >nul
) else (
  echo [*] Oke, server akan otomatis pindah ke port berikutnya kalau 3000 tetap sibuk.
)
:after_port_check

echo [*] Menjalankan index.mjs + Web UI...
echo [*] Nanti kamu akan ditanya pilihan port di CLI ^(default 3000^) - pilih 1 lalu ketik y kalau yakin.
echo [*] Setelah WA terhubung, buka: http://localhost:3000
echo [*] Di menu terminal pilih 17 buat buka browser otomatis.
echo.
node index.mjs

echo.
echo Program selesai / ditutup. Tekan tombol apa saja untuk keluar.
pause >nul
