#!/bin/bash
BASE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
set -e

INPUT="$1"
CAPTION="$2"
OUTPUT="${INPUT%.*}_WA_HD.mp4"

if [ -z "$INPUT" ]; then
    echo "Cara pakai: ./wa-hd.sh <video.mp4> \"Caption opsional\""
    exit 1
fi

echo "1/2 Mengoptimasi video menjadi profil HD WhatsApp..."

# Pilih stream audio yang bisa didecode (stream terakhir jika ada 2, sering stream pertama rusak/SL+SR)
AUDIO_COUNT=$(ffprobe -v error -select_streams a -show_entries stream=index -of csv=p=0 "$INPUT" 2>/dev/null | wc -l)
if [ "$AUDIO_COUNT" -gt 1 ]; then
    AUDIO_MAP="0:a:1"
elif [ "$AUDIO_COUNT" -eq 1 ]; then
    AUDIO_MAP="0:a:0"
else
    AUDIO_MAP=""
fi

COMMON_VIDEO=(
  -vf "scale='min(1080,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease,pad=ceil(iw/2)*2:ceil(ih/2)*2"
  -c:v libx264 -profile:v high -level 4.1 -pix_fmt yuv420p
  -r 30 -b:v 3500k -maxrate 4000k -bufsize 7000k -preset slow
  -movflags +faststart
)

if [ -n "$AUDIO_MAP" ]; then
    if ! ffmpeg -y -v error -stats -i "$INPUT" \
        -map 0:v:0 -map "$AUDIO_MAP" \
        "${COMMON_VIDEO[@]}" \
        -c:a aac -b:a 128k -ar 44100 \
        "$OUTPUT"; then
        echo "Re-encode audio gagal, mencoba copy audio asli..."
        if ! ffmpeg -y -v error -stats -i "$INPUT" \
            -map 0:v:0 -map "$AUDIO_MAP" \
            "${COMMON_VIDEO[@]}" \
            -c:a copy \
            "$OUTPUT"; then
            echo "Copy audio gagal, melanjutkan tanpa audio..."
            ffmpeg -y -v error -stats -i "$INPUT" \
                -map 0:v:0 \
                "${COMMON_VIDEO[@]}" \
                -an \
                "$OUTPUT"
        fi
    fi
else
    ffmpeg -y -v error -stats -i "$INPUT" \
        -map 0:v:0 \
        "${COMMON_VIDEO[@]}" \
        -an \
        "$OUTPUT"
fi

echo "2/2 Mengirim ke WhatsApp Story..."
node "$BASE_DIR/upload.js" "$OUTPUT" "$CAPTION"
