
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  generateWAMessage,
  generateWAMessageFromContent,
  generateMessageIDV2,
  makeCacheableSignalKeyStore
} from '@whiskeysockets/baileys';

import pino from 'pino';
import NodeCache from 'node-cache';
import qrcode from 'qrcode-terminal';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { spawn } from 'node:child_process';

// ======================================================
// CONFIGURATION
// ======================================================

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const AUTH_DIR = path.join(ROOT, 'auth_info');

const CONTACTS_FILE = path.join(ROOT, 'contacts.json');
const CONTACT_CACHE_FILE = path.join(ROOT, 'contacts_cache.json');
const GROUP_CACHE_FILE = path.join(ROOT, 'groups_cache.json');
const HISTORY_FILE = path.join(ROOT, 'history.json');
const TEMP_DIR = path.join(ROOT, 'temp_media');

fs.mkdirSync(TEMP_DIR, { recursive: true });

const rl = readline.createInterface({ input, output });

let sock = null;
let connected = false;
let reconnecting = false;
let menuStarted = false;

const contacts = new Map();
const groups = new Map();
const msgCache = new Map();
const msgRetryCounterCache = new NodeCache();
const messageSenders = new Set();

let reconnectTimer = null;

// ======================================================
// UTILITIES
// ======================================================

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function line() {
  console.log('--------------------------------------------------');
}

function title(text) {
  console.log('\n');
  line();
  console.log(`  ${text}`);
  line();
}

function ask(text) {
  return rl.question(`\n${text}: `);
}

function readJSON(file, fallback = []) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    console.error(`Gagal membaca ${path.basename(file)}:`, error.message);
    return fallback;
  }
}

function writeJSON(file, data) {
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2));
  fs.renameSync(temp, file);
}

function normalizeJid(value) {
  if (!value || typeof value !== 'string') return null;

  try {
    const jid = jidNormalizedUser(value.trim());

    if (!jid) return null;

    if (!jid.endsWith('@s.whatsapp.net')) return null;

    const number = jid.split('@')[0];

    if (!/^\d{7,16}$/.test(number)) return null;
    if (/^0+$/.test(number)) return null;

    return jid;
  } catch {
    return null;
  }
}

function getNumber(jid) {
  return jid?.split('@')[0] || '';
}

function getDisplayName(contact) {
  return (
    contact?.name ||
    contact?.notify ||
    contact?.verifiedName ||
    contact?.pushName ||
    getNumber(contact?.jid) ||
    'Tanpa nama'
  );
}

function safeFilename(name) {
  return String(name || 'file')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .slice(0, 100);
}

function csvEscape(value) {
  const text = String(value ?? '');
  return `"${text.replace(/"/g, '""')}"`;
}

function writeCSV(filename, headers, rows) {
  const content = [
    headers.map(csvEscape).join(','),
    ...rows.map(row => row.map(csvEscape).join(','))
  ].join('\r\n');

  // BOM agar karakter UTF-8 terbaca baik di Excel.
  fs.writeFileSync(filename, '\uFEFF' + content, 'utf8');

  console.log(`\nCSV berhasil disimpan: ${filename}`);
  console.log(`Total baris: ${rows.length}`);
}

async function chooseExportPath(defaultName) {
  const name = safeFilename(defaultName);
  const fallback = path.join(ROOT, name);

  try {
    const zenity = spawn('zenity', [
      '--file-selection',
      '--save',
      '--confirm-overwrite',
      `--filename=${fallback}`,
      '--file-filter=CSV | *.csv'
    ], { stdio: ['ignore', 'pipe', 'ignore'] });

    let result = '';

    for await (const chunk of zenity.stdout) {
      result += chunk.toString();
    }

    const code = await new Promise(resolve => {
      zenity.on('close', resolve);
      zenity.on('error', () => resolve(1));
    });

    if (code === 0 && result.trim()) {
      return result.trim();
    }
  } catch {}

  const answer = await ask(`Lokasi file CSV (Enter = ${fallback})`);
  return answer.trim() || fallback;
}

// ======================================================
// CONTACT DATABASE
// ======================================================

function loadContactDatabase() {
  const oldContacts = readJSON(CONTACTS_FILE, []);
  const cache = readJSON(CONTACT_CACHE_FILE, []);

  // contacts.json dari uploader lama berupa array JID.
  if (Array.isArray(oldContacts)) {
    for (const item of oldContacts) {
      if (typeof item === 'string') {
        addContact(item, {}, 'contacts.json', false);
      } else if (item && typeof item === 'object') {
        addContact(item.id || item.jid, item, 'contacts.json', false);
      }
    }
  }

  // Cache baru berisi informasi nama, sumber, dan waktu.
  if (Array.isArray(cache)) {
    for (const item of cache) {
      if (item?.jid) {
        addContact(item.jid, item, item.source || 'cache', false);
      }
    }
  }

  console.log(`Database kontak dimuat: ${contacts.size}`);
}

