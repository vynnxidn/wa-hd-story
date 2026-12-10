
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
import QRCode from 'qrcode';
import { startWebServer, chooseWebPort, acquireInstanceLock } from './web-server.mjs';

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
let shuttingDown = false;
let instanceLock = null;

// --- Web UI (ter-bind ke proses ini, satu koneksi WA) ---
let webHandle = null;
let currentQRDataURL = null;
let webSyncingGroups = false;
function webStatusPayload() {
  return {
    connected,
    user: connected && sock?.user ? { id: sock.user.id, name: sock.user.name || '' } : null,
    qr: currentQRDataURL,
    contacts: contacts.size,
    groups: groups.size,
    recipients: getStatusRecipients().length,
    syncingGroups: webSyncingGroups
  };
}
function notifyWebStatus() { webHandle?.notifyStatus(); }
function webLog(msg) {
  console.log(msg);
  webHandle?.log(`[${new Date().toLocaleTimeString('id-ID')}] ${msg}`);
}
// Log khusus proses background (mis. sinkronisasi grup otomatis):
// HANYA ke Panel Log Web UI, tidak mencetak ke terminal — supaya
// tampilan menu CLI tidak tertimpa teks yang berjalan sendiri.
function syncLog(msg) {
  webHandle?.log(`[${new Date().toLocaleTimeString('id-ID')}] ${msg}`);
}
let autoGroupSyncDone = false;
async function startBoundWebUI() {
  const webDisabledByEnv = process.env.NO_WEB === '1';
  if (webDisabledByEnv) console.log('[WEB] NO_WEB=1 — Web UI dimatikan.');

  // 1) Port dipilih pengguna lewat CLI (cek sibuk + konfirmasi; kalau maksa
  //    pakai port sibuk, proses pemiliknya ditanyakan dulu untuk dihentikan).
  //    Mode non-interaktif: port default + pemberitahuan.
  let chosenPort = null;
  if (!webDisabledByEnv) {
    chosenPort = await chooseWebPort({
      ask: question => rl.question(question),
      defaultPort: Number(process.env.WEB_PORT || process.env.PORT || 3000),
      interactive: !!process.stdin.isTTY
    });
  }

  // 2) Kunci satu-instance SESUDAH prompt: kalau user memilih paksa,
  //    proses lama sudah dihentikan di langkah 1 dan lock-nya lepas.
  //    Lock tetap diambil walau Web UI mati — yang dijaga sesi WhatsApp-nya.
  try {
    instanceLock = acquireInstanceLock(ROOT, chosenPort);
  } catch (error) {
    if (error.code === 'INSTANCE_RUNNING') {
      console.error(`[WEB] ${error.message}`);
      console.error(`[WEB] Instance lama (PID ${error.existingPid}${error.existingPort ? `, port ${error.existingPort}` : ''}) masih jalan dan memegang sesi WhatsApp.`);
      console.error('[WEB] Tutup instance lama itu dulu (menu 00 / Ctrl+C di terminalnya), lalu jalankan lagi.');
      console.error('[WEB] Kalau instance lama itu yang memegang port pilihanmu, kamu bisa memilih opsi PAKSA di prompt port tadi.');
      process.exit(1);
    }
    throw error;
  }

  if (webDisabledByEnv) return;
  if (!chosenPort) {
    console.log('[WEB] Web UI tidak dijalankan (dipilih mati di prompt port). Tetap pakai CLI.');
    return;
  }

  try {
    webHandle = startWebServer({
      root: ROOT,
      port: chosenPort,
      getStatus: webStatusPayload,
      contacts,
      groups,
      getDisplayName,
      getNumber,
      loadHistory,
      uploadFromFile: sendStoryToBroadcast,
      deleteById: deleteStoryById,
      refreshGroups: refreshGroupsForWeb,
      getRecipients: () => getStatusRecipients(),
      refreshDatabase: refreshDatabaseForWeb,
      getGroupDetail: getGroupDetailForWeb,
      // Kalau port pilihan ternyata sibuk dan server pindah port,
      // langsung bukakan browser ke URL final — jangan sampai user
      // membuka localhost:<port lama> yang kosong/salah instance.
      onPortFallback: url => {
        console.log(`[WEB] Membuka browser ke URL yang benar: ${url}`);
        openWebUIInBrowser();
      }
    });
    console.log(`[WEB] Buka di browser: ${webHandle.url} (URL final tercetak lagi di log [WEB] setelah listen)`);
  } catch (error) {
    console.error('[WEB] Gagal menjalankan Web UI:', error.message);
  }
}
async function refreshGroupsForWeb() {
  if (!connected || !sock) return { ok: false, error: 'WhatsApp belum terhubung' };
  if (webSyncingGroups) return { ok: false, error: 'Sinkronisasi sedang berjalan' };
  webSyncingGroups = true;
  try {
    await refreshGroups();
    notifyWebStatus();
    return { ok: true, groups: groups.size };
  } finally { webSyncingGroups = false; }
}
// Web: Refresh Database Kontak (menu CLI 16)
async function refreshDatabaseForWeb() {
  loadContactDatabase();
  addMyAccount();
  if (connected && sock) await refreshGroups();
  notifyWebStatus();
  webLog(`Refresh database (web): ${contacts.size} kontak, ${groups.size} grup`);
  return { ok: true, contacts: contacts.size, groups: groups.size };
}
// Web: Group Explorer (menu CLI 09) — dari cache, atau refresh metadata ke WA
async function getGroupDetailForWeb(id, refresh = false) {
  let group = groups.get(id) || null;
  if (!group) return null;
  if (refresh) {
    if (!connected || !sock) throw new Error('WhatsApp belum terhubung.');
    const metadata = await sock.groupMetadata(id);
    addGroupParticipants(metadata);
    group = groups.get(id) || group;
  }
  return group;
}
function openWebUIInBrowser() {
  const url = webHandle?.url || `http://localhost:${process.env.WEB_PORT || process.env.PORT || 3000}`;
  console.log(`\n[WEB] Buka browser kamu: ${url}`);
  try {
    const opener = process.platform === 'darwin' ? ['open', url]
      : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
      : ['xdg-open', url];
    const proc = spawn(opener[0], opener.slice(1), { stdio: 'ignore', detached: true });
    proc.on('error', () => {});
    proc.unref();
  } catch {}
}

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

