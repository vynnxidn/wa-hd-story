#!/bin/bash

BASE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

CYAN='\033[0;36m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

clear
echo -e "${CYAN}=========================================================="
echo "          WA STORY HD UPLOADER (ARCH LINUX LOCAL)         "
echo "=========================================================="
echo -e "${NC}Fungsi : Optimasi resolusi/bitrate media via FFmpeg agar"
echo "         tidak pecah/buram, lalu upload & kelola langsung"
echo "         WhatsApp Story via sesi lokal (Baileys)."
echo -e "${CYAN}==========================================================${NC}"
echo ""
echo "Silahkan pilih menu:"
echo -e "  ${GREEN}${NC} 01 >> Upload Gambar HD  (via Browser)"
echo -e "  ${GREEN}${NC} 02 >> Upload Video HD   (via Browser)"
echo -e "  ${YELLOW}${NC} 03 >> Hapus Story Aktif (List & Tarik dari WA)"
echo -e "  ${RED}${NC} 00 >>Keluar"
echo ""
read -p "Masukkan pilihan [01/02/03/00]: " PILIHAN

# Pemilihan file sekarang lewat browser (Web UI), tidak ada dialog file.
buka_browser() {
    echo -e "\n${YELLOW}[*] Buka Web UI di browser: http://localhost:3000${NC}"
    echo -e "    Jalankan dulu: ${CYAN}node index.mjs${NC} (atau ./web.sh) di terminal lain bila server belum jalan."
    echo -e "    Di Panel 01 Upload Story: pilih file, isi caption, centang grup, klik Upload Story HD."
    if command -v xdg-open &> /dev/null; then
        xdg-open "http://localhost:3000" >/dev/null 2>&1 &
    fi
}

case "$PILIHAN" in
    1|01)
        echo -e "\n${YELLOW}[*] Upload gambar lewat browser...${NC}"
        buka_browser
        ;;
        
    2|02)
        echo -e "\n${YELLOW}[*] Upload video lewat browser...${NC}"
        buka_browser
        ;;

    3|03)
        echo -e "\n${CYAN}=== DAFTAR STORY AKTIF (< 24 JAM) ===${NC}"
        LIST_OUTPUT=$(node "$BASE_DIR/delete-story.js" list)
        
        if [ "$LIST_OUTPUT" == "EMPTY" ] || [ -z "$LIST_OUTPUT" ]; then
            echo -e "${YELLOW}[!] Belum ada riwayat Story aktif yang tercatat.${NC}"
            exit 0
        fi

        echo "$LIST_OUTPUT" | while IFS='|' read -r IDX JAM TIPE NAMA CAP; do
            NUM=$((IDX + 1))
            printf "  ${GREEN}[%02d]${NC} Jam: ${YELLOW}%s${NC} | %-6s | %s (Cap: %s)\n" "$NUM" "$JAM" "$TIPE" "$NAMA" "$CAP"
        done

        echo -e "  ${RED}${NC} Batal"
        echo ""
        read -p "Pilih nomor Story yang ingin dihapus: " HAPUS_PILIH

        if [ "$HAPUS_PILIH" == "0" ] || [ "$HAPUS_PILIH" == "00" ] || [ -z "$HAPUS_PILIH" ]; then
            echo "Dibatalkan."
            exit 0
        fi

        REAL_IDX=$((10#$HAPUS_PILIH - 1))
        node "$BASE_DIR/delete-story.js" delete "$REAL_IDX"
        ;;
        
    0|00)
        echo "Keluar."
        exit 0
        ;;
        
    *)
        echo -e "${RED}[!] Pilihan tidak valid.${NC}"
        exit 1
        ;;
esac