function saveContactDatabase() {
  const list = [...contacts.values()];

  writeJSON(CONTACT_CACHE_FILE, list);

  // Tetap kompatibel dengan format contacts.json uploader lama.
  const jids = list
    .map(item => item.jid)
    .filter(Boolean);

  writeJSON(CONTACTS_FILE, [...new Set(jids)]);
}

function addContact(jidValue, data = {}, source = 'unknown', persist = true) {
  const jid = normalizeJid(jidValue);
  if (!jid) return false;

  const existing = contacts.get(jid) || {
    jid,
    name: '',
    notify: '',
    verifiedName: '',
    sources: [],
    firstSeen: new Date().toISOString()
  };

  const name =
    data.name ||
    data.notify ||
    data.verifiedName ||
    data.pushName ||
    '';

  if (name && name !== getNumber(jid)) {
    existing.name = name;
  }

  if (data.notify) existing.notify = data.notify;
  if (data.verifiedName) existing.verifiedName = data.verifiedName;
  if (data.pushName) existing.pushName = data.pushName;

  if (!existing.sources.includes(source)) {
    existing.sources.push(source);
  }

  existing.lastSeen = new Date().toISOString();

  contacts.set(jid, existing);

  if (persist) saveContactDatabase();

  return true;
}

function addContactsFromArray(list, source) {
  if (!Array.isArray(list)) return;

  let added = 0;

  for (const item of list) {
    if (typeof item === 'string') {
      if (addContact(item, {}, source, false)) added++;
    } else if (item && typeof item === 'object') {
      if (addContact(item.id || item.jid, item, source, false)) added++;
    }
  }

  if (added) {
    saveContactDatabase();
    console.log(`[CONTACT] ${source}: ${added} data diproses.`);
  }
}

function addMyAccount() {
  if (!sock?.user?.id) return;

  const myJid = normalizeJid(sock.user.id);

  if (myJid) {
    addContact(myJid, {
      name: sock.user.name || 'Akun sendiri'
    }, 'self');
  }
}

function getStatusRecipients() {
  return [...contacts.keys()]
    .map(normalizeJid)
    .filter(Boolean)
    .filter(jid => jid !== normalizeJid(sock?.user?.id));
}

// ======================================================
// GROUP DATABASE
// ======================================================

function saveGroupDatabase() {
  writeJSON(GROUP_CACHE_FILE, [...groups.values()]);
}

function addGroupParticipants(metadata) {
  if (!metadata?.id) return;

  const participants = metadata.participants || [];

  const memberList = [];

  for (const participant of participants) {
    const rawJid = typeof participant === 'string'
      ? participant
      : participant.id || participant.jid;

    if (!rawJid) continue;

    const jid = normalizeJid(rawJid);

    const role = participant?.admin || 'member';

    if (jid) {
      addContact(jid, {
        name: participant?.name ||
          participant?.notify ||
          participant?.pushName ||
          ''
      }, 'group-member', false);
    }

    const memberJid = jid || rawJid || '';

    memberList.push({
      jid: memberJid,
      number: getNumber(memberJid),
      name: getDisplayName({
        ...participant,
        jid: memberJid
      }) || participant?.name || participant?.notify || participant?.pushName || memberJid,
      role
    });
  }

  const group = {
    id: metadata.id,
    subject: metadata.subject || 'Tanpa nama',
    owner: metadata.owner || '',
    creation: metadata.creation || null,
    size: participants.length,
    desc: metadata.desc || '',
    participants: memberList,
    updatedAt: new Date().toISOString()
  };

  groups.set(metadata.id, group);

  saveContactDatabase();
  saveGroupDatabase();
}

async function fetchAllParticipatingWithRetry(attempts = 4) {
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await sock.groupFetchAllParticipating();
    } catch (error) {
      lastError = error;

      const message = String(error?.message || '').toLowerCase();

      if (!message.includes('rate-overlimit') && !message.includes('rate limit')) {
        throw error;
      }

      const delay = Math.min(30000, 2000 * attempt * attempt);

      console.log(`Rate limit terdeteksi. Menunggu ${Math.round(delay / 1000)} detik sebelum mencoba lagi (${attempt}/${attempts})...`);

      await sleep(delay);
    }
  }

  throw lastError;
}

async function refreshGroups() {
  if (!connected || !sock) {
    console.log('WhatsApp belum terhubung.');
    return;
  }

  title('SINKRONISASI GRUP');

  try {
    // groupFetchAllParticipating sudah mengembalikan metadata lengkap
    // (termasuk participants), jadi tidak perlu memanggil groupMetadata
    // per grup yang memicu rate-overlimit.
    const result = await fetchAllParticipatingWithRetry();
    const entries = Object.values(result || {});

    let totalMembers = 0;

    for (const group of entries) {
      // Beri jeda kecil agar pemrosesan lokal tidak membebani event loop.
      await sleep(50);
      addGroupParticipants(group);
      totalMembers += group.participants?.length || 0;
    }

    console.log(`Grup ditemukan: ${entries.length}`);
    console.log(`Anggota grup diproses: ${totalMembers}`);
    console.log(`Database kontak sekarang: ${contacts.size}`);
  } catch (error) {
    console.error('Gagal sinkronisasi grup:', error.message);

    if (String(error?.message || '').toLowerCase().includes('rate-overlimit')) {
      console.log('Tips: tunggu beberapa menit lalu ulangi sinkronisasi. Data grup cache lama tetap bisa dipakai.');
    }
  }
}

