/* sync.js – penggabungan dokumen container (v2) untuk kerja banyak orang.
 * Murni JS tanpa dependensi. Browser: global CatlSync. Node: module.exports.
 *
 * Prinsip:
 *  - merge(local, remote) TIDAK mengubah input (disalin dulu), hasil deterministik,
 *    komutatif untuk isi data (merge(a,b) dan merge(b,a) sama), idempoten
 *    (merge(a, merge(a,b)) == merge(a,b)).
 *  - Hapus = tombstone (uid masuk `deleted`) dan selalu menang atas tambah ulang.
 *  - Baris sama (uid sama) -> versi dengan `mt` (atau `at`) terbaru menang.
 *  - Label dobel lintas perangkat (ID barcode sama) -> yang difoto paling awal dipertahankan,
 *    field kosongnya diisi dari duplikat, duplikat masuk `deleted`.
 *  - Info container per field: nilai dengan waktu ubah (`infoT`) terbaru menang.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CatlSync = api;
})(typeof self !== 'undefined' ? self : (typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this)), function () {
  'use strict';

  const F5 = ['id', 'batch', 'pn', 'supp', 'date'];                       // 5 field label
  const INFO_KEYS = ['date', 'bl', 'veh', 'loc', 'gudang', 'barang', 'addr', 'pallets', 'qty'];
  const LISTS = ['labels', 'tally', 'pod'];
  const CHECK_FLAGS = { cek: 1, beda: 1, dobel: 1 };                       // 'koreksi' hanya info, bukan perlu dicek

  // ---------- util ----------
  const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
  const arr = (x) => (Array.isArray(x) ? x : []);
  const num = (x) => { const n = Number(x); return isFinite(n) ? n : 0; };
  const isEmpty = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
  const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));

  // JSON dengan kunci terurut -> pembanding stabil (tidak tergantung urutan kunci)
  function stable(x) {
    if (Array.isArray(x)) return '[' + x.map(stable).join(',') + ']';
    if (isObj(x)) return '{' + Object.keys(x).sort().filter(k => x[k] !== undefined).map(k => JSON.stringify(k) + ':' + stable(x[k])).join(',') + '}';
    return JSON.stringify(x === undefined ? null : x);
  }
  const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  // hash ringan (FNV-1a) untuk uid pengganti bila item lama tidak punya uid
  function hash(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(36);
  }

  const itemTime = (it) => Math.max(num(it && it.mt), num(it && it.at));

  // jumlah field terisi (untuk tie-break: versi yang lebih lengkap menang)
  function filledCount(it) {
    let n = 0;
    const d = it && it.base && isObj(it.base.data) ? it.base.data : {};
    for (const f of F5) if (!isEmpty(d[f])) n++;
    for (const k of ['file', 'thumb', 'exp', 'note']) if (!isEmpty(it && it[k])) n++;
    return n;
  }

  // rapikan satu item daftar (tidak membuang data yang tidak dikenal)
  function normItem(it, kind) {
    const o = isObj(it) ? clone(it) : {};
    if (isEmpty(o.uid)) { const c = clone(o); o.uid = 'h' + hash(kind + stable(c)); }
    o.uid = String(o.uid);
    o.at = num(o.at);
    if (kind === 'labels') {
      if (!isObj(o.base)) o.base = {};
      for (const k of ['data', 'src', 'conf', 'cap']) if (!isObj(o.base[k])) o.base[k] = {};
      if (typeof o.base.idWarn !== 'string') o.base.idWarn = o.base.idWarn ? String(o.base.idWarn) : '';
    }
    return o;
  }

  // isi field kosong `dst` dari `src` (label): base.data (+src/conf/cap), tampilan data, file/thumb/exp/note
  function fillLabel(dst, src) {
    let changed = false;
    const bd = dst.base.data, sd = (src.base && src.base.data) || {};
    for (const f of F5) {
      if (isEmpty(bd[f]) && !isEmpty(sd[f])) {
        bd[f] = sd[f]; changed = true;
        for (const k of ['src', 'conf', 'cap']) {
          const s = src.base && src.base[k];
          if (isObj(s) && s[f] !== undefined) dst.base[k][f] = clone(s[f]); else delete dst.base[k][f];
        }
        // data tampilan (hasil refine) ikut diisi supaya tidak basi
        if (isObj(dst.data) && isEmpty(dst.data[f])) {
          dst.data[f] = isObj(src.data) && !isEmpty(src.data[f]) ? src.data[f] : sd[f];
          if (isObj(dst.src)) dst.src[f] = isObj(src.src) && src.src[f] !== undefined ? src.src[f] : (src.base.src || {})[f];
          if (isObj(dst.conf)) dst.conf[f] = isObj(src.conf) && src.conf[f] !== undefined ? src.conf[f] : (src.base.conf || {})[f];
        }
      }
    }
    for (const k of ['file', 'thumb', 'exp', 'note']) {
      if (isEmpty(dst[k]) && !isEmpty(src[k])) { dst[k] = src[k]; changed = true; }
    }
    return changed;
  }

  // urutan versi: terbaru (mt/at) dulu, lalu yang lebih lengkap, lalu pembanding stabil
  function cmpVersion(a, b) {
    const t = itemTime(b) - itemTime(a);
    if (t) return t;
    const f = filledCount(b) - filledCount(a);
    if (f) return f;
    return cmpStr(stable(b), stable(a));
  }

  // gabung satu daftar (labels/tally/pod) per uid
  function mergeList(la, lb, kind, dead) {
    const map = new Map();
    for (const raw of arr(la).concat(arr(lb))) {
      const it = normItem(raw, kind);
      if (dead.has(it.uid)) continue;
      if (!map.has(it.uid)) map.set(it.uid, []);
      map.get(it.uid).push(it);
    }
    const out = [];
    for (const vers of map.values()) {
      if (vers.length > 1) vers.sort(cmpVersion);
      const w = vers[0];
      for (const k of ['file', 'thumb']) {
        if (!isEmpty(w[k])) continue;
        const o = vers.find(v => !isEmpty(v[k]));
        if (o) w[k] = o[k];
      }
      out.push(w);
    }
    return sortByAt(out);
  }

  function sortByAt(list) {
    return list.sort((a, b) => (num(a.at) - num(b.at)) || cmpStr(a.uid, b.uid));
  }

  /* dedupeById(doc): label ber-ID barcode sama (base.src.id === 'barcode', uid berbeda)
   * -> pertahankan yang `at` paling awal, isi field kosongnya dari yang lain (urut at),
   *    uid lain masuk doc.deleted. ID hasil teks/manual TIDAK digabung otomatis.
   * Mengubah doc yang diberikan dan mengembalikannya. */
  function dedupeById(doc) {
    if (!isObj(doc)) return doc;
    const labels = arr(doc.labels);
    const dead = new Set(arr(doc.deleted).map(String));
    const groups = new Map();
    for (const l of labels) {
      if (!isObj(l) || !isObj(l.base) || !isObj(l.base.data) || !isObj(l.base.src)) continue;
      if (l.base.src.id !== 'barcode') continue;
      const id = String(l.base.data.id == null ? '' : l.base.data.id).trim().toUpperCase();
      if (!id || dead.has(String(l.uid))) continue;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(l);
    }
    let any = false;
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      any = true;
      g.sort((a, b) => (num(a.at) - num(b.at)) || cmpStr(String(a.uid), String(b.uid)));
      const keep = g[0];
      let mt = itemTime(keep);
      for (let i = 1; i < g.length; i++) {
        fillLabel(keep, g[i]);
        mt = Math.max(mt, itemTime(g[i]));
        dead.add(String(g[i].uid));
      }
      if (mt > itemTime(keep)) keep.mt = mt;   // baris gabungan setidaknya sebaru semua duplikatnya
    }
    if (any) {
      doc.labels = labels.filter(l => !(isObj(l) && dead.has(String(l.uid))));
      doc.deleted = Array.from(dead).sort();
    }
    return doc;
  }

  // gabung info per field (infoT terbaru menang)
  function mergeInfo(a, b) {
    const ia = isObj(a.info) ? a.info : {}, ib = isObj(b.info) ? b.info : {};
    const ta = isObj(a.infoT) ? a.infoT : {}, tb = isObj(b.infoT) ? b.infoT : {};
    const keys = new Set([...Object.keys(ia), ...Object.keys(ib), ...Object.keys(ta), ...Object.keys(tb)]);
    const info = {}, infoT = {};
    for (const k of Array.from(keys).sort()) {
      const hasA = Object.prototype.hasOwnProperty.call(ia, k), hasB = Object.prototype.hasOwnProperty.call(ib, k);
      const tA = num(ta[k]), tB = num(tb[k]);
      const vA = hasA ? ia[k] : undefined, vB = hasB ? ib[k] : undefined;
      let v;
      if (tA !== tB) v = tA > tB ? (hasA ? vA : vB) : (hasB ? vB : vA);
      else if (!hasA || !hasB) v = hasA ? vA : vB;
      else if (stable(vA) === stable(vB)) v = vA;
      else if (isEmpty(vA) !== isEmpty(vB)) v = isEmpty(vA) ? vB : vA;   // seri: yang terisi menang
      else v = stable(vA) > stable(vB) ? vA : vB;                         // seri: deterministik
      if (v !== undefined) info[k] = clone(v);
      if (Object.prototype.hasOwnProperty.call(ta, k) || Object.prototype.hasOwnProperty.call(tb, k)) infoT[k] = Math.max(tA, tB);
    }
    return { info, infoT };
  }

  // pilih nilai dari beberapa dokumen: updatedAt terbesar menang; seri -> terisi, lalu pembanding stabil.
  // Bersifat "max" (simetris & idempoten). get(doc) -> undefined bila tidak ada.
  function pickByDoc(docs, get) {
    let best, bt = -Infinity, bs = '', be = true, found = false;
    for (const d of docs) {
      const v = get(d);
      if (v === undefined) continue;
      const t = num(d.updatedAt), e = isEmpty(v), s = stable(v);
      if (!found || t > bt || (t === bt && (be && !e || (be === e && s > bs)))) { best = v; bt = t; be = e; bs = s; found = true; }
    }
    return best;
  }

  const KNOWN = new Set(['v', 'cont', 'rev', 'updatedAt', 'updatedBy', 'info', 'infoT', 'labels', 'tally', 'pod', 'deleted', 'summary']);

  /* merge(local, remote) -> dokumen baru hasil gabungan (input tidak diubah). */
  function merge(local, remote) {
    const a = isObj(local) ? local : {}, b = isObj(remote) ? remote : {};
    const out = {};
    // kunci tambahan yang tidak dikenal: dari dokumen yang lebih baru (per kunci)
    const extra = new Set(Object.keys(a).concat(Object.keys(b)).filter(k => !KNOWN.has(k)));
    for (const k of Array.from(extra).sort()) {
      const v = pickByDoc([a, b], d => (Object.prototype.hasOwnProperty.call(d, k) ? d[k] : undefined));
      if (v !== undefined) out[k] = clone(v);
    }
    out.v = 2;
    const ca = isEmpty(a.cont) ? '' : String(a.cont).trim().toUpperCase();
    const cb = isEmpty(b.cont) ? '' : String(b.cont).trim().toUpperCase();
    out.cont = !ca ? cb : !cb ? ca : (ca <= cb ? ca : cb);
    out.rev = Math.max(num(a.rev), num(b.rev));
    out.updatedAt = Math.max(num(a.updatedAt), num(b.updatedAt));
    const by = pickByDoc([a, b], d => (isEmpty(d.updatedBy) ? '' : String(d.updatedBy)));
    out.updatedBy = by === undefined ? '' : by;
    const mi = mergeInfo(a, b);
    out.info = mi.info; out.infoT = mi.infoT;

    const dead = new Set(arr(a.deleted).concat(arr(b.deleted)).filter(x => !isEmpty(x)).map(String));
    for (const k of LISTS) out[k] = mergeList(a[k], b[k], k, dead);
    out.deleted = Array.from(dead).sort();
    dedupeById(out);
    out.labels = sortByAt(out.labels);
    out.summary = summarize(out);
    return out;
  }

  /* summarize(doc) -> ringkasan untuk daftar container (summary.json). */
  function summarize(doc) {
    const d = isObj(doc) ? doc : {};
    const info = isObj(d.info) ? d.info : {};
    const dead = new Set(arr(d.deleted).map(String));
    const live = (l) => arr(l).filter(x => isObj(x) && !dead.has(String(x.uid)));
    const labels = live(d.labels);
    let empty = 0, check = 0;
    for (const l of labels) {
      const shown = isObj(l.data) && Object.keys(l.data).length ? l.data : (l.base && isObj(l.base.data) ? l.base.data : {});
      for (const f of F5) if (isEmpty(shown[f])) empty++;
      if (isObj(l.flag) && Object.keys(l.flag).some(f => CHECK_FLAGS[l.flag[f]])) check++;
    }
    const pallets = parseInt(String(info.pallets == null ? '' : info.pallets).replace(/[^\d]/g, ''), 10) || 0;
    return {
      cont: isEmpty(d.cont) ? '' : String(d.cont),
      date: isEmpty(info.date) ? '' : String(info.date),
      labels: labels.length,
      target: Math.max(pallets, labels.length),
      tally: live(d.tally).length,
      pod: live(d.pod).length,
      empty,
      check,
      updatedAt: num(d.updatedAt),
      updatedBy: isEmpty(d.updatedBy) ? '' : String(d.updatedBy),
      rev: num(d.rev),
    };
  }

  /* newDoc(cont, by, now?) -> dokumen v2 kosong. */
  function newDoc(cont, by, now) {
    const info = {};
    for (const k of INFO_KEYS) info[k] = '';
    const doc = {
      v: 2,
      cont: isEmpty(cont) ? '' : String(cont).trim().toUpperCase(),
      rev: 0,
      updatedAt: now == null ? Date.now() : num(now),
      updatedBy: isEmpty(by) ? '' : String(by),
      info, infoT: {},
      tally: [], pod: [], labels: [], deleted: [],
    };
    doc.summary = summarize(doc);
    return doc;
  }

  /* touchInfo(doc, field, value, now?) -> set info[field] + infoT[field] (mengubah doc).
   * Waktu dijamin naik dari nilai sebelumnya supaya isian terakhir di perangkat ini
   * tetap menang walau jam HP lain lebih maju. */
  function touchInfo(doc, field, value, now) {
    if (!isObj(doc) || isEmpty(field)) return doc;
    if (!isObj(doc.info)) doc.info = {};
    if (!isObj(doc.infoT)) doc.infoT = {};
    const t = now == null ? Date.now() : num(now);
    doc.info[field] = value == null ? '' : String(value);
    doc.infoT[field] = Math.max(t, num(doc.infoT[field]) + 1);
    return doc;
  }

  return { merge, summarize, newDoc, touchInfo, dedupeById, stable, F5, INFO_KEYS };
});


