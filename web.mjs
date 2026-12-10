// ======================================================
// WA HD STORY — WEB UI SERVER (standalone)
//   npm run web      -> node web.mjs
//   ./web.sh
// Buka: http://localhost:3000
//
// Cara utama sekarang adalah lewat index.mjs (UI ter-bind
// di sana, satu koneksi WA). File ini dipertahankan sebagai
// jalan pintas standalone — keduanya memakai web-server.mjs
// yang sama, tapi JANGAN jalankan dua-duanya sekaligus
// (sama-sama pakai auth_info/ & port 3000).
// ======================================================

import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  generateWAMessageFromContent,
  makeCacheableSignalKeyStore
} from '@whiskeysockets/baileys';
import pino from 'pino';
import NodeCache from 'node-cache';
import QRCode from 'qrcode';
import { startWebServer, chooseWebPort, acquireInstanceLock } from './web-server.mjs';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const AUTH_DIR = path.join(ROOT, 'auth_info');
const CONTACTS_FILE = path.join(ROOT, 'contacts.json');
const CONTACT_CACHE_FILE = path.join(ROOT, 'contacts_cache.json');
const GROUP_CACHE_FILE = path.join(ROOT, 'groups_cache.json');
const HISTORY_FILE = path.join(ROOT, 'history.json');
const TEMP_DIR = path.join(ROOT, 'temp_media');