// Export CSV: tidak ada dialog file lagi. Unduhan utama lewat browser
// (Panel 08 Export Center). Dari CLI, file tetap ditulis ke folder
// project sebagai salinan, tanpa perlu memilih lokasi.
async function chooseExportPath(defaultName) {
  const fallback = path.join(ROOT, safeFilename(defaultName));
  console.log(`\n[WEB] Export CSV tersedia di browser: ${webHandle?.url || 'http://localhost:3000'} -> Panel 08 Export Center`);
  console.log(`[WEB] Salinan CLI disimpan di: ${fallback}`);
  return fallback;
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

async function fetchAllParticipatingWithRetry(attempts = 4, log = syncLog) {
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

      log(`Rate limit terdeteksi. Menunggu ${Math.round(delay / 1000)} detik sebelum mencoba lagi (${attempt}/${attempts})...`);

      await sleep(delay);
    }
  }

  throw lastError;
}

// announce=false (default): jalan diam-diam di background — tidak mencetak
// apa pun ke terminal supaya menu CLI tidak tertimpa. Log tetap masuk ke
// Panel Log Web UI (syncLog). announce=true hanya untuk sinkronisasi manual
// yang diminta pengguna (menu CLI 13/16, export, explorer).
async function refreshGroups({ announce = false } = {}) {
  const log = announce ? (m) => console.log(m) : syncLog;
  if (!connected || !sock) {
    log('WhatsApp belum terhubung.');
    return false;
  }

  if (announce) title('SINKRONISASI GRUP');

  try {
    // groupFetchAllParticipating sudah mengembalikan metadata lengkap
    // (termasuk participants), jadi tidak perlu memanggil groupMetadata
    // per grup yang memicu rate-overlimit.
    const result = await fetchAllParticipatingWithRetry(4, log);
    const entries = Object.values(result || {});

    let totalMembers = 0;

    for (const group of entries) {
      // Beri jeda kecil agar pemrosesan lokal tidak membebani event loop.
      await sleep(50);
      addGroupParticipants(group);
      totalMembers += group.participants?.length || 0;
    }

    syncLog(`Sinkron grup selesai: ${entries.length} grup, ${totalMembers} anggota diproses, kontak sekarang ${contacts.size}.`);
    if (announce) {
      console.log(`Grup ditemukan: ${entries.length}`);
      console.log(`Anggota grup diproses: ${totalMembers}`);
      console.log(`Database kontak sekarang: ${contacts.size}`);
    }
    notifyWebStatus();
    return true;
  } catch (error) {
    syncLog(`Gagal sinkronisasi grup: ${error.message}`);
    console.error('Gagal sinkronisasi grup:', error.message);

    if (String(error?.message || '').toLowerCase().includes('rate-overlimit')) {
      const tip = 'Tips: tunggu beberapa menit lalu ulangi sinkronisasi. Data grup cache lama tetap bisa dipakai.';
      syncLog(tip);
      console.log(tip);
    }
    return false;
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
    handleConnectionUpdate(update, socket);
  });
}

