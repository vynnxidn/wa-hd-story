const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');
const pino = require('pino');
const fs = require('fs');
const path = require('path');

const videoPath = process.argv[2];
const captionText = process.argv[3] || '';

// Pakai __dirname agar sesi & kontak tetap terbaca meski dipanggil dari folder lain
const AUTH_DIR = path.join(__dirname, 'auth_info');
const CONTACTS_FILE = path.join(__dirname, 'contacts.json');
const HISTORY_FILE = path.join(__dirname, 'history.json');

if (!videoPath || !fs.existsSync(videoPath)) {
    console.error('Cara pakai: node upload.js <path_video_hd.mp4> "Caption opsional"');
    process.exit(1);
}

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

async function uploadToStory() {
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
        const total = saveContacts(jids).length;
        console.log(`Sinkronisasi kontak: ${total} nomor tersimpan.`);
    });

    sock.ev.on('messaging-history.set', ({ contacts }) => {
        if (contacts && contacts.length > 0) {
            const jids = contacts.map(c => c.id);
            const total = saveContacts(jids).length;
            console.log(`Riwayat kontak dimuat: ${total} nomor tersimpan.`);
        }
    });

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
            console.log('\nScan QR Code ini lewat WhatsApp HP (Setelan > Perangkat Tertaut):');
            qrcode.generate(qr, { small: true });
        }

        if (connection === 'open') {
            console.log('Terhubung ke WhatsApp! Menunggu sinkronisasi kontak 5 detik...');
            
            setTimeout(async () => {
                let statusList = loadContacts();
                
                if (sock.user && sock.user.id) {
                    const myJid = sock.user.id.split(':')[0] + '@s.whatsapp.net';
                    statusList = saveContacts([myJid]);
                }

                console.log(`Mengunggah Video Story ke ${statusList.length} kontak...`);
                try {
                    const sentMsg = await sock.sendMessage(
                        'status@broadcast',
                        {
                            video: fs.readFileSync(videoPath),
                            caption: captionText,
                            mimetype: 'video/mp4'
                        },
                        {
                            statusJidList: statusList
                        }
                    );

                    // Simpan ke riwayat agar bisa dihapus lewat menu 03
                    saveHistory('VIDEO', videoPath, captionText, sentMsg.key);

                    console.log('SUKSES! Story HD berhasil diunggah & dicatat ke riwayat.');
                    setTimeout(() => process.exit(0), 3000);
                } catch (err) {
                    console.error('Gagal mengunggah:', err);
                    process.exit(1);
                }
            }, 5000);
        }

        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            if (statusCode !== DisconnectReason.loggedOut) {
                console.log('Koneksi terputus, menyambung ulang...');
                uploadToStory();
            } else {
                console.log('Sesi keluar (Logged Out). Hapus folder auth_info dan scan ulang.');
                process.exit(1);
            }
        }
    });
}

uploadToStory();