fs.mkdirSync(path.join(TEMP_DIR, 'uploads'), { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

// --- Web handle (diisi setelah server dibuat) ---
let webHandle = null;
function emitLog(msg) {
  const line = `[${new Date().toLocaleTimeString('id-ID')}] ${msg}`;
  console.log(line);
  webHandle?.log(line);
}
function notifyStatus() { webHandle?.notifyStatus(); }

// --- JSON helpers ---
function readJSON(file, fallback = []) {
  try { if (!fs.existsSync(file)) return fallback; return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return fallback; }
}
function writeJSON(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

// --- State ---
let sock = null;
let connected = false;
let currentQRDataURL = null;
let saveCredsFn = async () => {};
let reconnectTimer = null;
let connecting = false;
let syncingGroups = false;
let autoGroupSyncDone = false;
let shuttingDown = false;
let instanceLock = null;
const contacts = new Map();
const groups = new Map();
const msgCache = new Map();
const msgRetryCounterCache = new NodeCache();

// --- JID / contact helpers (sama dengan index.mjs) ---
function normalizeJid(value) {
  if (!value || typeof value !== 'string') return null;
  try {
    const jid = jidNormalizedUser(value.trim());
    if (!jid || !jid.endsWith('@s.whatsapp.net')) return null;
    const number = jid.split('@')[0];
    if (!/^\d{7,16}$/.test(number) || /^0+$/.test(number)) return null;
    return jid;
  } catch { return null; }
}
const getNumber = jid => jid?.split('@')[0] || '';
const getDisplayName = c =>
  c?.name || c?.notify || c?.verifiedName || c?.pushName || getNumber(c?.jid) || 'Tanpa nama';

function loadContactDatabase() {
  const old = readJSON(CONTACTS_FILE, []);
  const cache = readJSON(CONTACT_CACHE_FILE, []);
  if (Array.isArray(old)) for (const item of old) {
    if (typeof item === 'string') addContact(item, {}, 'contacts.json', false);
    else if (item?.jid || item?.id) addContact(item.id || item.jid, item, 'contacts.json', false);
  }
  if (Array.isArray(cache)) for (const item of cache) {
    if (item?.jid) addContact(item.jid, item, item.source || 'cache', false);
  }
}
function saveContactDatabase() {
  writeJSON(CONTACT_CACHE_FILE, [...contacts.values()]);
  writeJSON(CONTACTS_FILE, [...new Set([...contacts.keys()])]);
}
function addContact(jidValue, data = {}, source = 'unknown', persist = true) {
  const jid = normalizeJid(jidValue);
  if (!jid) return false;
  const existing = contacts.get(jid) || {
    jid, name: '', notify: '', verifiedName: '', sources: [], firstSeen: new Date().toISOString()
  };
  const name = data.name || data.notify || data.verifiedName || data.pushName || '';
  if (name && name !== getNumber(jid)) existing.name = name;
  if (data.notify) existing.notify = data.notify;
  if (data.verifiedName) existing.verifiedName = data.verifiedName;
  if (data.pushName) existing.pushName = data.pushName;
  if (!existing.sources.includes(source)) existing.sources.push(source);
  existing.lastSeen = new Date().toISOString();
  contacts.set(jid, existing);
  if (persist) saveContactDatabase();
  return true;
}
function addContactsFromArray(list, source) {
  if (!Array.isArray(list)) return;
  let added = 0;
  for (const item of list) {
    if (typeof item === 'string') { if (addContact(item, {}, source, false)) added++; }
    else if (item && typeof item === 'object') { if (addContact(item.id || item.jid, item, source, false)) added++; }
  }
  if (added) saveContactDatabase();
}
function getStatusRecipients() {
  const my = sock?.user?.id ? normalizeJid(sock.user.id) : null;
  return [...contacts.keys()].filter(j => j !== my);
}

// --- Groups ---
function saveGroupDatabase() { writeJSON(GROUP_CACHE_FILE, [...groups.values()]); }
function addGroupParticipants(metadata) {
  if (!metadata?.id) return;
  const participants = metadata.participants || [];
  const memberList = [];
  for (const participant of participants) {
    const rawJid = typeof participant === 'string' ? participant : participant.id || participant.jid;
    if (!rawJid) continue;
    const jid = normalizeJid(rawJid);
    if (jid) addContact(jid, { name: participant?.name || participant?.notify || participant?.pushName || '' }, 'group-member', false);
    const memberJid = jid || rawJid || '';
    memberList.push({
      jid: memberJid, number: getNumber(memberJid),
      name: getDisplayName({ ...participant, jid: memberJid }) || memberJid,
      role: participant?.admin || 'member'
    });
  }
  groups.set(metadata.id, {
    id: metadata.id, subject: metadata.subject || 'Tanpa nama',
    owner: metadata.owner || '', creation: metadata.creation || null,
    size: participants.length, desc: metadata.desc || '',
    participants: memberList, updatedAt: new Date().toISOString()
  });
  saveContactDatabase(); saveGroupDatabase();
}
async function fetchAllWithRetry(attempts = 4) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try { return await sock.groupFetchAllParticipating(); }
    catch (error) {
      lastError = error;
      const m = String(error?.message || '').toLowerCase();
      if (!m.includes('rate-overlimit') && !m.includes('rate limit')) throw error;
      const delay = Math.min(30000, 2000 * attempt * attempt);
      emitLog(`Rate limit grup. Tunggu ${Math.round(delay / 1000)}s (${attempt}/${attempts})...`);
      await sleep(delay);
    }
  }
  throw lastError;
}
async function refreshGroups() {
  if (!connected || !sock) { emitLog('Sinkron grup: WhatsApp belum terhubung.'); return { ok: false, error: 'Belum terhubung ke WhatsApp' }; }
  if (syncingGroups) return { ok: false, error: 'Sinkronisasi sedang berjalan' };
  syncingGroups = true;
  try {
    emitLog('Sinkronisasi grup dimulai...');
    const result = await fetchAllWithRetry();
    const entries = Object.values(result || {});
    for (const g of entries) { await sleep(50); addGroupParticipants(g); }
    emitLog(`Sinkron grup selesai: ${entries.length} grup, kontak sekarang ${contacts.size}.`);
    notifyStatus();
    return { ok: true, groups: entries.length };
  } catch (error) {
    emitLog(`Gagal sinkron grup: ${error.message}`);
    return { ok: false, error: error.message };
  } finally { syncingGroups = false; }
}

// --- History ---
const loadHistory = () => { const d = readJSON(HISTORY_FILE, []); return Array.isArray(d) ? d : []; };
function saveHistory(type, filePath, caption, key) {
  const history = loadHistory();
  history.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: Date.now(), date: new Date().toISOString(),
    type, file: path.basename(filePath), caption, key
  });
  writeJSON(HISTORY_FILE, history);
  return history[history.length - 1];
}