/**
 * Penghubung Google Drive untuk aplikasi "Scan Label CATL".
 * Dipasang sebagai Web App (Execute as: Me, Who has access: Anyone) di akun Google pemilik Drive.
 * Semua data disimpan di folder "GAP_WAREHOUSE" di Google Drive pemilik:
 *   GAP_WAREHOUSE/
 *     index.json                 ringkasan semua container (untuk daftar di aplikasi)
 *     REKAP_GABUNGAN.xlsx        Excel gabungan terakhir (dari tombol Unduh Excel)
 *     <NO CONTAINER>/
 *        data.json               data container (label, tally, POD, info) – digabung dari semua HP
 *        TALLY_SHEET_*.jpg, POD_*.jpg, LABEL_*.jpg
 *        REKAP_BARANG.xlsx
 * Penggabungan memakai CatlSync (file Sync.gs = sync.js aplikasi) di bawah kunci (LockService),
 * jadi beberapa HP bisa menyimpan bersamaan tanpa saling menimpa.
 * Keamanan: setiap permintaan wajib membawa kode akses (Script Property ACCESS_KEY, dibuat oleh setup()).
 */
var ROOT_NAME = 'GAP_WAREHOUSE';
var CONT_RE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
var FILE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,100}\.(jpg|jpeg|png|webp|xlsx)$/;
var MAX_B64 = 30 * 1024 * 1024;   // ±22 MB berkas
var REQ_INFO = ['date', 'veh', 'bl', 'loc', 'addr'];   // sama dengan REQ di app.js