// ======================================================
// CONTACT EVENTS
// ======================================================

function registerEvents(socket) {
  socket.ev.on('creds.update', saveCreds);

  socket.ev.on('contacts.upsert', list => {
    addContactsFromArray(list, 'contacts-upsert');
  });

  socket.ev.on('contacts.update', list => {
    addContactsFromArray(list, 'contacts-update');
  });

  socket.ev.on('messaging-history.set', data => {
    if (data?.contacts) {
      addContactsFromArray(data.contacts, 'messaging-history');
    }

    if (data?.chats) {
      console.log(`[SYNC] ${data.chats.length} chat dimuat.`);
    }
  });

  socket.ev.on('messages.upsert', ({ messages }) => {
    for (const message of messages || []) {
      if (message.key?.id) {
        msgCache.set(message.key.id, message);
      }

      const remote = message.key?.remoteJid;
      const participant = message.key?.participant;

      if (remote?.endsWith('@s.whatsapp.net')) {
        addContact(remote, {
          pushName: message.pushName
        }, 'message', false);
      }

      if (participant?.endsWith('@s.whatsapp.net')) {
        addContact(participant, {
          pushName: message.pushName
        }, 'message-participant', false);
      }

      if (remote) messageSenders.add(remote);
    }

    saveContactDatabase();
  });

  socket.ev.on('groups.update', updates => {
    for (const update of updates || []) {
      if (update.id && groups.has(update.id)) {
        const old = groups.get(update.id);

        groups.set(update.id, {
          ...old,
          ...update,
          updatedAt: new Date().toISOString()
        });
      }
    }

    saveGroupDatabase();
  });

  socket.ev.on('group-participants.update', async update => {
    try {
      const metadata = await socket.groupMetadata(update.id);
      addGroupParticipants(metadata);

      console.log(
        `[GROUP] ${update.action}: ${update.participants?.length || 0} anggota`
      );
    } catch (error) {
      console.log('[GROUP] Gagal memperbarui anggota:', error.message);
    }
  });

  socket.ev.on('connection.update', update => {
    handleConnectionUpdate(update);
  });
}

// ======================================================
// CONNECTION
// ======================================================

let saveCreds = async () => {};

async function connectWhatsApp() {
  if (reconnecting) return;

  reconnecting = true;

  try {
    fs.mkdirSync(AUTH_DIR, { recursive: true });

    const auth = await useMultiFileAuthState(AUTH_DIR);
    saveCreds = auth.saveCreds;

    let version;

    try {
      const latest = await fetchLatestBaileysVersion();
      version = latest.version;
    } catch {
      console.log('[INFO] Menggunakan versi Baileys default.');
    }

    const logger = pino({ level: 'silent' });

    sock = makeWASocket({
      version,
      logger,
      browser: ['ArchLinux', 'Chrome', '120.0.0'],
      printQRInTerminal: false,
      syncFullHistory: false,
      markOnlineOnConnect: false,
      msgRetryCounterCache,
      auth: {
        creds: auth.state.creds,
        keys: makeCacheableSignalKeyStore(auth.state.keys, logger)
      },
      getMessage: async (key) => {
        const cached = msgCache.get(key.id);
        return cached ? cached.message : undefined;
      }
    });

    registerEvents(sock);

    reconnecting = false;
  } catch (error) {
    reconnecting = false;
    console.error('[CONNECTION ERROR]', error.message);

    reconnectTimer = setTimeout(connectWhatsApp, 5000);
  }
}

async function handleConnectionUpdate(update) {
  const { connection, lastDisconnect, qr } = update;

  if (qr) {
    console.log('\nSCAN QR WHATSAPP:');
    qrcode.generate(qr, { small: true });
  }

  if (connection === 'connecting') {
    console.log('[WA] Menghubungkan...');
  }

  if (connection === 'open') {
    connected = true;
    reconnecting = false;

    console.log('\n[WA] BERHASIL TERHUBUNG!');
    console.log(`Akun: ${sock.user?.id || '-'}`);

    addMyAccount();

    // Sinkronisasi grup dilakukan di background.
    refreshGroups().catch(console.error);

    if (!menuStarted) {
      menuStarted = true;
      mainMenu().catch(console.error);
    }
  }

  if (connection === 'close') {
    connected = false;

    const statusCode = lastDisconnect?.error?.output?.statusCode;

    if (statusCode === DisconnectReason.loggedOut) {
      console.log('\n[WA] Sesi logout. Perlu scan QR ulang.');
      console.log(`Folder autentikasi: ${AUTH_DIR}`);
      return;
    }

    console.log('\n[WA] Koneksi terputus. Reconnect dalam 5 detik...');

    clearTimeout(reconnectTimer);

    reconnectTimer = setTimeout(() => {
      connectWhatsApp();
    }, 5000);
  }
}

