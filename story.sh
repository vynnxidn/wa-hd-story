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
echo -e "  ${GREEN}${NC} 01 >> Upload Gambar HD  (Optimasi -> upload-kg.js)"
echo -e "  ${GREEN}${NC} 02 >> Upload Video HD   (Optimasi -> upload.js)"
echo -e "  ${YELLOW}${NC} 03 >> Hapus Story Aktif (List & Tarik dari WA)"
echo -e "  ${RED}${NC} 00 >>Keluar"
echo ""
read -p "Masukkan pilihan [01/02/03/00]: " PILIHAN

pilih_file_gui() {
    local TIPE="$1"
    if command -v zenity &> /dev/null; then
        if [ "$TIPE" == "gambar" ]; then
            zenity --file-selection --title="Pilih Gambar untuk WA Story HD" \
                   --file-filter="File Gambar (jpg, png, webp) | *.jpg *.jpeg *.png *.webp *.JPG *.JPEG *.PNG" 2>/dev/null
        else
            zenity --file-selection --title="Pilih Video untuk WA Story HD" \
                   --file-filter="File Video (mp4, mkv, mov) | *.mp4 *.mkv *.mov *.webm *.MP4 *.MKV *.MOV" 2>/dev/null
        fi
    else
        read -e -p "Masukkan path file $TIPE: " MANUAL_PATH
        echo "$MANUAL_PATH"
    fi
}

case "$PILIHAN" in
    1|01)
        echo -e "\n${YELLOW}[*] Membuka jendela pemilih gambar...${NC}"
        FILE_PATH=$(pilih_file_gui "gambar")
        if [ -z "$FILE_PATH" ] || [ ! -f "$FILE_PATH" ]; then
            echo -e "${RED}[!] Batal atau file tidak ditemukan.${NC}"
            exit 1
        fi
        echo -e "${GREEN}[+] File terpilih:${NC} $FILE_PATH"
        read -p "Apakah ingin kasih caption? (Kosongkan lalu Enter jika tidak): " CAPTION
        echo -e "\n${CYAN}[*] Memulai proses optimasi & upload Gambar HD...${NC}"
        bash "$BASE_DIR/wa-kg.sh" "$FILE_PATH" "$CAPTION"
        ;;
        
    2|02)
        echo -e "\n${YELLOW}[*] Membuka jendela pemilih video...${NC}"
        FILE_PATH=$(pilih_file_gui "video")
        if [ -z "$FILE_PATH" ] || [ ! -f "$FILE_PATH" ]; then
            echo -e "${RED}[!] Batal atau file tidak ditemukan.${NC}"
            exit 1
        fi
        echo -e "${GREEN}[+] File terpilih:${NC} $FILE_PATH"
        read -p "Apakah ingin kasih caption? (Kosongkan lalu Enter jika tidak): " CAPTION
        echo -e "\n${CYAN}[*] Memulai proses optimasi & upload Video HD...${NC}"
        bash "$BASE_DIR/wa-hd.sh" "$FILE_PATH" "$CAPTION"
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