/** Jalankan SEKALI dari editor (pilih fungsi setup lalu Run): membuat folder & kode akses. */
function setup() {
  var p = PropertiesService.getScriptProperties();
  if (!p.getProperty('ACCESS_KEY')) p.setProperty('ACCESS_KEY', randomKey_());
  var root = rootFolder_();
  Logger.log('Folder: ' + root.getUrl());
  Logger.log('KODE AKSES: ' + p.getProperty('ACCESS_KEY'));
  return p.getProperty('ACCESS_KEY');
}
function randomKey_() {
  var c = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', s = '';
  for (var i = 0; i < 10; i++) s += c.charAt(Math.floor(Math.random() * c.length));
  return s;
}

function doGet(e) {
  return json_({ ok: true, app: 'catl-scan-drive', note: 'Penghubung aktif. Gunakan dari aplikasi Scan Label CATL.' });
}

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'permintaan tidak valid' }); }
  var key = PropertiesService.getScriptProperties().getProperty('ACCESS_KEY');
  if (!key || String(req.key || '').toUpperCase() !== key) return json_({ ok: false, error: 'kode akses salah', auth: false });
  try {
    switch (req.action) {
      case 'ping': return json_({ ok: true, app: 'catl-scan-drive', root: rootFolder_().getUrl() });
      case 'list': return json_({ ok: true, items: listIndex_() });
      case 'get': return json_(getDoc_(req.cont));
      case 'save': return json_(saveDoc_(req.doc));
      case 'upload': return json_(upload_(checkCont_(req.cont), req.name, req.b64, req.mime, false));
      case 'putfile': return json_(upload_(req.cont || '', req.name, req.b64, req.mime, true));
      case 'photo': return json_(photo_(req.cont, req.name));
      default: return json_({ ok: false, error: 'aksi tidak dikenal' });
    }
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

// ------------------------------------------------------------------ folder & berkas
function rootFolder_() {
  var p = PropertiesService.getScriptProperties(), id = p.getProperty('ROOT_ID');
  if (id) { try { var f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) { /* dibuat ulang */ } }
  var root = firstLive_(DriveApp.getFoldersByName(ROOT_NAME)) || DriveApp.createFolder(ROOT_NAME);
  p.setProperty('ROOT_ID', root.getId());
  return root;
}
function checkCont_(cont) {
  cont = String(cont || '').toUpperCase();
  if (!CONT_RE.test(cont)) throw new Error('nomor container tidak sah');
  return cont;
}
// ID folder/berkas disimpan di cache (bukan Script Properties yang dibatasi 500 KB -> penuh setelah ribuan container)
function cacheGetLive_(key, getter) {
  var id = CacheService.getScriptCache().get(key);
  if (id) { try { var x = getter(id); if (!x.isTrashed()) return x; } catch (e) { /* cari lagi */ } }
  return null;
}
function cachePut_(key, id) { try { CacheService.getScriptCache().put(key, id, 21600); } catch (e) { /* */ } }
function contFolder_(cont, create) {
  var k = 'F_' + cont;
  var cached = cacheGetLive_(k, function (id) { return DriveApp.getFolderById(id); });
  if (cached) return cached;
  var root = rootFolder_();
  var folder = firstLive_(root.getFoldersByName(cont)) || (create ? root.createFolder(cont) : null);
  if (folder) cachePut_(k, folder.getId());
  return folder;
}
function firstLive_(it) {   // DriveApp search juga mengembalikan item di Sampah
  while (it.hasNext()) { var f = it.next(); if (!f.isTrashed()) return f; }
  return null;
}
function fileByName_(folder, name) { return firstLive_(folder.getFilesByName(name)); }
function jsonFile_(folder, name) {
  var k = 'J_' + folder.getId() + '_' + name;
  var f = cacheGetLive_(k, function (id) { return DriveApp.getFileById(id); }) || fileByName_(folder, name);
  if (f) cachePut_(k, f.getId());
  return f;
}
function readJson_(folder, name) {
  var f = jsonFile_(folder, name);
  if (!f) return null;
  try { return JSON.parse(f.getBlob().getDataAsString('UTF-8')); }
  catch (e) { f.setName(name.replace('.json', '_RUSAK_' + Date.now() + '.json')); return null; }   // berkas rusak disisihkan, tidak menghentikan simpan
}
function writeJson_(folder, name, obj) {
  var s = JSON.stringify(obj), f = jsonFile_(folder, name);
  if (f) f.setContent(s);
  else { f = folder.createFile(name, s, 'application/json'); cachePut_('J_' + folder.getId() + '_' + name, f.getId()); }
}

// ------------------------------------------------------------------ data container
function listIndex_() {
  var idx = readJson_(rootFolder_(), 'index.json') || {};
  var items = Object.keys(idx).map(function (k) { return idx[k]; });
  items.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
  return items;
}
function getDoc_(cont) {
  cont = checkCont_(cont);
  var folder = contFolder_(cont, false);
  var doc = folder ? readJson_(folder, 'data.json') : null;
  return doc ? { ok: true, doc: doc } : { ok: true, doc: null };
}
function saveDoc_(doc) {
  if (!doc || typeof doc !== 'object') throw new Error('data kosong');
  var cont = checkCont_(doc.cont);
  doc.cont = cont;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) throw new Error('server sibuk, dicoba lagi');
  try {
    var folder = contFolder_(cont, true);
    var cur = readJson_(folder, 'data.json');
    var merged = cur ? CatlSync.merge(doc, cur) : CatlSync.merge(doc, CatlSync.newDoc(cont, doc.updatedBy || ''));
    merged.cont = cont; merged.v = 2;
    merged.rev = (cur && cur.rev ? cur.rev : 0) + 1;
    merged.updatedAt = Date.now();
    merged.updatedBy = String(doc.updatedBy || (cur && cur.updatedBy) || '');
    var s = CatlSync.summarize(merged), cs = doc.summary || {};
    // nilai yang butuh pembaca label (cek/kosong data container) dihitung di HP
    s.check = typeof cs.check === 'number' ? cs.check : (s.check || 0);
    var inf = merged.info || {};
    s.missingInfo = REQ_INFO.filter(function (k) { return !String(inf[k] == null ? '' : inf[k]).trim(); }).length;
    s.rev = merged.rev; s.updatedAt = merged.updatedAt; s.updatedBy = merged.updatedBy; s.cont = cont;
    merged.summary = s;
    writeJson_(folder, 'data.json', merged);
    var root = rootFolder_(), idx = readJson_(root, 'index.json') || {};
    idx[cont] = s;
    writeJson_(root, 'index.json', idx);
    return { ok: true, rev: merged.rev, doc: merged };
  } finally {
    lock.releaseLock();
  }
}

