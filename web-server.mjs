// ======================================================
// WA HD STORY — WEB SERVER (dipakai bersama)
// Dipakai oleh:
//   - index.mjs  (bind utama: `node index.mjs` langsung jalanin UI)
//   - web.mjs    (standalone: `npm run web`)
// Server HTTP-nya satu, tapi koneksi WhatsApp-nya punya
// si pemanggil — jadi tidak pernah ada dua socket WA.
// ======================================================

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawnSync } from 'node:child_process';

const MIME_GAMBAR = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

function safeFilename(name) {
  return String(name || 'file').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').slice(0, 120) || 'file';
}
function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
  res.end(body);
}
function csvEscape(value) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}
function sendCSV(res, filename, headers, rows) {
  const content = [
    headers.map(csvEscape).join(','),
    ...rows.map(row => row.map(csvEscape).join(','))
  ].join('\r\n');
  const body = '\uFEFF' + content;
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}
function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('Body terlalu besar')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// ======================================================
// Pemilihan port interaktif (CLI): jangan asal bangun port.
// - Cek dulu port bebas atau sedang dipakai aplikasi lain.
// - Tawarkan pilihan: port default / port lain / matikan Web UI.
// - WAJIB konfirmasi "yakin?" sebelum server dibangun.
// - Bukan terminal (pipe/background): pakai port default + beri
//   pemberitahuan; fallback port berikutnya ditangani startWebServer.
// Return: nomor port terpilih, atau null = Web UI dimatikan.
// ======================================================
export function isPortFree(port, host = '127.0.0.1') {
  return new Promise(resolve => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, host, () => probe.close(() => resolve(true)));
  });
}

// Cari PID proses yang sedang mendengarkan di port tertentu.
// Best-effort per OS (PowerShell di Windows, lsof/ss di Linux/macOS).
// Return null kalau tidak terdeteksi — pemanggil tidak boleh asal bunuh.
export function findPortOwnerPid(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  try {
    if (process.platform === 'win32') {
      const out = spawnSync('powershell.exe', ['-NoProfile', '-Command',
        `(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`],
        { encoding: 'utf8', timeout: 8000 }).stdout || '';
      const pid = parseInt(String(out).trim(), 10);
      return Number.isInteger(pid) && pid > 0 ? pid : null;
    }
    const lsof = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', timeout: 5000 }).stdout || '';
    const pid1 = parseInt(String(lsof).trim().split(/\s+/)[0], 10);
    if (Number.isInteger(pid1) && pid1 > 0) return pid1;
    if (process.platform === 'linux') {
      const ss = spawnSync('ss', ['-ltnp'], { encoding: 'utf8', timeout: 5000 }).stdout || '';
      for (const line of String(ss).split('\n')) {
        if (line.includes(`:${port} `)) {
          const m = line.match(/pid=(\d+)/);
          if (m) return Number(m[1]);
        }
      }
    }
  } catch {}
  return null;
}