// --- FFmpeg (sama dengan index.mjs: 1080x1920 HD) ---
function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', d => { stderr += d.toString(); });
    proc.on('error', e => reject(new Error(`FFmpeg tidak tersedia: ${e.message}`)));
    proc.on('close', code => code === 0 ? resolve() : reject(new Error(stderr.slice(-2500) || `FFmpeg exit ${code}`)));
  });
}
function countAudioStreams(inputFile) {
  return new Promise(resolve => {
    const proc = spawn('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', inputFile], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    proc.stdout.on('data', d => { out += d.toString(); });
    proc.on('error', () => resolve(0));
    proc.on('close', () => resolve(out.trim().split(/\s+/).filter(Boolean).length));
  });
}
async function convertVideo(inputFile) {
  const outputFile = path.join(TEMP_DIR, `story_${Date.now()}.mp4`);
  const commonVideo = [
    '-vf', 'scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30',
    '-c:v', 'libx264', '-profile:v', 'main', '-level:v', '4.0', '-pix_fmt', 'yuv420p',
    '-tag:v', 'avc1', '-preset', 'medium', '-crf', '20', '-movflags', '+faststart', '-max_muxing_queue_size', '2048'
  ];
  const audioCount = await countAudioStreams(inputFile);
  const audioMap = audioCount > 1 ? '0:a:1' : audioCount === 1 ? '0:a:0' : null;
  const base = ['-y', '-i', inputFile, '-map', '0:v:0'];
  if (audioMap) {
    try {
      await runFFmpeg([...base, '-map', audioMap, '-sn', '-dn', ...commonVideo, '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2', outputFile]);
      return outputFile;
    } catch {
      try { await runFFmpeg([...base, '-map', audioMap, '-sn', '-dn', ...commonVideo, '-c:a', 'copy', outputFile]); return outputFile; } catch {}
    }
  }
  await runFFmpeg([...base, '-sn', '-dn', ...commonVideo, '-an', outputFile]);
  return outputFile;
}