// ======================================================
// HISTORY
// ======================================================

function loadHistory() {
  const data = readJSON(HISTORY_FILE, []);
  return Array.isArray(data) ? data : [];
}

function saveHistory(type, filePath, caption, key) {
  const history = loadHistory();

  history.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: Date.now(),
    date: new Date().toISOString(),
    type,
    file: path.basename(filePath),
    caption,
    key
  });

  writeJSON(HISTORY_FILE, history);
}

function showHistory() {
  title('RIWAYAT STORY');

  const history = loadHistory();

  if (!history.length) {
    console.log('Belum ada riwayat.');
    return;
  }

  history.slice().reverse().forEach((item, index) => {
    console.log(
      `${index + 1}. [${item.type}] ${item.file} | ${item.date}`
    );

    console.log(`   Caption: ${item.caption || '-'}`);
  });

  console.log(`\nTotal: ${history.length}`);
}

async function deleteStory() {
  title('HAPUS STORY');

  const history = loadHistory();

  if (!history.length) {
    console.log('Riwayat kosong.');
    return;
  }

  history.forEach((item, index) => {
    console.log(
      `${index + 1}. [${item.type}] ${item.file} | ${item.date}`
    );
  });

  const choice = Number(await ask('Nomor Story yang ingin dicoba dihapus'));

  if (!Number.isInteger(choice) || choice < 1 || choice > history.length) {
    console.log('Pilihan tidak valid.');
    return;
  }

  const selected = history[choice - 1];

  if (!selected.key) {
    console.log('Data key Story tidak tersedia.');
    return;
  }

  const statusList = getStatusRecipients();

  try {
    await sock.sendMessage(
      'status@broadcast',
      { delete: selected.key },
      { statusJidList: statusList }
    );

    // Hapus dari history lokal seperti delete-story.js
    history.splice(choice - 1, 1);
    writeJSON(HISTORY_FILE, history);

    console.log('Permintaan penghapusan dikirim.');
    console.log('Catatan: dukungan penghapusan Story bergantung pada protokol.');
  } catch (error) {
    console.error('Penghapusan gagal:', error.message);
  }
}

// ======================================================
// MEDIA CONVERSION
// ======================================================

function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const processFF = spawn('ffmpeg', args, {
      stdio: ['ignore', 'ignore', 'pipe']
    });

    let stderr = '';

    processFF.stderr.on('data', data => {
      stderr += data.toString();
    });

    processFF.on('error', error => {
      reject(new Error(`FFmpeg tidak tersedia: ${error.message}`));
    });

    processFF.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(stderr.slice(-2500) || `FFmpeg exit ${code}`));
    });
  });
}

async function countAudioStreams(inputFile) {
  return new Promise(resolve => {
    const proc = spawn('ffprobe', [
      '-v', 'error',
      '-select_streams', 'a',
      '-show_entries', 'stream=index',
      '-of', 'csv=p=0',
      inputFile
    ], { stdio: ['ignore', 'pipe', 'ignore'] });

    let output = '';

    proc.stdout.on('data', data => {
      output += data.toString();
    });

    proc.on('error', () => resolve(0));
    proc.on('close', () => {
      resolve(output.trim().split(/\s+/).filter(Boolean).length);
    });
  });
}

async function convertVideo(inputFile) {
  const outputFile = path.join(
    TEMP_DIR,
    `story_${Date.now()}.mp4`
  );

  const commonVideo = [
    '-vf',
    'scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30',
    '-c:v', 'libx264',
    '-profile:v', 'main',
    '-level:v', '4.0',
    '-pix_fmt', 'yuv420p',
    '-tag:v', 'avc1',
    '-preset', 'medium',
    '-crf', '20',
    '-movflags', '+faststart',
    '-max_muxing_queue_size', '2048'
  ];

  const audioCount = await countAudioStreams(inputFile);
  const audioMap = audioCount > 1
    ? '0:a:1'
    : audioCount === 1
      ? '0:a:0'
      : null;

  const base = [
    '-y',
    '-i', inputFile,
    '-map', '0:v:0'
  ];

  if (audioMap) {
    // Coba re-encode audio AAC.
    try {
      await runFFmpeg([
        ...base,
        '-map', audioMap,
        '-sn', '-dn',
        ...commonVideo,
        '-c:a', 'aac',
        '-b:a', '128k',
        '-ar', '44100',
        '-ac', '2',
        outputFile
      ]);
      return outputFile;
    } catch {
      // Coba copy audio asli.
      try {
        await runFFmpeg([
          ...base,
          '-map', audioMap,
          '-sn', '-dn',
          ...commonVideo,
          '-c:a', 'copy',
          outputFile
        ]);
        return outputFile;
      } catch {
        // Lanjut tanpa audio.
      }
    }
  }

  await runFFmpeg([
    ...base,
    '-sn', '-dn',
    ...commonVideo,
    '-an',
    outputFile
  ]);

  return outputFile;
}

// ======================================================
// STORY UPLOAD
// ======================================================