// ------------------------------------------------------------------ foto & Excel
function upload_(cont, name, b64, mime, overwrite) {
  name = String(name || '');
  if (!FILE_RE.test(name)) throw new Error('nama file tidak sah');
  if (!b64 || b64.length > MAX_B64) throw new Error('ukuran file tidak sah');
  var bytes = Utilities.base64Decode(b64);
  var type = mime || (/\.xlsx$/i.test(name) ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'image/jpeg');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) throw new Error('server sibuk, dicoba lagi');
  try {
    var folder = cont ? contFolder_(checkCont_(cont), true) : rootFolder_();
    var existing = fileByName_(folder, name), finalName = name;
    if (existing) {
      if (overwrite) { existing.setTrashed(true); }
      else {
        var h = md5_(bytes), base = name.replace(/\.[^.]+$/, ''), ext = name.slice(base.length), k = 2, f = existing;
        for (;;) {   // kiriman ulang foto yang sama (nama asli atau _vN) -> tidak dibuat berkas baru
          if (f.getSize() === bytes.length && md5_(f.getBlob().getBytes()) === h) return { ok: true, name: f.getName(), note: 'sama' };
          f = fileByName_(folder, base + '_v' + k + ext);
          if (!f) break;
          k++;
        }
        finalName = base + '_v' + k + ext;   // foto lama TIDAK ditimpa
      }
    }
    folder.createFile(Utilities.newBlob(bytes, type, finalName));
    return { ok: true, name: finalName };
  } finally {
    lock.releaseLock();
  }
}
function md5_(bytes) { return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, bytes)); }
function photo_(cont, name) {
  var folder = contFolder_(checkCont_(cont), false);
  if (!folder || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,110}\.(jpg|jpeg|png|webp|xlsx)$/.test(String(name || ''))) return { ok: false, error: 'foto tidak ada' };
  var f = fileByName_(folder, name);
  if (!f) return { ok: false, error: 'foto tidak ada' };
  var b = f.getBlob();
  return { ok: true, mime: b.getContentType(), b64: Utilities.base64Encode(b.getBytes()) };
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
