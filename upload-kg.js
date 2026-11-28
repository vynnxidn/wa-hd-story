const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');
const pino = require('pino');
const fs = require('fs');
const path = require('path');

const imagePath = process.argv[2];
const captionText = process.argv[3] || '';

const AUTH_DIR = path.join(__dirname, 'auth_info');
const CONTACTS_FILE = path.join(__dirname, 'contacts.json');
const HISTORY_FILE = path.join(__dirname, 'history.json');

if (!imagePath || !fs.existsSync(imagePath)) {
    console.error('Cara pakai: node upload-kg.js <path_gambar.jpg/png> "Caption opsional"');
    process.exit(1);
}

const ext = path.extname(imagePath).toLowerCase();
const mimeMap = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp'
};
const mimeType = mimeMap[ext] || 'image/jpeg';

function loadContacts() {
    if (fs.existsSync(CONTACTS_FILE)) {
        return JSON.parse(fs.readFileSync(CONTACTS_FILE, 'utf-8'));
    }
    return [];
}

function saveContacts(newJids) {
    const existing = new Set(loadContacts());
    newJids.forEach(jid => {
        if (jid && jid.endsWith('@s.whatsapp.net')) {
            existing.add(jid);
        }
    });
    const list = Array.from(existing);
    fs.writeFileSync(CONTACTS_FILE, JSON.stringify(list, null, 2));
    return list;
}

function saveHistory(type, filePath, caption, msgKey) {
    const history = fs.existsSync(HISTORY_FILE) ? JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf-8')) : [];
    history.push({
        timestamp: Date.now(),
        time: new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        type: type,
        file: path.basename(filePath),
        caption: caption,
        key: msgKey
    });
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(history, null, 2));
}

async function uploadImageToStory() {
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: ['ArchLinux', 'Chrome', '120.0.0']
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('contacts.upsert', (contacts) => {
        const jids = contacts.map(c => c.id);
        saveContacts(jids);
    });

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
            console.log('\nScan QR Code ini lewat WhatsApp HP (Setelan > Perangkat Tertaut):');
            qrcode.generate(qr, { small: true });
        }

        if (connection === 'open') {
            console.log('Terhubung! Menyiapkan unggahan gambar HD...');
            
            setTimeout(async () => {
                let statusList = loadContacts();
                
                if (sock.user && sock.user.id) {
                    const myJid = sock.user.id.split(':')[0] + '@s.whatsapp.net';
                    statusList = saveContacts([myJid]);
                }

                console.log(`Mengunggah Gambar Story ke ${statusList.length} kontak...`);
                try {
                    const sentMsg = await sock.sendMessage(
                        'status@broadcast',
                        {
                            image: fs.readFileSync(imagePath),
                            caption: captionText,
                            mimetype: mimeType
                        },
                        {
                            statusJidList: statusList
                        }
                    );

                    // Simpan ke riwayat agar bisa dihapus lewat menu 03
                    saveHistory('GAMBAR', imagePath, captionText, sentMsg.key);

                    console.log('SUKSES! Gambar Story HD berhasil diunggah & dicatat ke riwayat.');
                    setTimeout(() => process.exit(0), 3000);
                } catch (err) {
                    console.error('Gagal mengunggah gambar:', err);
                    process.exit(1);
                }
            }, 3000);
        }

        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            if (statusCode !== DisconnectReason.loggedOut) {
                console.log('Koneksi terputus, menyambung ulang...');
                uploadImageToStory();
            } else {
                console.log('Sesi keluar (Logged Out). Hapus folder auth_info dan scan ulang.');
                process.exit(1);
            }
        }
    });
}

uploadImageToStory();