// --- Upload / delete (inti, dipakai web-server) ---
const MIME_MAP = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
async function uploadStoryFile({ filePath, originalName, caption = '', type, groupJids = [] }) {
  if (!connected || !sock) throw new Error('WhatsApp belum terhubung. Scan QR dulu.');
  const tagGroups = groupJids.map(id => groups.get(id)).filter(Boolean);
  const groupParticipants = [];
  for (const group of tagGroups) {
    let metadata = null;
    try { metadata = await sock.groupMetadata(group.id); addGroupParticipants(metadata); }
    catch (e) { emitLog(`Gagal ambil anggota grup ${group.subject}: ${e.message}`); }
    const participants = metadata?.participants || group.participants || [];
    for (const p of participants) {
      for (const raw of [p.id, p.lid]) {
        if (!raw || typeof raw !== 'string') continue;
        const jid = raw.trim();
        if (!/@(s\.whatsapp\.net|lid)$/.test(jid)) continue;
        if (!/^\d{7,16}$/.test(jid.split('@')[0].split(':')[0])) continue;
        groupParticipants.push(jid);
      }
    }
  }
  const myMainJid = jidNormalizedUser(sock.user.id);
  const myMainLid = sock.user?.lid ? jidNormalizedUser(sock.user.lid) : null;
  const recipients = [...new Set([myMainJid, myMainLid, ...getStatusRecipients(), ...groupParticipants].filter(Boolean))];
  if (!recipients.length) throw new Error('Tidak ada penerima Story yang valid.');

  emitLog(`Mengolah media ${type}: ${originalName} (penerima: ${recipients.length})...`);
  let finalPath = filePath, convertedPath = null;
  try {
    if (type === 'VIDEO') { convertedPath = await convertVideo(filePath); finalPath = convertedPath; emitLog('Konversi HD 1080x1920 selesai.'); }
    const buffer = fs.readFileSync(finalPath);
    const ext = path.extname(finalPath).toLowerCase();
    const groupMentions = tagGroups.map(g => ({ groupJid: g.id, groupSubject: g.subject }));
    const mentionCtx = groupJids.length ? { contextInfo: { mentionedJid: groupJids.filter(id => tagGroups.some(g => g.id === id)), groupMentions } } : {};
    const payload = type === 'VIDEO'
      ? { video: buffer, caption, mimetype: 'video/mp4', ...mentionCtx }
      : { image: buffer, caption, mimetype: MIME_MAP[ext] || 'image/jpeg', ...mentionCtx };
    const statusRecipients = [...new Set(recipients.map(normalizeJid).filter(Boolean))];
    emitLog(`Mengirim Story ke ${statusRecipients.length} penerima...`);
    const sent = await sock.sendMessage('status@broadcast', payload, { statusJidList: statusRecipients });
    const sentKey = sent.key;
    if (sent?.key?.id) msgCache.set(sent.key.id, sent);
    if (groupJids.length && sentKey) {
      for (const groupJid of groupJids) {
        try {
          const fixedKey = { remoteJid: 'status@broadcast', fromMe: true, id: sentKey.id, participant: myMainJid };
          const mentionPayload = generateWAMessageFromContent(groupJid, {
            statusMentionMessage: { message: { protocolMessage: { key: fixedKey, type: 25 } } }
          }, { userJid: myMainJid });
          if (mentionPayload?.key?.id) msgCache.set(mentionPayload.key.id, mentionPayload);
          await sock.relayMessage(groupJid, mentionPayload.message, { messageId: mentionPayload.key.id });
          emitLog(`Tag grup terkirim: ${groupJid}`);
          await sleep(2500);
        } catch (e) { emitLog(`Gagal tag grup ${groupJid}: ${e.message}`); }
      }
    }
    const record = saveHistory(type, originalName || filePath, caption, sentKey);
    emitLog(`STORY BERHASIL DIKIRIM! Penerima: ${recipients.length}, Jenis: ${type}`);
    return { recipients: recipients.length, record };
  } finally {
    if (convertedPath && fs.existsSync(convertedPath)) fs.unlinkSync(convertedPath);
  }
}
async function deleteStoryById(id) {
  if (!connected || !sock) throw new Error('WhatsApp belum terhubung.');
  const history = loadHistory();
  const idx = history.findIndex(h => h.id === id || String(h.timestamp) === String(id));
  if (idx < 0) throw new Error('Riwayat tidak ditemukan.');
  const selected = history[idx];
  if (!selected.key) throw new Error('Data key Story tidak tersedia.');
  await sock.sendMessage('status@broadcast', { delete: selected.key }, { statusJidList: getStatusRecipients() });
  history.splice(idx, 1);
  writeJSON(HISTORY_FILE, history);
  emitLog(`Permintaan hapus Story terkirim: ${selected.file}`);
  return selected;
}

