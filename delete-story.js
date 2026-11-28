const { default: makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');
const path = require('path');

const AUTH_DIR = path.join(__dirname, 'auth_info');
const CONTACTS_FILE = path.join(__dirname, 'contacts.json');
const HISTORY_FILE = path.join(__dirname, 'history.json');

const mode = process.argv[2]; // 'list' atau 'delete'
const targetIndex = parseInt(process.argv[3], 10);

function loadHistory() {
    if (!fs.existsSync(HISTORY_FILE)) return [];
    const data = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf-8'));
    // Filter hanya yang belum lewat 24 jam (86400000 ms)
    const now = Date.now();
    const valid = data.filter(item => (now - item.timestamp) < 86400000);
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(valid, null, 2));
    return valid;
}

if (mode === 'list') {
    const history = loadHistory();
    if (history.length === 0) {
        console.log('EMPTY');
        process.exit(0);
    }
    history.forEach((item, idx) => {
        console.log(`${idx}|${item.time}|${item.type}|${item.file}|${item.caption || '-'}`);
    });
    process.exit(0);
}

if (mode === 'delete') {
    const history = loadHistory();
    if (isNaN(targetIndex) || !history[targetIndex]) {
        console.error('Nomor pilihan tidak valid.');
        process.exit(1);
    }

    const target = history[targetIndex];
    const statusList = fs.existsSync(CONTACTS_FILE) ? JSON.parse(fs.readFileSync(CONTACTS_FILE, 'utf-8')) : [];

    async function revokeStory() {
        const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
        const { version } = await fetchLatestBaileysVersion();

        const sock = makeWASocket({
            version,
            auth: state,
            logger: pino({ level: 'silent' }),
            browser: ['ArchLinux', 'Chrome', '120.0.0']
        });

        sock.ev.on('creds.update', saveCreds);

        sock.ev.on('connection.update', async (update) => {
            if (update.connection === 'open') {
                console.log(`Menghapus Story: [${target.time}] ${target.file}...`);
                try {
                    // Mengirim sinyal hapus untuk semua kontak (Delete for Everyone di Status)
                    await sock.sendMessage(
                        'status@broadcast',
                        { delete: target.key },
                        { statusJidList: statusList }
                    );

                    // Hapus dari history.json lokal
                    history.splice(targetIndex, 1);
                    fs.writeFileSync(HISTORY_FILE, JSON.stringify(history, null, 2));

                    console.log('SUKSES! Story berhasil ditarik/dihapus dari WhatsApp.');
                    setTimeout(() => process.exit(0), 2500);
                } catch (err) {
                    console.error('Gagal menghapus Story:', err);
                    process.exit(1);
                }
            }
        });
    }

    revokeStory();
}
