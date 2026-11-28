#!/bin/bash
BASE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
set -e

INPUT="$1"
CAPTION="$2"
OUTPUT="${INPUT%.*}_WA_HD.jpg"

if [ -z "$INPUT" ]; then
    echo "Cara pakai: ./wa-kg.sh <gambar.jpg/png> \"Caption opsional\""
    exit 1
fi

echo "1/2 Mengoptimasi resolusi gambar agar tidak pecah di WA..."
ffmpeg -y -v error -i "$INPUT" \
  -vf "scale='if(gt(iw,ih),min(1600,iw),-2)':'if(gt(iw,ih),-2,min(1600,ih))'" \
  -q:v 2 \
  "$OUTPUT"

echo "2/2 Mengirim gambar ke WhatsApp Story..."
node "$BASE_DIR/upload-kg.js" "$OUTPUT" "$CAPTION"