// --- WhatsApp connection ---
function statusPayload() {
  return {
    connected,
    user: connected && sock?.user ? { id: sock.user.id, name: sock.user.name || '' } : null,
    qr: currentQRDataURL,
    contacts: contacts.size,
    groups: groups.size,
    recipients: getStatusRecipients().length,
    syncingGroups,
  };
}
function registerEvents(socket) {
  socket.ev.on('creds.update', saveCredsFn);
  socket.ev.on('contacts.upsert', list => addContactsFromArray(list, 'contacts-upsert'));
  socket.ev.on('contacts.update', list => addContactsFromArray(list, 'contacts-update'));
  socket.ev.on('messaging-history.set', data => { if (data?.contacts) addContactsFromArray(data.contacts, 'messaging-history'); });
  socket.ev.on('messages.upsert', ({ messages }) => {
    for (const m of messages || []) {
      if (m.key?.id) msgCache.set(m.key.id, m);
      if (m.key?.remoteJid?.endsWith('@s.whatsapp.net')) addContact(m.key.remoteJid, { pushName: m.pushName }, 'message', false);
      if (m.key?.participant?.endsWith('@s.whatsapp.net')) addContact(m.key.participant, { pushName: m.pushName }, 'message-participant', false);
    }
    saveContactDatabase();
  });
  socket.ev.on('groups.update', updates => {
    for (const u of updates || []) if (u.id && groups.has(u.id)) groups.set(u.id, { ...groups.get(u.id), ...u, updatedAt: new Date().toISOString() });
    saveGroupDatabase();
  });
  socket.ev.on('group-participants.update', async update => {
    try { addGroupParticipants(await socket.groupMetadata(update.id)); } catch (e) { emitLog(`Gagal update anggota grup: ${e.message}`); }
  });
  socket.ev.on('connection.update', update => handleConnectionUpdate(update, socket));
}
async function connectWhatsApp() {
  if (connecting || shuttingDown) return;
  connecting = true;
  try {
    // Bersihkan soket lama sebelum bikin yang baru (anti loop reconnect).
    if (sock) {
      const oldSock = sock;
      sock = null;
      connected = false;
      try { oldSock.ev.removeAllListeners(); } catch {}
      try { await oldSock.end(undefined); } catch {}
      notifyStatus();
    }
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    const auth = await useMultiFileAuthState(AUTH_DIR);
    saveCredsFn = auth.saveCreds;
    let version;
    try { version = (await fetchLatestBaileysVersion()).version; } catch { emitLog('Menggunakan versi Baileys default.'); }
    const logger = pino({ level: 'silent' });
    sock = makeWASocket({
      version, logger,
      browser: ['ArchLinux', 'Chrome', '120.0.0'],
      printQRInTerminal: false, syncFullHistory: false, markOnlineOnConnect: false,
      msgRetryCounterCache,
      auth: { creds: auth.state.creds, keys: makeCacheableSignalKeyStore(auth.state.keys, logger) },
      getMessage: async key => msgCache.get(key.id)?.message
    });
    registerEvents(sock);
    connecting = false;
  } catch (error) {
    connecting = false;
    emitLog(`[CONNECTION ERROR] ${error.message}`);
    if (!shuttingDown) reconnectTimer = setTimeout(connectWhatsApp, 5000);
  }
}
async function handleConnectionUpdate(update, socket) {
  if (socket && sock !== socket) return;
  const { connection, lastDisconnect, qr } = update;
  if (qr) {
    try { currentQRDataURL = await QRCode.toDataURL(qr, { width: 320, margin: 2 }); } catch {}
    if (socket && sock !== socket) return;
    emitLog('QR baru dibuat — scan dari panel web / HP (Perangkat Tertaut).');
    notifyStatus();
  }
  if (connection === 'connecting') emitLog('Menghubungkan ke WhatsApp...');
  if (connection === 'open') {
    connected = true; connecting = false; currentQRDataURL = null;
    emitLog(`BERHASIL TERHUBUNG! Akun: ${sock.user?.id || '-'}`);
    const myJid = normalizeJid(sock.user?.id);
    if (myJid) addContact(myJid, { name: sock.user.name || 'Akun sendiri' }, 'self');
    notifyStatus();
    if (!autoGroupSyncDone) {
      autoGroupSyncDone = true;
      refreshGroups().catch(e => emitLog(`Sinkron grup awal gagal: ${e.message}`));
    }
  }
  if (connection === 'close') {
    connected = false;
    notifyStatus();
    const statusCode = lastDisconnect?.error?.output?.statusCode;
    if (statusCode === DisconnectReason.loggedOut) { emitLog('Sesi logout. Perlu scan QR ulang.'); return; }
    emitLog('Koneksi terputus. Reconnect dalam 5 detik...');
    if (shuttingDown) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connectWhatsApp, 5000);
  }
}