async function selectMentionGroups() {
  if (!groups.size) await refreshGroups();

  const list = [...groups.values()];

  if (!list.length) {
    console.log('Tidak ada grup tersedia.');
    return [];
  }

  console.log('\nDaftar grup:');
  list.forEach((group, index) => {
    console.log(`${index + 1}. ${group.subject} (${group.size})`);
  });

  const mode = (await ask('Pilih 1 grup atau banyak grup? (1/banyak)')).trim().toLowerCase();

  let selected = [];

  if (mode === '1' || mode === 'satu' || mode === 'one') {
    const number = Number(await ask('Nomor grup'));

    if (Number.isInteger(number) && number >= 1 && number <= list.length) {
      selected.push(list[number - 1]);
    } else {
      console.log('Pilihan tidak valid.');
    }
  } else {
    const input = await ask('Nomor grup (format 1.3.4.6.7)');

    const numbers = input
      .split(/[.,\s]+/)
      .map(value => Number(value.trim()))
      .filter(value => Number.isInteger(value));

    for (const number of [...new Set(numbers)]) {
      if (number >= 1 && number <= list.length) {
        selected.push(list[number - 1]);
      }
    }

    if (!selected.length) {
      console.log('Tidak ada grup valid.');
    }
  }

  return selected;
}