export function findProcessCommand(pid) {
  if (!pid) return '';
  try {
    if (process.platform === 'win32') {
      const out = spawnSync('powershell.exe', ['-NoProfile', '-Command',
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`],
        { encoding: 'utf8', timeout: 8000 }).stdout || '';
      return String(out).trim().slice(0, 140);
    }
    if (process.platform === 'linux') {
      return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim().slice(0, 140);
    }
    const out = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8', timeout: 5000 }).stdout || '';
    return String(out).trim().slice(0, 140);
  } catch { return ''; }
}

async function waitPortFree(port, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isPortFree(port)) return true;
    await new Promise(r => setTimeout(r, 200));
  }
  return isPortFree(port);
}

// Paksa bebaskan port: hentikan PID pemilik (SIGTERM, lalu SIGKILL bila
// masih hidup). HANYA dipanggil setelah pengguna konfirmasi eksplisit.
export async function forceFreePort(port, pid) {
  if (!pid) return { freed: await isPortFree(port), pid: null };
  if (pid === process.pid) return { freed: false, pid, refused: true };
  try { process.kill(pid, 'SIGTERM'); } catch {}
  let freed = await waitPortFree(port, 3000);
  if (!freed) {
    try { process.kill(pid, 'SIGKILL'); } catch {}
    freed = await waitPortFree(port, 3000);
  }
  return { freed, pid };
}

export async function chooseWebPort({ ask, defaultPort = 3000, interactive = false } = {}) {
  const fallbackPort = Number(defaultPort) || 3000;
  console.log('');
  console.log('==================================================');
  console.log('  WEB UI — PILIH PORT');
  console.log('  Web UI hanya jalan di localhost (127.0.0.1),');
  console.log('  tidak terbuka ke jaringan/internet.');
  console.log('==================================================');

  if (!interactive || typeof ask !== 'function') {
    const free = await isPortFree(fallbackPort);
    if (free) {
      console.log(`[WEB] Port ${fallbackPort} tersedia. Mode non-interaktif: memakai port ${fallbackPort}.`);
    } else {
      console.log(`[WEB] PERINGATAN: Port ${fallbackPort} sedang dipakai aplikasi/instance lain!`);
      console.log('[WEB] Mode non-interaktif: server akan otomatis pindah ke port bebas berikutnya (URL final tercetak di log [WEB]).');
    }
    return fallbackPort;
  }

  const yes = v => ['y', 'yes', 'ya'].includes(String(v || '').trim().toLowerCase());
  while (true) {
    const defaultFree = await isPortFree(fallbackPort);
    console.log('');
    console.log(`Port default: ${fallbackPort} — ${defaultFree ? 'TERSEDIA' : 'SEDANG DIPAKAI aplikasi/instance lain! ⚠'}`);
    console.log(`  1) Pakai port default (${fallbackPort})`);
    console.log('  2) Pakai port lain');
    console.log('  3) Matikan Web UI (CLI saja, tanpa browser)');

    let choice;
    try { choice = (await ask('Pilihanmu [1]: ')).trim(); }
    catch { console.log('\n[WEB] Input ditutup — Web UI dimatikan.'); return null; }

    if (choice === '3') {
      console.log('[WEB] Web UI dimatikan. Lanjut CLI saja.');
      return null;
    }

    let candidate;
    if (choice === '' || choice === '1') {
      candidate = fallbackPort;
    } else if (choice === '2') {
      let raw;
      try { raw = await ask(`Masukkan nomor port (1-65535): `); }
      catch { console.log('\n[WEB] Input ditutup — Web UI dimatikan.'); return null; }
      candidate = Number(String(raw).trim());
      if (!Number.isInteger(candidate) || candidate < 1 || candidate > 65535) {
        console.log('[WEB] Port tidak valid. Harus angka 1-65535. Coba lagi.');
        continue;
      }
    } else {
      console.log('[WEB] Pilihan tidak dikenal. Ketik 1, 2, atau 3.');
      continue;
    }

    const free = await isPortFree(candidate);
    console.log('');
    console.log(`Port yang dipilih: ${candidate}  (http://localhost:${candidate})`);
    if (candidate < 1024) {
      console.log('PERINGATAN: Port di bawah 1024 biasanya butuh hak administrator/root di Linux/macOS/Windows.');
    }

    if (!free) {
      // Port pilihanmu sibuk. User yang MAKSA pakai port ini kita turuti:
      // tawarkan menghentikan proses pemiliknya (setelah konfirmasi kedua),
      // atau pindah ke port bebas berikutnya secara eksplisit. Diam-diam
      // pindah port setelah "yakin" itu yang bikin bingung — tidak dilakukan.
      const ownerPid = findPortOwnerPid(candidate);
      const ownerCmd = ownerPid ? findProcessCommand(ownerPid) : '';
      let nextFree = null;
      for (let p = candidate + 1; p <= Math.min(candidate + 10, 65535); p++) {
        if (await isPortFree(p)) { nextFree = p; break; }
      }

      console.log(`PERINGATAN: Port ${candidate} SEDANG DIPAKAI aplikasi/instance lain!`);
      console.log(`Membuka http://localhost:${candidate} TIDAK akan membuka Web UI ini (port itu milik proses lain).`);
      if (ownerPid) {
        console.log(`Pemilik port: PID ${ownerPid}${ownerCmd ? ` (${ownerCmd})` : ''}`);
      } else {
        console.log('Pemilik port: PID tidak terdeteksi otomatis.');
      }
      console.log('Pilihanmu:');
      if (ownerPid) console.log(`  1) PAKSA pakai port ${candidate}: hentikan PID ${ownerPid}, lalu pakai port ${candidate}`);
      if (nextFree) console.log(`  ${ownerPid ? '2' : '1'}) Pakai port bebas berikutnya ${nextFree} saja`);
      console.log(`  ${ownerPid && nextFree ? '3' : (ownerPid || nextFree) ? '2' : '1'}) Batal, pilih port lain`);

      const forceKey = ownerPid ? '1' : null;
      const nextKey = nextFree ? (ownerPid ? '2' : '1') : null;
      const cancelKey = ownerPid && nextFree ? '3' : ((ownerPid || nextFree) ? '2' : '1');

      let sub;
      try { sub = (await ask('Pilihanmu: ')).trim(); }
      catch { console.log('\n[WEB] Input ditutup — Web UI dimatikan.'); return null; }

      if (forceKey && sub === forceKey) {
        let sure;
        try {
          sure = await ask(`PAKSA hentikan proses PID ${ownerPid}${ownerCmd ? ` (${ownerCmd})` : ''} dan pakai port ${candidate}? [y/N] `);
        } catch { console.log('\n[WEB] Input ditutup — Web UI dimatikan.'); return null; }
        if (!yes(sure)) {
          console.log('[WEB] Paksa dibatalkan, pilih lagi.');
          continue;
        }
        console.log(`[WEB] Menghentikan PID ${ownerPid} di port ${candidate}…`);
        const result = await forceFreePort(candidate, ownerPid);
        if (result.freed) {
          console.log(`[WEB] Port ${candidate} bebas. Oke, memakai port ${candidate}. Buka: http://localhost:${candidate}`);
          return candidate;
        }
        console.log(`[WEB] GAGAL membebaskan port ${candidate} (proses PID ${ownerPid} tidak mau mati / tidak terdeteksi lagi). Pilih port lain.`);
        continue;
      }

      if (nextKey && sub === nextKey) {
        let sure;
        try { sure = await ask(`Pakai port bebas berikutnya ${nextFree} (http://localhost:${nextFree}) saja? [y/N] `); }
        catch { console.log('\n[WEB] Input ditutup — Web UI dimatikan.'); return null; }
        if (yes(sure)) {
          console.log(`[WEB] Oke, memakai port ${nextFree}. Buka: http://localhost:${nextFree}`);
          return nextFree;
        }
        console.log('[WEB] Dibatalkan, pilih lagi.');
        continue;
      }

      if (sub === cancelKey || sub === '') {
        console.log('[WEB] Dibatalkan, pilih lagi.');
        continue;
      }
      console.log('[WEB] Pilihan tidak dikenal.');
      continue;
    }

    console.log(`Status: port ${candidate} tersedia.`);
    let sure;
    try { sure = await ask('Apakah kamu yakin? [y/N] '); }
    catch { console.log('\n[WEB] Input ditutup — Web UI dimatikan.'); return null; }
    if (yes(sure)) {
      console.log(`[WEB] Oke, memakai port ${candidate}.`);
      return candidate;
    }
    console.log('[WEB] Dibatalkan, pilih lagi.');
  }
}

// ======================================================
// Kunci satu-instance: dua proses yang memakai auth_info/
// yang sama akan saling menendang sesi WhatsApp
// (connect -> terputus -> reconnect loop tanpa akhir).
// Jadi hanya satu instance yang boleh jalan; instance kedua
// ditolak dengan pesan jelas, bukan diam-diam fallback port.
// Lock tersimpan di .wa-instance.lock berisi PID pemilik;
// kalau PID-nya sudah mati, lock dianggap basi dan diambil alih.
// ======================================================
export function acquireInstanceLock(root, port = null) {
  const lockPath = path.join(root, '.wa-instance.lock');
  const myPid = process.pid;
  const payload = () => JSON.stringify({ pid: myPid, port, startedAt: new Date().toISOString() });

  try {
    const fd = fs.openSync(lockPath, 'wx');
    fs.writeSync(fd, payload());
    fs.closeSync(fd);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let existing = null;
    try { existing = JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch {}
    const pid = existing?.pid;
    let alive = false;
    if (pid && pid !== myPid) {
      try { process.kill(pid, 0); alive = true; }
      catch (e) { alive = e.code === 'EPERM'; }
    }
    if (alive) {
      const err = new Error(`WA HD Story sudah jalan di proses lain (PID ${pid}).`);
      err.code = 'INSTANCE_RUNNING';
      err.existingPid = pid;
      err.existingPort = existing?.port ?? null;
      throw err;
    }
    // Lock basi (proses pemilik sudah mati) — ambil alih.
    fs.writeFileSync(lockPath, payload());
  }

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      const cur = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (cur.pid === myPid) fs.unlinkSync(lockPath);
    } catch {}
  };
  process.on('exit', release);
  return { lockPath, release };
}

/**
 * deps:
 *  root, port, host,
 *  getStatus() -> {connected,user,qr,contacts,groups,recipients,syncingGroups}
 *  contacts: Map, groups: Map,
 *  getDisplayName(c), getNumber(jid),
 *  loadHistory() -> array,
 *  uploadFromFile({filePath,originalName,caption,type,groupJids}) -> {recipients, record?},
 *  deleteById(id) -> record/file yang dihapus,
 *  refreshGroups() -> {ok, groups?, error?}
 */
export function startWebServer(deps) {
  const ROOT = deps.root;
  const PORT = Number(deps.port || process.env.WEB_PORT || process.env.PORT || 3000);
  const HOST = deps.host || process.env.HOST || '127.0.0.1';
  const PUBLIC_DIR = path.join(ROOT, 'public');
  const UPLOAD_DIR = path.join(ROOT, 'temp_media', 'uploads');
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });

  const sseClients = new Set();
  function broadcast(type, data) {
    const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) { try { res.write(payload); } catch {} }
  }
  // --- Port: kalau port utama sibuk (instance lama belum mati),
  // otomatis turun ke port berikutnya (3000 -> 3001 -> ... -> 3009)
  // supaya tidak nabrak / EADDRINUSE. URL final selalu dicetak.
  let shuttingDown = false;
  let listenAttempts = 0;
  const MAX_PORT_TRIES = 10;

  const handle = {
    server: null,
    port: PORT,
    requestedPort: PORT,
    host: HOST,
    url: `http://localhost:${PORT}`,
    // Teruskan baris log milik pemanggil ke panel Log di UI.
    log(msg) { broadcast('log', { line: String(msg) }); },
    // Panggil setiap status WA berubah (connect/qr/disconnect).
    notifyStatus() { try { broadcast('status', deps.getStatus()); } catch {} },
    close() {
      shuttingDown = true;
      for (const res of sseClients) { try { res.end(); } catch {} }
      sseClients.clear();
      if (!handle.server) return Promise.resolve();
      // Tutup koneksi idle (keep-alive browser) supaya close tidak menggantung.
      try { handle.server.closeIdleConnections?.(); } catch {}
      return new Promise(resolve => {
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        try { handle.server.close(finish); } catch { finish(); }
        setTimeout(finish, 1500); // jaring pengaman: jangan gantung selamanya
      });
    }
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;
    try {
      // --- UI statis ---
      if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(fs.readFileSync(path.join(PUBLIC_DIR, 'index.html')));
      }

      // --- SSE ---
      if (pathname === '/api/events' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        res.write(`event: status\ndata: ${JSON.stringify(deps.getStatus())}\n\n`);
        sseClients.add(res);
        const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
        req.on('close', () => { clearInterval(ping); sseClients.delete(res); });
        return;
      }

      // --- API ---
      if (pathname === '/api/status') return sendJSON(res, 200, deps.getStatus());

      if (pathname === '/api/groups') {
        const list = [...deps.groups.values()].map(g => ({ id: g.id, subject: g.subject, size: g.size }));
        list.sort((a, b) => String(a.subject).localeCompare(String(b.subject)));
        return sendJSON(res, 200, { groups: list, total: list.length });
      }

      if (pathname === '/api/contacts') {
        const q = (url.searchParams.get('q') || '').toLowerCase();
        const limit = Math.min(2000, Number(url.searchParams.get('limit') || 500));
        const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
        let list = [...deps.contacts.values()];
        if (q) list = list.filter(c => c.jid.includes(q) || deps.getDisplayName(c).toLowerCase().includes(q));
        return sendJSON(res, 200, {
          total: list.length,
          all: deps.contacts.size,
          offset,
          contacts: list.slice(offset, offset + limit).map(c => ({ jid: c.jid, name: deps.getDisplayName(c), number: deps.getNumber(c.jid), notify: c.notify || '', sources: c.sources || [] }))
        });
      }

      // Daftar penerima story (= menu CLI 12)
      if (pathname === '/api/recipients') {
        const q = (url.searchParams.get('q') || '').toLowerCase();
        const limit = Math.min(2000, Number(url.searchParams.get('limit') || 500));
        const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
        const jids = typeof deps.getRecipients === 'function' ? deps.getRecipients() : [];
        let list = jids.map(jid => {
          const c = deps.contacts.get(jid);
          return { jid, name: deps.getDisplayName({ ...c, jid }), number: deps.getNumber(jid) };
        });
        if (q) list = list.filter(r => r.jid.includes(q) || r.name.toLowerCase().includes(q) || r.number.includes(q));
        return sendJSON(res, 200, { total: list.length, offset, recipients: list.slice(offset, offset + limit) });
      }

      // Group Explorer (= menu CLI 09): detail dari cache, atau refresh ke WA
      if (pathname.startsWith('/api/groups/')) {
        const gid = decodeURIComponent(pathname.slice('/api/groups/'.length));
        const isRefresh = pathname.endsWith('/refresh');
        const groupId = isRefresh ? gid.replace(/\/refresh$/, '') : gid;
        try {
          let group = null;
          if (typeof deps.getGroupDetail === 'function') group = await deps.getGroupDetail(groupId, isRefresh);
          else if (!isRefresh) group = deps.groups.get(groupId) || null;
          else return sendJSON(res, 501, { ok: false, error: 'Refresh grup tidak tersedia di mode ini.' });
          if (!group) return sendJSON(res, 404, { ok: false, error: 'Grup tidak ditemukan.' });
          handle.log(`Group Explorer: ${group.subject} (${group.size || group.participants?.length || 0} anggota)`);
          return sendJSON(res, 200, { ok: true, group });
        } catch (error) {
          return sendJSON(res, 500, { ok: false, error: error.message });
        }
      }

      if (pathname === '/api/history' && req.method === 'GET') {
        // Entry lama (upload.js) belum punya `id` — synthesise dari timestamp.
        const history = deps.loadHistory().map(h => ({ ...h, id: h.id || String(h.timestamp) })).reverse();
        return sendJSON(res, 200, { history });
      }

      if (pathname === '/api/sync-groups' && req.method === 'POST') {
        const result = await deps.refreshGroups();
        return sendJSON(res, result?.ok === false ? 400 : 200, result || { ok: true });
      }

      // Refresh database kontak (= menu CLI 16)
      if (pathname === '/api/refresh-database' && req.method === 'POST') {
        if (typeof deps.refreshDatabase !== 'function') {
          return sendJSON(res, 501, { ok: false, error: 'Refresh database tidak tersedia di mode ini.' });
        }
        try {
          const result = await deps.refreshDatabase();
          handle.notifyStatus();
          return sendJSON(res, 200, result || { ok: true });
        } catch (error) {
          return sendJSON(res, 500, { ok: false, error: error.message });
        }
      }

      // ---- Export CSV (download langsung di browser) ----
      // Menu CLI 07/10/11/14/15 + export per-grup dari Group Explorer (09).
      if (pathname.startsWith('/api/export/') && req.method === 'GET') {
        const kind = pathname.slice('/api/export/'.length);
        const contactsList = [...deps.contacts.values()];
        const groupsList = [...deps.groups.values()].sort((a, b) => String(a.subject).localeCompare(String(b.subject)));
        const recipientJids = typeof deps.getRecipients === 'function' ? deps.getRecipients() : [];

        if (kind === 'contacts.csv') {
          return sendCSV(res, 'contacts.csv',
            ['Nama', 'Notify', 'JID', 'Nomor', 'Sumber', 'Pertama Ditemukan', 'Terakhir Terlihat'],
            contactsList.map(c => [c.name || '', c.notify || '', c.jid, deps.getNumber(c.jid), (c.sources || []).join('; '), c.firstSeen || '', c.lastSeen || '']));
        }
        if (kind === 'recipients.csv') {
          return sendCSV(res, 'status_recipients.csv', ['Nama', 'JID', 'Nomor'],
            recipientJids.map(jid => [deps.getDisplayName({ ...deps.contacts.get(jid), jid }), jid, deps.getNumber(jid)]));
        }
        if (kind === 'groups.csv') {
          return sendCSV(res, 'groups.csv', ['Nama Grup', 'ID Grup', 'Owner', 'Dibuat', 'Jumlah Anggota', 'Deskripsi'],
            groupsList.map(g => [g.subject, g.id, g.owner || '', g.creation || '', g.size ?? (g.participants || []).length, g.desc || '']));
        }
        if (kind === 'all-group-members.csv') {
          const rows = [];
          for (const g of groupsList) for (const m of g.participants || []) {
            rows.push([g.subject, g.id, m.name || '', m.jid || '', m.number || '', m.role || 'member']);
          }
          return sendCSV(res, 'all_group_members.csv', ['Nama Grup', 'ID Grup', 'Nama Anggota', 'JID', 'Nomor', 'Role'], rows);
        }
        if (kind === 'history.csv') {
          return sendCSV(res, 'story_history.csv', ['Tanggal', 'Jenis', 'File', 'Caption', 'ID'],
            deps.loadHistory().map(h => [h.date || '', h.type || '', h.file || '', h.caption || '', h.id || String(h.timestamp || '')]));
        }
        if (kind === 'group-members.csv' || kind === 'group-info.csv') {
          const gid = url.searchParams.get('group') || '';
          const g = deps.groups.get(gid);
          if (!g) return sendJSON(res, 404, { ok: false, error: 'Grup tidak ditemukan. Sinkronisasi grup dulu.' });
          const safeName = String(g.subject || 'grup').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').slice(0, 60);
          if (kind === 'group-info.csv') {
            return sendCSV(res, `${safeName}_group_info.csv`, ['Nama Grup', 'ID Grup', 'Owner', 'Dibuat', 'Jumlah Anggota', 'Deskripsi'],
              [[g.subject, g.id, g.owner || '', g.creation || '', g.size ?? (g.participants || []).length, g.desc || '']]);
          }
          return sendCSV(res, `${safeName}_members.csv`, ['Nama', 'JID', 'Nomor', 'Role'],
            (g.participants || []).map(m => [m.name || '', m.jid || '', m.number || '', m.role || 'member']));
        }
        return sendJSON(res, 404, { ok: false, error: `Export tidak dikenal: ${kind}` });
      }

      if (pathname === '/api/delete' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req) || '{}');
        if (!body.id) return sendJSON(res, 400, { ok: false, error: 'Field id wajib.' });
        const deleted = await deps.deleteById(body.id);
        return sendJSON(res, 200, { ok: true, deleted: deleted?.file || deleted });
      }

      // Upload: body = file mentah, header x-filename/x-filetype/x-story-type/x-caption/x-group-jids
      if (pathname === '/api/upload' && req.method === 'POST') {
        const st = deps.getStatus();
        if (!st.connected) return sendJSON(res, 409, { ok: false, error: 'WhatsApp belum terhubung. Scan QR dulu.' });
        const filename = safeFilename(decodeURIComponent(req.headers['x-filename'] || 'file'));
        const mime = String(req.headers['x-filetype'] || '');
        let caption = '';
        try { caption = decodeURIComponent(req.headers['x-caption'] || ''); } catch { caption = String(req.headers['x-caption'] || ''); }
        let groupJids = [];
        try { groupJids = JSON.parse(decodeURIComponent(req.headers['x-group-jids'] || '[]')); } catch {}
        const ext = path.extname(filename).toLowerCase();
        let type = String(req.headers['x-story-type'] || '').toUpperCase();
        if (type !== 'GAMBAR' && type !== 'VIDEO') {
          type = (mime.startsWith('video/') || ['.mp4', '.mov', '.mkv', '.webm', '.m4v'].includes(ext)) ? 'VIDEO' : 'GAMBAR';
        }
        if (type === 'GAMBAR' && !MIME_GAMBAR[ext] && !mime.startsWith('image/')) {
          return sendJSON(res, 400, { ok: false, error: 'Format gambar harus JPG, JPEG, PNG, atau WEBP.' });
        }

        const dest = path.join(UPLOAD_DIR, `${Date.now()}-${filename}`);
        await new Promise((resolve, reject) => {
          const ws = fs.createWriteStream(dest);
          req.pipe(ws);
          ws.on('finish', resolve); ws.on('error', reject); req.on('error', reject);
        });
        if (!fs.statSync(dest).size) { fs.unlinkSync(dest); return sendJSON(res, 400, { ok: false, error: 'File kosong.' }); }

        try {
          const result = await deps.uploadFromFile({ filePath: dest, originalName: filename, caption, type, groupJids });
          try { fs.unlinkSync(dest); } catch {}
          handle.notifyStatus();
          return sendJSON(res, 200, { ok: true, type, file: filename, recipients: result?.recipients ?? 0, record: result?.record || null });
        } catch (error) {
          try { fs.unlinkSync(dest); } catch {}
          handle.log(`UPLOAD GAGAL: ${error.message}`);
          return sendJSON(res, 500, { ok: false, error: error.message });
        }
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('404 Not Found');
    } catch (error) {
      console.error(error);
      if (!res.headersSent) sendJSON(res, 500, { ok: false, error: error.message });
      else res.end();
    }
  });

  handle.server = server;
  let listeningAnnounced = false;
  function tryListen(port) {
    if (shuttingDown) return;
    server.listen(port, HOST, () => {
      if (listeningAnnounced) return;
      listeningAnnounced = true;
      const actualPort = server.address()?.port || port;
      handle.port = actualPort;
      handle.url = `http://localhost:${actualPort}`;
      if (actualPort !== PORT) {
        console.log(`[WEB] PERHATIAN: Port ${PORT} sibuk, Web UI pindah ke port ${actualPort}.`);
        console.log(`[WEB] Buka URL yang benar: ${handle.url} — JANGAN pakai localhost:${PORT} untuk instance ini.`);
        try { deps.onPortFallback?.(handle.url, actualPort); } catch {}
      }
      console.log(`[WEB] UI jalan di http://${HOST}:${actualPort}  (buka: ${handle.url})`);
    });
  }
  server.on('error', error => {
    if (shuttingDown) return;
    if (error.code === 'EADDRINUSE' && listenAttempts < MAX_PORT_TRIES - 1) {
      listenAttempts++;
      const nextPort = PORT + listenAttempts;
      console.error(`[WEB] Port ${handle.port} sudah dipakai (instance lama belum mati?). Mencoba port ${nextPort}…`);
      setTimeout(() => tryListen(nextPort), 150);
    } else if (error.code === 'EADDRINUSE') {
      console.error(`[WEB] Port ${PORT}-${PORT + MAX_PORT_TRIES - 1} semuanya sibuk. Tutup instance WA HD Story lama, lalu jalankan lagi.`);
    } else {
      console.error('[WEB ERROR]', error.message);
    }
  });
  tryListen(PORT);
  return handle;
}