// ======================================================
// CONNECTION
// ======================================================

let saveCreds = async () => {};

async function connectWhatsApp() {
  if (reconnecting || shuttingDown) return;

  reconnecting = true;

  try {
    // Bersihkan soket lama SEBELUM bikin yang baru. Tanpa ini, soket
    // lama + soket baru sama-sama hidup memakai sesi auth yang sama
    // -> saling menendang -> connect/reconnect loop di UI & CLI.
    if (sock) {
      const oldSock = sock;
      sock = null;
      connected = false;
      try { oldSock.ev.removeAllListeners(); } catch {}
      try { await oldSock.end(undefined); } catch {}
      notifyWebStatus();
    }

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

    if (!shuttingDown) reconnectTimer = setTimeout(connectWhatsApp, 5000);
  }
}

async function handleConnectionUpdate(update, socket) {
  // Abaikan event dari soket lama yang sudah digantikan soket baru.
  if (socket && sock !== socket) return;
  const { connection, lastDisconnect, qr } = update;

  if (qr) {
    console.log('\nSCAN QR WHATSAPP:');
    qrcode.generate(qr, { small: true });
    try { currentQRDataURL = await QRCode.toDataURL(qr, { width: 320, margin: 2 }); } catch {}
    if (socket && sock !== socket) return;
    console.log(`[WEB] QR juga tampil di ${webHandle?.url || 'http://localhost:3000'}`);
    notifyWebStatus();
  }

  if (connection === 'connecting') {
    console.log('[WA] Menghubungkan...');
  }

  if (connection === 'open') {
    connected = true;
    reconnecting = false;
    currentQRDataURL = null;

    console.log('\n[WA] BERHASIL TERHUBUNG!');
    console.log(`Akun: ${sock.user?.id || '-'}`);
    notifyWebStatus();

    addMyAccount();

    // Sinkronisasi grup otomatis di background — diam (tanpa print ke
    // terminal) dan hanya sekali per proses, supaya tidak menimpa
    // menu CLI setiap reconnect. Hasilnya masuk Panel Log Web UI.
    if (!autoGroupSyncDone) {
      autoGroupSyncDone = true;
      refreshGroups().catch(() => {});
    }

    if (!menuStarted) {
      menuStarted = true;
      mainMenu().catch(console.error);
    }
  }

  if (connection === 'close') {
    connected = false;
    notifyWebStatus();

    const statusCode = lastDisconnect?.error?.output?.statusCode;

    if (statusCode === DisconnectReason.loggedOut) {
      console.log('\n[WA] Sesi logout. Perlu scan QR ulang.');
      console.log(`Folder autentikasi: ${AUTH_DIR}`);
      return;
    }

    console.log('\n[WA] Koneksi terputus. Reconnect dalam 5 detik...');
    if (shuttingDown) return;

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

// Dipakai Web UI (dan menu CLI di bawah). id boleh `id` riwayat
// atau timestamp-nya (entry lama dari upload.js belum punya id).
async function deleteStoryById(id) {
  if (!connected || !sock) throw new Error('WhatsApp belum terhubung.');
  const history = loadHistory();
  const idx = history.findIndex(item => item.id === id || String(item.timestamp) === String(id));
  if (idx < 0) throw new Error('Riwayat tidak ditemukan.');
  const selected = history[idx];
  if (!selected.key) throw new Error('Data key Story tidak tersedia.');

  await sock.sendMessage(
    'status@broadcast',
    { delete: selected.key },
    { statusJidList: getStatusRecipients() }
  );

  history.splice(idx, 1);
  writeJSON(HISTORY_FILE, history);
  webLog(`Permintaan hapus Story terkirim: ${selected.file}`);
  notifyWebStatus();
  return selected;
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

  try {
    await deleteStoryById(selected.id || selected.timestamp);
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

// Pilih file tidak lagi pakai dialog sistem: semua lewat browser.
// Menu CLI 01/02 mengarahkan ke Panel 01 Upload di Web UI, yang
// sudah mendukung gambar & video sekaligus (tipe terdeteksi otomatis),
// caption, dan tag grup. Inti pengiriman tetap sendStoryToBroadcast().
async function uploadStory(type) {
  title(`UPLOAD STORY ${type}`);

  if (!connected || !sock) {
    console.log('WhatsApp belum terhubung. Scan QR di Panel 03 Web UI dulu.');
    return;
  }

  const url = webHandle?.url || 'http://localhost:3000';
  console.log('Pemilihan file sekarang lewat browser (tidak ada dialog file di terminal).');
  console.log(`Buka: ${url}`);
  console.log(`Di Panel 01 Upload Story: seret/klik file ${type === 'GAMBAR' ? 'gambar' : 'video'} kamu, isi caption, centang grup untuk tag, lalu klik "Upload Story HD".`);
  console.log('Browser dibuka otomatis…');
  openWebUIInBrowser();
  return;
}

// Inti pengiriman story — dipakai Web UI (Panel 01 Upload).
// filePath: lokasi file di disk; originalName: nama asli buat riwayat.
async function sendStoryToBroadcast({ filePath, originalName, caption = '', type, groupJids = [] }) {
  if (!connected || !sock) throw new Error('WhatsApp belum terhubung.');

  const tagGroups = groupJids.map(id => groups.get(id)).filter(Boolean);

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
    throw new Error('Tidak ada penerima Story yang valid.');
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

    saveHistory(type, originalName || filePath, caption, sentKey);
    webLog(`Story terkirim: ${type} ke ${recipients.length} penerima`);
    notifyWebStatus();
    return { recipients: recipients.length, sentKey };

  } catch (error) {
    console.error('\nUPLOAD GAGAL:', error.message);
    throw error;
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
    await refreshGroups({ announce: true });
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
    await refreshGroups({ announce: true });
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
    await refreshGroups({ announce: true });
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

  console.log('01. Upload Story Gambar (via Browser)');
  console.log('02. Upload Story Video (via Browser)');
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
  console.log('17. Buka Web UI di Browser');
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
          await refreshGroups({ announce: true });
          break;

        case '14':
          await exportStatusRecipients();
          break;

        case '15':
          await exportHistory();
          break;

        case '16':
          loadContactDatabase();
          await refreshGroups({ announce: true });
          addMyAccount();
          console.log(`Database kontak: ${contacts.size}`);
          break;

        case '17':
          openWebUIInBrowser();
          break;

        case '0':
        case '00':
          console.log('\nProgram ditutup.');
          rl.close();
          await webHandle?.close().catch(() => {});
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
║      WHATSAPP STORY & CONTACT MANAGER v2     ║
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

// Web UI ter-bind ke proses ini (satu koneksi WhatsApp bersama CLI).
// Port dipilih pengguna di prompt CLI (atau default di mode non-interaktif).
// Matikan dengan NO_WEB=1, set port default dengan WEB_PORT=8080.
await startBoundWebUI();

await connectWhatsApp();

async function shutdownApp() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\nMenutup aplikasi...');
  clearTimeout(reconnectTimer);
  try { rl.close(); } catch {}
  try { sock?.ev.removeAllListeners(); await sock?.end(undefined); } catch {}
  await webHandle?.close().catch(() => {});
  try { instanceLock?.release(); } catch {}
  process.exit(0);
}
process.on('SIGINT', shutdownApp);
process.on('SIGTERM', shutdownApp);

process.on('uncaughtException', error => {
  console.error('[UNCAUGHT]', error);
});

process.on('unhandledRejection', error => {
  console.error('[UNHANDLED]', error);
});