async function chooseMedia(type) {
  const image = type === 'GAMBAR';

  try {
    const zenity = spawn('zenity', [
      '--file-selection',
      `--title=Pilih ${image ? 'Gambar' : 'Video'} WhatsApp Story`,
      `--file-filter=${image ? 'Gambar | *.jpg *.jpeg *.png *.webp' : 'Video | *.mp4 *.mov *.mkv *.webm *.m4v'}`
    ], { stdio: ['ignore', 'pipe', 'ignore'] });

    let result = '';

    for await (const chunk of zenity.stdout) {
      result += chunk.toString();
    }

    const code = await new Promise(resolve => {
      zenity.on('close', resolve);
      zenity.on('error', () => resolve(1));
    });

    if (code === 0 && result.trim()) {
      return result.trim();
    }
  } catch {}

  const manual = await ask(`Masukkan path file ${image ? 'gambar' : 'video'}: `);
  return manual.trim().replace(/^["']|["']$/g, '');
}

async function uploadStory(type) {
  title(`UPLOAD STORY ${type}`);

  if (!connected || !sock) {
    console.log('WhatsApp belum terhubung.');
    return;
  }

  const filePath = await chooseMedia(type);

  if (!filePath) {
    console.log('Pemilihan dibatalkan.');
    return;
  }

  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    console.log('File tidak ditemukan.');
    return;
  }

  const caption = await ask('Caption (kosongkan jika tidak ada)');

  const tagAnswer = (await ask('Apakah anda ingin men-tag grup? (y/n)')).trim().toLowerCase();

  let tagGroups = [];

  if (tagAnswer === 'y' || tagAnswer === 'yes' || tagAnswer === 'ya') {
    tagGroups = await selectMentionGroups();
  }

  const groupJids = tagGroups.map(group => group.id);

  const groupParticipants = [];

  for (const group of tagGroups) {
    let metadata = null;

    try {
      metadata = await sock.groupMetadata(group.id);
      addGroupParticipants(metadata);
    } catch (error) {
      console.log(`Gagal mengambil anggota grup ${group.subject}: ${error.message}`);
    }

    const participants = metadata?.participants || group.participants || [];

    for (const participant of participants) {
      for (const raw of [participant.id, participant.lid]) {
        if (!raw || typeof raw !== 'string') continue;

        const jid = raw.trim();

        if (!/@(s\.whatsapp\.net|lid)$/.test(jid)) continue;

        const number = jid.split('@')[0].split(':')[0];

        if (!/^\d{7,16}$/.test(number)) continue;

        groupParticipants.push(jid);
      }
    }
  }

  const myMainJid = jidNormalizedUser(sock.user.id);
  const myMainLid = sock.user?.lid ? jidNormalizedUser(sock.user.lid) : null;
  const recipients = [...new Set([myMainJid, myMainLid, ...getStatusRecipients(), ...groupParticipants].filter(Boolean))];

  if (!recipients.length) {
    console.log('Tidak ada penerima Story yang valid.');
    return;
  }

  console.log(`Penerima ditemukan: ${recipients.length}`);
  console.log('Mengolah media...');

  let finalPath = filePath;
  let convertedPath = null;

  try {
    if (type === 'VIDEO') {
      convertedPath = await convertVideo(filePath);
      finalPath = convertedPath;
    }

    const buffer = fs.readFileSync(finalPath);

    let payload;

    const groupMentions = tagGroups.map(group => ({
      groupJid: group.id,
      groupSubject: group.subject
    }));

    if (type === 'VIDEO') {
      payload = {
        video: buffer,
        caption,
        mimetype: 'video/mp4',
        ...(groupJids.length ? {
          contextInfo: {
            mentionedJid: groupJids,
            groupMentions
          }
        } : {})
      };
    } else {
      const ext = path.extname(finalPath).toLowerCase();

      const mimeMap = {
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.png': 'image/png',
        '.webp': 'image/webp'
      };

      if (!mimeMap[ext]) {
        throw new Error('Format gambar harus JPG, JPEG, PNG, atau WEBP.');
      }

      payload = {
        image: buffer,
        caption,
        mimetype: mimeMap[ext],
        ...(groupJids.length ? {
          contextInfo: {
            mentionedJid: groupJids,
            groupMentions
          }
        } : {})
      };
    }

    console.log(`Mengirim Story ke ${recipients.length} penerima...`);

    const ext = path.extname(finalPath).toLowerCase();
    const mimeMap = {
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.webp': 'image/webp'
    };

    const content = type === 'VIDEO'
      ? { video: buffer, caption, mimetype: 'video/mp4' }
      : { image: buffer, caption, mimetype: mimeMap[ext] || 'image/jpeg' };

    // Hanya JID personal valid untuk statusJidList
    const statusRecipients = [...new Set(
      recipients.map(jid => normalizeJid(jid)).filter(Boolean)
    )];

    let sentKey;

    try {
      const sent = await sock.sendMessage(
        'status@broadcast',
        payload,
        {
          statusJidList: statusRecipients
        }
      );

      sentKey = sent.key;
      if (sent?.key?.id) msgCache.set(sent.key.id, sent);
      console.log('Status berhasil diupload.');
    } catch (error) {
      console.error('Upload Status gagal:', error?.message || error);
      if (error?.stack) console.error(error.stack);
      throw error;
    }

    // Tag grup (teknik Gemini yang terbukti: generateWAMessageFromContent + relayMessage)
    if (groupJids.length && sentKey) {
      for (const groupJid of groupJids) {
        try {
          const fixedKey = {
            remoteJid: 'status@broadcast',
            fromMe: true,
            id: sentKey.id,
            participant: myMainJid
          };

          const mentionPayload = generateWAMessageFromContent(
            groupJid,
            {
              statusMentionMessage: {
                message: {
                  protocolMessage: {
                    key: fixedKey,
                    type: 25
                  }
                }
              }
            },
            { userJid: myMainJid }
          );

          if (mentionPayload?.key?.id) msgCache.set(mentionPayload.key.id, mentionPayload);

          await sock.relayMessage(groupJid, mentionPayload.message, {
            messageId: mentionPayload.key.id
          });

          console.log(`Tag grup terkirim: ${groupJid}`);
          await sleep(2500);
        } catch (error) {
          console.error(`Gagal men-tag grup ${groupJid}: ${error?.message || error}`);
          if (error?.stack) console.error(error.stack);
        }
      }
    }

    saveHistory(type, filePath, caption, sentKey);

    console.log('\nSTORY BERHASIL DIKIRIM!');
    console.log(`Penerima: ${recipients.length}`);
    console.log(`Jenis: ${type}`);

  } catch (error) {
    console.error('\nUPLOAD GAGAL:', error.message);
  } finally {
    if (convertedPath && fs.existsSync(convertedPath)) {
      fs.unlinkSync(convertedPath);
    }
  }
}

// ======================================================
// CONTACT MANAGER
// ======================================================

function listContacts() {
  title('DATABASE KONTAK');

  const list = [...contacts.values()];

  if (!list.length) {
    console.log('Database kontak kosong.');
    return;
  }

  list.forEach((contact, index) => {
    console.log(
      `${index + 1}. ${getDisplayName(contact)} | ${contact.jid}`
    );

    console.log(`   Sumber: ${(contact.sources || []).join(', ')}`);
  });

  console.log(`\nTotal kontak: ${list.length}`);
}

async function searchContacts() {
  title('CARI KONTAK');

  const query = (await ask('Nama atau nomor')).toLowerCase();

  const result = [...contacts.values()].filter(contact => {
    return (
      contact.jid.toLowerCase().includes(query) ||
      getDisplayName(contact).toLowerCase().includes(query)
    );
  });

  result.forEach((contact, index) => {
    console.log(
      `${index + 1}. ${getDisplayName(contact)} | ${contact.jid}`
    );
  });

  console.log(`\nHasil ditemukan: ${result.length}`);
}

async function exportContacts() {
  title('EXPORT KONTAK');

  const file = await chooseExportPath('contacts.csv');

  const rows = [...contacts.values()].map(contact => [
    contact.name || '',
    contact.notify || '',
    contact.jid,
    getNumber(contact.jid),
    (contact.sources || []).join('; '),
    contact.firstSeen || '',
    contact.lastSeen || ''
  ]);

  writeCSV(
    file,
    ['Nama', 'Notify', 'JID', 'Nomor', 'Sumber', 'Pertama Ditemukan', 'Terakhir Terlihat'],
    rows
  );
}

async function exportStatusRecipients() {
  title('EXPORT PENERIMA STORY');

  const list = getStatusRecipients();

  const file = await chooseExportPath('status_recipients.csv');

  const rows = list.map(jid => {
    const contact = contacts.get(jid);

    return [
      getDisplayName({ ...contact, jid }),
      jid,
      getNumber(jid)
    ];
  });

  writeCSV(file, ['Nama', 'JID', 'Nomor'], rows);
}

// ======================================================
// GROUP EXPLORER
// ======================================================

function listGroups() {
  title('DAFTAR GRUP');

  const list = [...groups.values()];

  if (!list.length) {
    console.log('Belum ada grup. Jalankan sinkronisasi grup.');
    return;
  }

  list.forEach((group, index) => {
    console.log(
      `${index + 1}. ${group.subject} | ${group.size} anggota`
    );

    console.log(`   ID: ${group.id}`);
  });

  console.log(`\nTotal grup: ${list.length}`);
}

async function exploreGroup() {
  title('GROUP EXPLORER');

  let list = [...groups.values()];

  if (!list.length) {
    await refreshGroups();
    list = [...groups.values()];
  }

  if (!list.length) {
    console.log('Tidak ada grup tersedia.');
    return;
  }

  list.forEach((group, index) => {
    console.log(`${index + 1}. ${group.subject} (${group.size})`);
  });

  const choice = Number(await ask('Pilih nomor grup'));

  if (!Number.isInteger(choice) || choice < 1 || choice > list.length) {
    console.log('Pilihan tidak valid.');
    return;
  }

  const selected = list[choice - 1];

  try {
    const metadata = await sock.groupMetadata(selected.id);
    addGroupParticipants(metadata);

    console.log('\n========== INFO GRUP ==========');
    console.log(`Nama       : ${metadata.subject || '-'}`);
    console.log(`ID         : ${metadata.id}`);
    console.log(`Owner      : ${metadata.owner || '-'}`);
    console.log(`Dibuat     : ${metadata.creation || '-'}`);
    console.log(`Anggota    : ${metadata.participants?.length || 0}`);
    console.log(`Deskripsi  : ${metadata.desc || '-'}`);

    const members = metadata.participants || [];

    console.log('\n========== DAFTAR ANGGOTA ==========');

    members.forEach((member, index) => {
      const jid = normalizeJid(member.id || member.jid);
      const role = member.admin || 'member';
      const contact = jid ? contacts.get(jid) : null;

      console.log(
        `${index + 1}. ${getDisplayName({
          ...contact,
          ...member,
          jid
        })}`
      );

      console.log(`   Nomor: ${jid ? getNumber(jid) : member.id}`);
      console.log(`   Role : ${role}`);
    });

    console.log(`\nTotal anggota: ${members.length}`);

    const exportChoice = await ask(
      '\nExport? 1=Anggota  2=Info + Anggota  0=Tidak'
    );

    if (exportChoice === '1' || exportChoice === '2') {
      const file = await chooseExportPath(
        `${safeFilename(metadata.subject)}_members.csv`
      );

      const rows = members.map(member => {
        const jid = normalizeJid(member.id || member.jid);
        const contact = jid ? contacts.get(jid) : null;

        return [
          getDisplayName({
            ...contact,
            ...member,
            jid
          }),
          jid || member.id || '',
          jid ? getNumber(jid) : '',
          member.admin || 'member'
        ];
      });

      writeCSV(
        file,
        ['Nama', 'JID', 'Nomor', 'Role'],
        rows
      );
    }

    if (exportChoice === '2') {
      const infoFile = await chooseExportPath(
        `${safeFilename(metadata.subject)}_group_info.csv`
      );

      writeCSV(
        infoFile,
        ['Nama Grup', 'ID Grup', 'Owner', 'Dibuat', 'Jumlah Anggota', 'Deskripsi'],
        [[
          metadata.subject || '',
          metadata.id,
          metadata.owner || '',
          metadata.creation || '',
          members.length,
          metadata.desc || ''
        ]]
      );
    }

  } catch (error) {
    console.error('Gagal mengambil detail grup:', error.message);
  }
}

async function exportGroups() {
  title('EXPORT SELURUH GRUP');

  if (!groups.size) {
    await refreshGroups();
  }

  const file = await chooseExportPath('groups.csv');

  const rows = [...groups.values()].map(group => [
    group.subject,
    group.id,
    group.owner,
    group.creation,
    group.size,
    group.desc
  ]);

  writeCSV(
    file,
    ['Nama Grup', 'ID Grup', 'Owner', 'Dibuat', 'Jumlah Anggota', 'Deskripsi'],
    rows
  );
}

async function exportAllGroupMembers() {
  title('EXPORT SELURUH ANGGOTA GRUP');

  const hasParticipants = [...groups.values()].some(group => (group.participants || []).length);

  if (!hasParticipants) {
    await refreshGroups();
  } else {
    console.log('Menggunakan cache grup yang sudah ada. Jalankan menu 13 untuk sinkronisasi ulang.');
  }

  const file = await chooseExportPath('all_group_members.csv');

  const rows = [];

  for (const group of groups.values()) {
    for (const member of group.participants || []) {
      rows.push([
        group.subject,
        group.id,
        member.name,
        member.jid,
        member.number,
        member.role
      ]);
    }
  }

  writeCSV(
    file,
    ['Nama Grup', 'ID Grup', 'Nama Anggota', 'JID', 'Nomor', 'Role'],
    rows
  );
}

// ======================================================
// HISTORY EXPORT
// ======================================================

async function exportHistory() {
  title('EXPORT RIWAYAT STORY');

  const history = loadHistory();

  const file = await chooseExportPath('story_history.csv');

  const rows = history.map(item => [
    item.date,
    item.type,
    item.file,
    item.caption,
    item.id
  ]);

  writeCSV(
    file,
    ['Tanggal', 'Jenis', 'File', 'Caption', 'ID'],
    rows
  );
}

// ======================================================
// STATUS RECIPIENTS
// ======================================================

function showStatusRecipients() {
  title('DAFTAR PENERIMA STATUS');

  const list = getStatusRecipients();

  if (!list.length) {
    console.log('Belum ada penerima valid.');
    return;
  }

  list.forEach((jid, index) => {
    const contact = contacts.get(jid);

    console.log(
      `${index + 1}. ${getDisplayName({ ...contact, jid })} (${jid})`
    );
  });

  console.log(`\nTOTAL PENERIMA: ${list.length}`);
  console.log('Sumber: kontak tersinkron, anggota grup, dan pengirim pesan.');
}

// ======================================================
// MAIN MENU
// ======================================================

function showMenu() {
  title('WHATSAPP STORY & CONTACT MANAGER');

  console.log('01. Upload Story Gambar');
  console.log('02. Upload Story Video');
  console.log('03. Riwayat Story');
  console.log('04. Coba Hapus Story');
  console.log('05. Daftar Kontak');
  console.log('06. Cari Kontak');
  console.log('07. Export Kontak CSV');
  console.log('08. Daftar Grup');
  console.log('09. Group Explorer');
  console.log('10. Export Semua Grup CSV');
  console.log('11. Export Semua Anggota Grup CSV');
  console.log('12. Daftar Penerima Story');
  console.log('13. Sinkronisasi Grup');
  console.log('14. Export Penerima Story CSV');
  console.log('15. Export Riwayat Story CSV');
  console.log('16. Refresh Database Kontak');
  console.log('00. Keluar');
  line();
  console.log(`Status: ${connected ? 'TERHUBUNG' : 'TERPUTUS'}`);
  console.log(`Kontak: ${contacts.size}`);
  console.log(`Grup: ${groups.size}`);
}

async function mainMenu() {
  while (true) {
    showMenu();

    const choice = (await ask('Pilih menu')).trim();

    try {
      switch (choice) {
        case '1':
        case '01':
          await uploadStory('GAMBAR');
          break;

        case '2':
        case '02':
          await uploadStory('VIDEO');
          break;

        case '3':
        case '03':
          showHistory();
          break;

        case '4':
        case '04':
          await deleteStory();
          break;

        case '5':
        case '05':
          listContacts();
          break;

        case '6':
        case '06':
          await searchContacts();
          break;

        case '7':
        case '07':
          await exportContacts();
          break;

        case '8':
        case '08':
          listGroups();
          break;

        case '9':
        case '09':
          await exploreGroup();
          break;

        case '10':
          await exportGroups();
          break;

        case '11':
          await exportAllGroupMembers();
          break;

        case '12':
          showStatusRecipients();
          break;

        case '13':
          await refreshGroups();
          break;

        case '14':
          await exportStatusRecipients();
          break;

        case '15':
          await exportHistory();
          break;

        case '16':
          loadContactDatabase();
          await refreshGroups();
          addMyAccount();
          console.log(`Database kontak: ${contacts.size}`);
          break;

        case '0':
        case '00':
          console.log('\nProgram ditutup.');
          rl.close();
          process.exit(0);

        default:
          console.log('Menu tidak tersedia.');
      }
    } catch (error) {
      console.error('[MENU ERROR]', error.message);
    }

    await sleep(700);
  }
}

// ======================================================
// START APPLICATION
// ======================================================

console.clear();

console.log(`
╔══════════════════════════════════════════════╗
║      WHATSAPP STORY & CONTACT MANAGER        ║
║                  by: oreng                   ║
╚══════════════════════════════════════════════╝
`);

console.log(`Folder Auth : ${AUTH_DIR}`);
console.log(`Kontak      : ${CONTACTS_FILE}`);
console.log(`Riwayat     : ${HISTORY_FILE}`);

loadContactDatabase();

const cachedGroups = readJSON(GROUP_CACHE_FILE, []);

for (const group of cachedGroups) {
  if (group?.id) {
    groups.set(group.id, group);
  }
}

await connectWhatsApp();

process.on('SIGINT', () => {
  console.log('\nMenutup aplikasi...');
  clearTimeout(reconnectTimer);
  rl.close();
  process.exit(0);
});

process.on('uncaughtException', error => {
  console.error('[UNCAUGHT]', error);
});

process.on('unhandledRejection', error => {
  console.error('[UNHANDLED]', error);
});
