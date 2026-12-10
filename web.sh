#!/usr/bin/env bash
# Jalankan Web UI WA HD Story -> http://localhost:3000
cd "$(dirname "$0")" || exit 1
[ -d node_modules ] || npm install
# Peringatan port sibuk: proses lama yang belum mati bikin port nabrak.
# Server akan otomatis pindah ke 3001..3009, atau bersihkan manual:
#   Linux : fuser -k 3000/tcp
#   macOS : lsof -ti:3000 | xargs kill
if command -v ss >/dev/null 2>&1 && ss -ltn 2>/dev/null | grep -q ":3000 "; then
  echo "[!] Port 3000 sedang dipakai proses lain (instance lama belum mati?)."
  echo "    Server akan coba port berikutnya otomatis; URL finalnya tercetak di log [WEB]."
fi
exec node web.mjs