// --- Web: refresh database + group explorer (menu CLI 16 & 09) ---
async function refreshDatabaseForWeb() {
  loadContactDatabase();
  const myJid = normalizeJid(sock?.user?.id);
  if (myJid) addContact(myJid, { name: sock.user.name || 'Akun sendiri' }, 'self');
  if (connected && sock) await refreshGroups();
  notifyStatus();
  emitLog(`Refresh database (web): ${contacts.size} kontak, ${groups.size} grup`);
  return { ok: true, contacts: contacts.size, groups: groups.size };
}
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

// --- Start ---
loadContactDatabase();
for (const g of readJSON(GROUP_CACHE_FILE, [])) if (g?.id) groups.set(g.id, g);
emitLog(`Database dimuat: ${contacts.size} kontak, ${groups.size} grup.`);
console.log(`Auth : ${AUTH_DIR}`);

// Port dipilih pengguna di prompt CLI (cek sibuk + konfirmasi yakin),
// atau port default di mode non-interaktif.
const portRl = process.stdin.isTTY ? readline.createInterface({ input, output }) : null;
const chosenPort = await chooseWebPort({
  ask: portRl ? question => portRl.question(question) : undefined,
  defaultPort: Number(process.env.WEB_PORT || process.env.PORT || 3000),
  interactive: !!process.stdin.isTTY
});
portRl?.close();

// Kunci satu-instance SESUDAH prompt (opsi paksa di prompt bisa
// menghentikan pemilik port lama lebih dulu, termasuk lock-nya).
try {
  instanceLock = acquireInstanceLock(ROOT, chosenPort);
} catch (error) {
  if (error.code === 'INSTANCE_RUNNING') {
    console.error(`[WEB] ${error.message}`);
    console.error(`[WEB] Instance lama (PID ${error.existingPid}${error.existingPort ? `, port ${error.existingPort}` : ''}) masih jalan dan memegang sesi WhatsApp. Tutup dulu di sana, lalu jalankan lagi.`);
    process.exit(1);
  }
  throw error;
}

if (chosenPort) {
  webHandle = startWebServer({
    root: ROOT,
    port: chosenPort,
    getStatus: statusPayload,
    contacts, groups,
    getDisplayName, getNumber,
    loadHistory,
    uploadFromFile: uploadStoryFile,
    deleteById: deleteStoryById,
    refreshGroups,
    getRecipients: () => getStatusRecipients(),
    refreshDatabase: refreshDatabaseForWeb,
    getGroupDetail: getGroupDetailForWeb,
    onPortFallback: url => {
      console.log(`[WEB] Membuka browser ke URL yang benar: ${url}`);
      try {
        const opener = process.platform === 'darwin' ? ['open', url]
          : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
          : ['xdg-open', url];
        const proc = spawn(opener[0], opener.slice(1), { stdio: 'ignore', detached: true });
        proc.on('error', () => {});
        proc.unref();
      } catch {}
    },
  });
  console.log('');
  console.log('║        WA HD STORY — WEB UI (standalone)     ║');
  console.log(`║  Buka browser: ${webHandle.url} (URL final di log [WEB])`);
  console.log('');
} else {
  console.log('[WEB] Web UI dimatikan di prompt port — proses ini tanpa web server. Ctrl+C untuk keluar.');
}
connectWhatsApp();

async function shutdownApp() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\nMenutup server...');
  clearTimeout(reconnectTimer);
  try { sock?.ev.removeAllListeners(); await sock?.end(undefined); } catch {}
  await webHandle?.close().catch(() => {});
  try { instanceLock?.release(); } catch {}
  process.exit(0);
}
process.on('SIGINT', shutdownApp);
process.on('SIGTERM', shutdownApp);
process.on('uncaughtException', e => console.error('[UNCAUGHT]', e));
process.on('unhandledRejection', e => console.error('[UNHANDLED]', e));
