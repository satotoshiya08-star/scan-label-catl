/* app.js — tampilan & alur aplikasi Scan Label CATL */
/* global CatlOCR, CatlExcel, qrcode */
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const F5 = ['id', 'batch', 'pn', 'supp', 'date'];
  const FNAME = { id: 'ID', batch: 'Batch Number', pn: 'Material P/N', supp: 'Supplier Batch', date: 'Production Date' };
  const PH = { id: 'ID – isi manual', batch: 'isi manual', pn: 'isi manual', supp: 'isi manual', date: 'yyyy.mm.dd' };
  const INFO_DEFAULT = { cntr: '', bl: '', veh: '', loc: '', date: '', time: '', qty: '1', pallets: '40', addr: '', gudang: '', barang: '' };
  const todayISO = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

  // ------------------------------------------------------------ data
  let S = { conts: [], active: null, next: 1 };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const cont = () => S.conts.find(c => c.id === S.active) || S.conts[0];
  function nextSeq(c) { if (!c.nextSeq) c.nextSeq = c.rows.reduce((m, r) => Math.max(m, r.seq || 0), 0) + 1; return c.nextSeq++; }
  function newCont() {
    const n = S.conts.length + 1;
    let name = 'Container ' + n, k = n;
    while (S.conts.some(c => c.name === name)) name = 'Container ' + (++k);
    const c = { id: uid(), name, info: Object.assign({}, INFO_DEFAULT, { date: todayISO() }), rows: [], docs: [], nextSeq: 1 };
    S.conts.push(c); S.active = c.id; return c;
  }

  // ------------------------------------------------------------ penyimpanan (IndexedDB)
  const DB = {
    db: null,
    open() {
      return new Promise((res) => {
        if (!('indexedDB' in window)) return res(null);
        const rq = indexedDB.open('catl-scan', 2);
        rq.onupgradeneeded = () => { const d = rq.result; for (const n of ['kv', 'photos', 'orig']) if (!d.objectStoreNames.contains(n)) d.createObjectStore(n); };
        rq.onblocked = () => { const b = document.querySelector('#engineErr'); if (b) { b.hidden = false; b.textContent = 'Aplikasi versi lama masih terbuka di tab/jendela lain. Tutup tab itu, lalu muat ulang halaman ini.'; } };
        rq.onsuccess = () => { this.db = rq.result; this.db.onversionchange = () => { this.db.close(); stale = true; const b = document.querySelector('#engineErr'); if (b) { b.hidden = false; b.textContent = 'Aplikasi diperbarui di tab lain – muat ulang halaman ini.'; } }; res(this.db); };
        rq.onerror = () => res(null);
      });
    },
    tx(store, mode, fn) {
      return new Promise((res, rej) => {
        if (!this.db) return res(null);
        const t = this.db.transaction(store, mode), st = t.objectStore(store), r = fn(st);
        t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
      });
    },
    get(store, k) { return this.tx(store, 'readonly', st => st.get(k)); },
    keys(store) { return this.tx(store, 'readonly', st => st.getAllKeys()); },
    put(store, k, v) { return this.tx(store, 'readwrite', st => st.put(v, k)); },
    del(store, k) { return this.tx(store, 'readwrite', st => st.delete(k)); },
    clear(store) { return this.tx(store, 'readwrite', st => st.clear()); },
  };
  let saveT = null, stale = false;
  const BC = ('BroadcastChannel' in window) ? new BroadcastChannel('catl-scan') : null;
  const TAB = Math.random().toString(36).slice(2);
  if (BC) BC.onmessage = (ev) => {
    if (ev.data && ev.data.tab !== TAB && ev.data.type === 'saved') {
      stale = true;
      const b = $('#engineErr'); b.hidden = false;
      b.textContent = 'Aplikasi juga dipakai di tab/jendela lain. Supaya data tidak saling menimpa, tab ini dikunci – tutup tab ini atau muat ulang (F5).';
    }
  };
  function save() {
    if (stale) return;
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      const clean = { conts: S.conts.map(c => ({ id: c.id, name: c.name, info: c.info, rows: c.rows.filter(r => !r.proc), docs: c.docs || [], sent: c.sent || null })), active: S.active, next: S.next };
      DB.put('kv', 'state', JSON.parse(JSON.stringify(clean))).then(() => { if (BC) BC.postMessage({ type: 'saved', tab: TAB }); })
        .catch(e => toast('Gagal menyimpan: ' + e.message));
    }, 250);
  }

  // ------------------------------------------------------------ pembaca (web worker)
  const W = { w: null, ready: false, wait: new Map(), n: 0 };
  function startWorker() {
    if (location.protocol === 'file:') { $('#fileWarn').hidden = false; W.broken = true; setEngine('bad', 'Tidak bisa jalan dari file'); return; }
    try { W.w = new Worker('worker.js'); } catch (e) { engineError('Browser tidak mendukung Web Worker: ' + e.message); return; }
    W.w.onmessage = (ev) => {
      const m = ev.data;
      if (m.type === 'ready') { W.ready = true; setEngine('ok', 'Pembaca siap'); pump(); }
      else if (m.type === 'error') engineError(m.message);
      else if (m.type === 'step') { const r = findRow(m.id); if (r) { r.step = m.step; paintProc(r); } }
      else if (m.type === 'result') { const cb = W.wait.get(m.id); if (cb) { W.wait.delete(m.id); cb(m); } }
    };
    W.w.onerror = (e) => engineError(e.message || 'Worker gagal dimuat');
    W.w.postMessage({ type: 'init' });
  }
  function engineError(msg) {
    W.broken = true; W.ready = false;
    setEngine('bad', 'Pembaca gagal');
    const b = $('#engineErr'); b.hidden = false;
    b.textContent = 'Pembaca label gagal dimuat: ' + msg + '. Tutup lalu buka lagi aplikasinya. Jika tetap gagal, pakai Chrome/Edge versi terbaru.';
    for (const [, cb] of W.wait) cb({ error: 'pembaca tidak siap' });
    W.wait.clear();
    pump();   // foto yang antri tetap dijadikan baris (isi manual)
  }
  function setEngine(cls, txt) { const e = $('#engine'); e.className = 'chip ' + cls; e.textContent = txt; }
  function readInWorker(id, img) {
    return new Promise((res) => {
      W.wait.set(id, res);
      W.w.postMessage({ type: 'read', id, buffer: img.data.buffer, width: img.width, height: img.height }, [img.data.buffer]);
    });
  }

  // ------------------------------------------------------------ gambar
  async function decode(file) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch (e) {
      return await new Promise((res, rej) => {
        const im = new Image(), u = URL.createObjectURL(file);
        im.onload = () => { res(im); setTimeout(() => URL.revokeObjectURL(u), 1000); };
        im.onerror = () => { URL.revokeObjectURL(u); rej(new Error('format gambar tidak didukung')); };
        im.src = u;
      });
    }
  }
  function canvasOf(src, w, h) {
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, w, h); return cv;
  }
  async function prepImage(file) {
    const bmp = await decode(file);
    const w = bmp.width || bmp.naturalWidth, h = bmp.height || bmp.naturalHeight;
    if (!w || !h) throw new Error('gambar kosong');
    const s = Math.min(1, 2000 / Math.max(w, h)), cw = Math.round(w * s), ch = Math.round(h * s);
    const cv = canvasOf(bmp, cw, ch);
    const img = cv.getContext('2d').getImageData(0, 0, cw, ch);
    const ps = Math.min(1, 1200 / Math.max(cw, ch));
    const pv = ps < 1 ? canvasOf(cv, Math.round(cw * ps), Math.round(ch * ps)) : cv;
    const preview = await new Promise(r => pv.toBlob(r, 'image/jpeg', 0.75));
    const ts = 120 / Math.max(cw, ch), th = canvasOf(cv, Math.max(1, Math.round(cw * ts)), Math.max(1, Math.round(ch * ts)));
    const thumb = th.toDataURL('image/jpeg', 0.7);
    if (bmp.close) bmp.close();
    return { img, preview, thumb };
  }

  // ------------------------------------------------------------ antrian
  const Q = [];  // {file, contId, rowId}
  let busy = false, done = 0, total = 0, times = [];
  function enqueue(files) {
    files = [...files].filter(f => f && (/^image\//.test(f.type) || /\.(jpe?g|png|webp|bmp|gif|heic|heif)$/i.test(f.name || '')));
    if (!files.length) return toast('Tidak ada file gambar.');
    const c = cont();
    for (const f of files) {
      const r = { id: uid(), seq: nextSeq(c), proc: true, step: 'antri', file: f.name || 'foto', base: { data: {}, src: {}, conf: {} }, data: {}, src: {}, conf: {}, flag: {}, orig: {} };
      c.rows.push(r);
      Q.push({ file: f, contId: c.id, rowId: r.id, scroll: files.length === 1 });
    }
    total += files.length;
    render(); pump();
  }
  async function pump() {
    if (busy || !(W.ready || W.broken) || !Q.length) { showQueue(); return; }
    busy = true; wake(true);
    while (Q.length) {
      const job = Q.shift(); showQueue();
      const c = S.conts.find(x => x.id === job.contId), row = c && c.rows.find(r => r.id === job.rowId);
      if (!row) { done++; continue; }
      const t0 = Date.now();
      try {
        row.step = 'menyiapkan foto'; paintProc(row);
        const p = await prepImage(job.file);
        row.thumb = p.thumb; row.photo = row.id;
        await DB.put('photos', row.id, p.preview).catch(() => {});
        if (UP.ok) await DB.put('orig', row.id, job.file).catch(() => {});   // foto asli untuk dikirim ke laptop
        paintProc(row);
        if (W.broken) throw new Error('pembaca tidak aktif');
        const m = await readInWorker(row.id, p.img);
        if (m.error) throw new Error(m.error);
        if (!c.rows.includes(row)) { DB.del('photos', row.id).catch(() => {}); DB.del('orig', row.id).catch(() => {}); continue; }   // baris sudah dihapus
        applyResult(c, row, m.result);
      } catch (e) {
        row.proc = false; row.note = 'Gagal dibaca (' + e.message + ') – isi manual atau foto ulang.'; row.warn = true;
        refineAll();
      }
      times.push(Date.now() - t0); done++;
      render(); save();
      if (job.scroll) { const el = document.querySelector(`.row[data-id="${row.id}"]`); if (el && !isTyping()) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
    }
    busy = false; wake(false); done = 0; total = 0; showQueue();
  }
  function showQueue() {
    const q = $('#queue');
    if (!total || (!busy && !Q.length)) { q.hidden = true; return; }
    q.hidden = false;
    const avg = times.length ? times.slice(-8).reduce((a, b) => a + b, 0) / Math.min(8, times.length) : 0;
    const left = Q.length + (busy ? 1 : 0);
    $('#qtext').innerHTML = ((W.ready || W.broken) ? '<span class="spin"></span>Membaca foto ' + Math.min(total, done + 1) + ' dari ' + total : 'Menunggu pembaca siap…') +
      (avg && left > 1 ? ' · sisa ±' + Math.ceil(avg * left / 1000) + ' detik' : '');
    $('#qbar').style.width = (100 * done / total) + '%';
  }
  let wl = null;
  async function wake(on) { try { if (on && 'wakeLock' in navigator && !wl) wl = await navigator.wakeLock.request('screen'); else if (!on && wl) { await wl.release(); wl = null; } } catch (e) { /* abaikan */ } }

  const reliableId = (base) => base && base.data.id && (base.src.id === 'barcode' || base.src.id === 'manual');
  function applyResult(c, row, res) {
    row.proc = false; delete row.step;
    const filled = F5.filter(f => res.data[f]);
    if (!res.isLabel && filled.length <= 1 && !res.data.id) {
      c.rows.splice(c.rows.indexOf(row), 1); DB.del('photos', row.id).catch(() => {}); DB.del('orig', row.id).catch(() => {});
      toast('Dilewati: "' + row.file + '" bukan foto label CATL / tidak terbaca.');
      return;
    }
    row.base = { data: {}, src: {}, conf: {}, cap: {}, idWarn: res.idWarn || '' };
    for (const f of F5) if (res.data[f]) {
      row.base.data[f] = res.data[f]; row.base.src[f] = res.src[f]; row.base.conf[f] = res.conf[f];
      if (res.cap && res.cap[f]) row.base.cap[f] = true;
    }
    row.exp = res.exp || '';
    row.quality = res.quality;
    // foto ulang label yang sama (ID barcode sama) -> gabungkan ke baris lama, bukan baris baru
    if (reliableId(row.base) && row.base.src.id === 'barcode' && !row.base.idWarn) {
      for (const cc of S.conts) for (const o of cc.rows) {
        if (o === row || o.proc || !reliableId(o.base) || o.base.data.id !== row.base.data.id) continue;
        let better = 0, conflict = 0;
        for (const f of F5) {
          const nv = row.base.data[f]; if (!nv || f === 'id') continue;
          const os = o.base.src[f], ov = o.base.data[f];
          if (os === 'manual' || os === 'barcode') continue;
          if (ov && ov !== nv && row.base.src[f] !== 'barcode') {
            // dua foto memberi hasil berbeda -> ambil yang lebih yakin tapi tandai untuk dicek
            conflict++;
            if ((row.base.conf[f] || 0) > (o.base.conf[f] || 0)) { o.base.data[f] = nv; o.base.src[f] = row.base.src[f]; }
            o.base.conf[f] = Math.min(0.85, Math.max(o.base.conf[f] || 0, row.base.conf[f] || 0)); o.base.cap = o.base.cap || {}; o.base.cap[f] = true;
          } else if (!ov || row.base.src[f] === 'barcode' || (row.base.conf[f] || 0) > (o.base.conf[f] || 0) + 0.02) {
            if (ov !== nv) better++;
            o.base.data[f] = nv; o.base.src[f] = row.base.src[f]; o.base.conf[f] = row.base.conf[f];
            if (o.base.cap) delete o.base.cap[f];
            if (row.base.cap && row.base.cap[f]) { o.base.cap = o.base.cap || {}; o.base.cap[f] = true; }
          }
        }
        if (!o.thumb && row.thumb) { o.thumb = row.thumb; o.photo = row.id; } else { DB.del('photos', row.id).catch(() => {}); DB.del('orig', row.id).catch(() => {}); }
        c.rows.splice(c.rows.indexOf(row), 1);
        refineAll();
        toast('Foto dobel (ID …' + o.base.data.id.slice(-6) + ') digabung ke ' + cc.name + ' No. ' + (cc.rows.indexOf(o) + 1) +
          (better ? ' – ' + better + ' isian dilengkapi' : '') + (conflict ? ' – ' + conflict + ' isian beda antar foto, ditandai cek' : ''));
        return;
      }
    }
    const miss = F5.filter(f => !row.base.data[f]);
    row.warn = miss.length >= 3 || !!row.base.idWarn;
    const notes = [];
    if (row.base.idWarn) notes.push(row.base.idWarn);
    if (miss.length >= 3) notes.push('Foto kurang jelas – sebaiknya foto ulang lebih dekat & fokus (' + miss.length + ' kolom tidak terbaca).');
    row.note = notes.join(' · ');
    refineAll();
  }

  function refine(c) {
    const list = c.rows.filter(r => !r.proc);
    for (const r of list) if (!r.base) r.base = { data: Object.assign({}, r.data), src: Object.assign({}, r.src), conf: Object.assign({}, r.conf) };
    CatlOCR.refineSession(list);
  }
  function refineAll() {
    S.conts.forEach(refine);
    // ID dobel lintas container
    const ids = new Map();
    for (const cc of S.conts) for (const r of cc.rows) if (!r.proc && r.data && r.data.id) ids.set(r.data.id, (ids.get(r.data.id) || 0) + 1);
    for (const cc of S.conts) for (const r of cc.rows) if (!r.proc && r.data && r.data.id && ids.get(r.data.id) > 1) r.flag.id = 'dobel';
  }

  // ------------------------------------------------------------ tampilan
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  function findRow(id) { for (const c of S.conts) { const r = c.rows.find(x => x.id === id); if (r) return r; } return null; }
  function fieldState(r, f) {
    const v = r.data[f];
    if (!v) return 'kosong';
    if (r.flag && r.flag[f]) return r.flag[f];
    if (r.src[f] === 'manual') return 'manual';
    if (r.src[f] === 'barcode') return 'bc';
    return 'ok';
  }
  const STATE_TXT = { kosong: 'Tidak terbaca – isi manual', cek: 'Hasil baca ragu – cek label', koreksi: 'Dikoreksi otomatis', beda: 'Beda dengan label lain se-batch – cek', dobel: 'ID dobel', manual: 'Diisi/diubah manual', bc: 'Dari barcode', ok: 'Terbaca dari tulisan' };
  function rowHtml(r, i) {
    const th = r.thumb ? `<img class="th" src="${r.thumb}" data-act="view" alt="foto">` : `<div class="th none">tanpa foto</div>`;
    if (r.proc) {
      return `<div class="row proc" data-id="${r.id}"><div class="no">${i + 1}</div>${th}<div class="f f-id" style="grid-column:3/-2"><span>&nbsp;</span>` +
        `<div class="pstep"><span class="spin"></span>${esc(r.step === 'antri' ? 'Antri…' : 'Membaca ' + (r.step || '') + '…')} <small>${esc(r.file)}</small></div></div><div></div></div>`;
    }
    let h = `<div class="row" data-id="${r.id}"><div class="no">${i + 1}</div>${th}`;
    for (const f of F5) {
      const st = fieldState(r, f);
      let tip = STATE_TXT[st] || '';
      if (r.conf && r.conf[f] && r.src[f] !== 'barcode' && r.src[f] !== 'manual') tip += ' · keyakinan ' + Math.round(r.conf[f] * 100) + '%';
      if (st === 'koreksi' && r.orig && r.orig[f]) tip += ' · terbaca: ' + r.orig[f];
      h += `<label class="f f-${f} ${st}" title="${esc(tip)}"><span>${FNAME[f]}</span><input data-f="${f}" value="${esc(r.data[f] || '')}" placeholder="${PH[f]}" spellcheck="false" autocapitalize="characters" autocomplete="off"></label>`;
    }
    h += `<button class="del" data-act="del" title="Hapus baris">✕</button>`;
    const notes = [];
    if (r.note) notes.push(r.note);
    const kor = F5.filter(f => r.flag && r.flag[f] === 'koreksi' && r.orig && r.orig[f]).map(f => `${FNAME[f]} terbaca "${r.orig[f]}"`);
    if (kor.length) notes.push('Dikoreksi dari label lain: ' + kor.join(', '));
    if (r.flag && r.flag.id === 'dobel') notes.push('ID ini ada lebih dari sekali – hapus salah satu.');
    if (notes.length) h += `<div class="note ${r.warn || (r.flag && r.flag.id === 'dobel') ? 'warn' : ''}">${esc(notes.join(' · '))}</div>`;
    return h + '</div>';
  }
  function paintProc(r) {
    const el = document.querySelector(`.row[data-id="${r.id}"]`);
    if (!el) return;
    const c = S.conts.find(cc => cc.rows.includes(r));
    if (!c || c.id !== S.active) return;
    el.outerHTML = rowHtml(r, c.rows.indexOf(r));
  }
  const isTyping = () => { const a = document.activeElement; return !!(a && a.matches && a.matches('#rows input[data-f]')); };
  function render() {
    const c = cont();
    // simpan kursor & ketikan yang sedang berlangsung di baris (supaya tidak hilang saat foto lain selesai dibaca)
    const ae = document.activeElement, keep = (ae && ae.matches && ae.matches('#rows input[data-f]')) ?
      { id: ae.closest('.row').dataset.id, f: ae.dataset.f, v: ae.value, a: ae.selectionStart, b: ae.selectionEnd } : null;
    // tab
    $('#tabs').innerHTML = S.conts.map(x => `<button class="tab ${x.id === c.id ? 'on' : ''}" data-tab="${x.id}" title="${esc(x.name)}">${esc(x.name)}<span class="n">${x.rows.filter(r => !r.proc).length}</span></button>`).join('') +
      `<button class="tab add" data-tab="+">+ Container</button>`;
    // info
    if (document.activeElement !== $('#contName')) $('#contName').value = c.name;
    document.querySelectorAll('[data-info]').forEach(inp => { if (document.activeElement !== inp) inp.value = c.info[inp.dataset.info] || ''; });
    // baris
    const only = $('#onlyCek').checked;
    const html = [];
    c.rows.forEach((r, i) => {
      if (only && !r.proc && !F5.some(f => { const s = fieldState(r, f); return s === 'kosong' || s === 'cek' || s === 'koreksi' || s === 'beda' || s === 'dobel'; })) return;
      html.push(rowHtml(r, i));
    });
    $('#rows').innerHTML = html.join('');
    if (keep) {
      const inp = document.querySelector(`#rows .row[data-id="${keep.id}"] input[data-f="${keep.f}"]`);
      if (inp) { inp.value = keep.v; inp.focus({ preventScroll: true }); try { inp.setSelectionRange(keep.a, keep.b); } catch (e) { /* */ } }
    }
    $('#emptyMsg').hidden = c.rows.length > 0;
    // ringkasan
    const rows = c.rows.filter(r => !r.proc);
    let kos = 0, cek = 0;
    for (const r of rows) for (const f of F5) { const s = fieldState(r, f); if (s === 'kosong') kos++; else if (s !== 'ok' && s !== 'bc' && s !== 'manual') cek++; }
    const target = Math.max(+c.info.pallets || 0, rows.length);
    renderDocs();
    $('#sum').innerHTML = `<b>${rows.length}</b> / ${target} label · <b style="color:#9a6b00">${cek}</b> perlu dicek · <b style="color:#555">${kos}</b> kolom kosong`;
  }

  // ------------------------------------------------------------ kejadian
  function bind() {
    $('#inCam').addEventListener('change', e => { enqueue(e.target.files); e.target.value = ''; });
    $('#inPick').addEventListener('change', e => { enqueue(e.target.files); e.target.value = ''; });
    const drop = $('#drop');
    ['dragenter', 'dragover'].forEach(t => document.addEventListener(t, e => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); drop.classList.add('hover'); } }));
    ['dragleave', 'drop'].forEach(t => document.addEventListener(t, e => { if (t === 'dragleave' && e.relatedTarget) return; drop.classList.remove('hover'); }));
    document.addEventListener('drop', e => { if (e.dataTransfer && e.dataTransfer.files.length) { e.preventDefault(); enqueue(e.dataTransfer.files); } });
    document.addEventListener('paste', e => {
      const fs = [...(e.clipboardData ? e.clipboardData.files : [])];
      if (fs.length && !(e.target && e.target.tagName === 'INPUT')) { e.preventDefault(); enqueue(fs); }
    });
    $('#tabs').addEventListener('click', e => {
      const b = e.target.closest('[data-tab]'); if (!b) return;
      if (b.dataset.tab === '+') { newCont(); toast('Container baru dibuat. Isi data container lalu foto labelnya.'); }
      else S.active = b.dataset.tab;
      setInfoOpen(cont().rows.length === 0);
      render(); save();
    });
    $('#contName').addEventListener('input', e => { cont().name = e.target.value || cont().name; save(); renderTabsOnly(); });
    $('#contName').addEventListener('change', e => { if (!e.target.value.trim()) e.target.value = cont().name; render(); });
    document.querySelectorAll('[data-info]').forEach(inp => inp.addEventListener('input', () => {
      let v = inp.value;
      if (['cntr', 'bl', 'loc'].includes(inp.dataset.info)) { const p = inp.selectionStart; v = v.toUpperCase(); inp.value = v; try { inp.setSelectionRange(p, p); } catch (e) { /* */ } }
      cont().info[inp.dataset.info] = v; save(); if (inp.dataset.info === 'pallets') render(); if (inp.dataset.info === 'cntr') renderSend();
    }));
    $('#btnToday').addEventListener('click', () => {
      const d = new Date(), v = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      cont().info.date = v; render(); save();
    });
    $('#btnInfo').addEventListener('click', () => setInfoOpen($('#infoBody').hidden));
    $('#onlyCek').addEventListener('change', render);
    $('#rows').addEventListener('change', e => {
      const inp = e.target.closest('input[data-f]'); if (!inp) return;
      const rowEl = inp.closest('.row'), r = findRow(rowEl.dataset.id); if (!r) return;
      const f = inp.dataset.f;
      let v = inp.value.trim();
      if (f !== 'date') v = v.toUpperCase().replace(/\s+/g, '');
      else v = normDate(v);
      if (!r.base) r.base = { data: {}, src: {}, conf: {} };
      if (v) { r.base.data[f] = v; r.base.src[f] = 'manual'; r.base.conf[f] = 1; }
      else { delete r.base.data[f]; delete r.base.src[f]; delete r.base.conf[f]; }   // dikosongkan = isi manual nanti
      if (r.base.cap) delete r.base.cap[f];
      if (f === 'id') r.base.idWarn = '';
      refineAll(); save();
      setTimeout(render, 0);   // tunggu fokus pindah ke kotak berikutnya, lalu gambar ulang tanpa menghilangkan fokus
    });
    $('#rows').addEventListener('click', async e => {
      const a = e.target.closest('[data-act]'); if (!a) return;
      const r = findRow(a.closest('.row').dataset.id); if (!r) return;
      if (a.dataset.act === 'del') {
        if (r.proc) { const qi = Q.findIndex(q => q.rowId === r.id); if (qi >= 0) { Q.splice(qi, 1); total = Math.max(0, total - 1); } else return toast('Sedang dibaca, tunggu sebentar.'); }
        const filled = F5.some(f => r.data && r.data[f]);
        if (filled && !confirm('Hapus baris No. ' + (cont().rows.indexOf(r) + 1) + (r.data.id ? ' (ID ' + r.data.id + ')' : '') + '?')) return;
        const c = cont(); c.rows.splice(c.rows.indexOf(r), 1); DB.del('photos', r.photo || r.id).catch(() => {}); DB.del('orig', r.photo || r.id).catch(() => {});
        refineAll(); render(); save();
      } else if (a.dataset.act === 'view') openViewer(r);
    });
    $('#btnAddRow').addEventListener('click', () => {
      const c = cont();
      c.rows.push({ id: uid(), seq: nextSeq(c), file: '(manual)', base: { data: {}, src: {}, conf: {} }, data: {}, src: {}, conf: {}, flag: {}, orig: {} });
      refineAll(); render(); save();
      const last = document.querySelector('#rows .row:last-child input'); if (last) last.focus();
    });
    $('#btnExport').addEventListener('click', exportExcel);
    $('#btnDelCont').addEventListener('click', () => {
      const c = cont();
      if (c.rows.some(r => r.proc) || docBusy || sending) return toast('Tunggu sampai semua foto selesai diproses / terkirim.');
      if (!confirm('Hapus "' + c.name + '" beserta ' + c.rows.length + ' barisnya?')) return;
      c.rows.forEach(r => { DB.del('photos', r.photo || r.id).catch(() => {}); DB.del('orig', r.photo || r.id).catch(() => {}); });
      (c.docs || []).forEach(d => { DB.del('photos', d.id).catch(() => {}); DB.del('orig', d.id).catch(() => {}); });
      S.conts.splice(S.conts.indexOf(c), 1);
      if (!S.conts.length) newCont(); S.active = S.conts[Math.max(0, S.conts.length - 1)].id;
      refineAll(); render(); save();
    });
    $('#btnReset').addEventListener('click', async () => {
      if (busy || Q.length || sending || docBusy) return toast('Tunggu sampai semua foto selesai dibaca / terkirim.');
      if (!confirm('Mulai baru? SEMUA container, data & foto di aplikasi ini akan dihapus.\n(Excel yang sudah diunduh tidak terpengaruh.)')) return;
      await DB.clear('photos').catch(() => {}); await DB.clear('orig').catch(() => {});
      S = { conts: [], active: null, next: 1 }; newCont(); render(); save(); toast('Data dikosongkan.');
    });
    $('#vclose').addEventListener('click', closeViewer);
    $('#vzoom').addEventListener('click', () => { const b = $('#vbody'); b.classList.toggle('zoom'); $('#vzoom').textContent = b.classList.contains('zoom') ? 'Kecilkan' : 'Perbesar'; });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#viewer').hidden) closeViewer(); });
    window.addEventListener('beforeunload', e => { if (busy || Q.length) { e.preventDefault(); e.returnValue = ''; } });
  }
  function renderTabsOnly() {
    const c = cont(), b = document.querySelector(`.tab[data-tab="${c.id}"]`);
    if (b) b.firstChild.textContent = c.name;
  }
  function normDate(v) {
    const m = /^(\d{4})\D?(\d{1,2})\D?(\d{1,2})$/.exec(v.replace(/\s/g, ''));
    if (m && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31) return `${m[1]}.${m[2].padStart(2, '0')}.${m[3].padStart(2, '0')}`;
    return v;
  }
  let vUrl = null;
  async function openViewer(r) {
    const blob = await DB.get('photos', r.photo || r.id).catch(() => null);
    if (vUrl) URL.revokeObjectURL(vUrl);
    vUrl = blob ? URL.createObjectURL(blob) : null;
    $('#vimg').src = vUrl || r.thumb;
    const c = S.conts.find(cc => cc.rows.includes(r));
    $('#vtitle').textContent = (c ? c.name + ' · No. ' + (c.rows.indexOf(r) + 1) + ' · ' : '') + (r.file || '');
    $('#vbody').classList.remove('zoom'); $('#vzoom').textContent = 'Perbesar';
    $('#viewer').hidden = false;
  }
  function closeViewer() { $('#viewer').hidden = true; $('#vimg').removeAttribute('src'); if (vUrl) { URL.revokeObjectURL(vUrl); vUrl = null; } }

  async function exportExcel() {
    if (busy || Q.length) return toast('Tunggu sampai semua foto selesai dibaca.');
    const btn = $('#btnExport'); btn.disabled = true;
    try {
      refineAll();
      const conts = S.conts.filter(c => c.rows.some(r => !r.proc) || Object.keys(c.info).some(k => c.info[k] && c.info[k] !== INFO_DEFAULT[k]));
      if (!conts.length) { toast('Belum ada data untuk diekspor.'); return; }
      const noDate = CatlExcel.missingDate(conts);
      if (noDate.length) { S.active = noDate[0].id; setInfoOpen(true); render(); toast('Isi Warehouse Entry Date (tanggal bongkar) untuk: ' + noDate.map(c => c.name).join(', ')); return; }
      const buf = await CatlExcel.buildWorkbook(conts, c => c.rows.filter(r => !r.proc), { markRed: $('#markRed').checked });
      const d = new Date(), p2 = n => String(n).padStart(2, '0');
      const tag = conts.length === 1 && conts[0].info.cntr ? ' - ' + conts[0].info.cntr : '';
      const name = `Data Label CATL Gabungan (Summary & Detail)${tag} - ${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}${p2(d.getMinutes())}.xlsx`;
      const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      lastExport = { blob, name };
      if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) openExportSheet();   // HP: pilih Bagikan / Simpan dengan ketukan sendiri
      else { saveExport(); toast('Excel diunduh ke folder Download: ' + name); }
    } catch (e) {
      toast('Gagal membuat Excel: ' + e.message);
    } finally { btn.disabled = false; }
  }

  // ============================================================ FOTO DOKUMENTASI + KIRIM KE LAPTOP
  const DOC_TYPES = [
    ['container', '01_CONTAINER', 'Container'], ['seal', '02_SEAL', 'Seal'], ['tally', '03_TALLY_SHEET', 'Tally Sheet'],
    ['pintu', '04_PINTU_CONTAINER', 'Pintu container'], ['muatan', '05_ISI_MUATAN', 'Isi muatan'],
    ['kosong', '06_CONTAINER_KOSONG', 'Container kosong (selesai bongkar)'], ['dopod', '07_DO_POD', 'DO / POD'], ['truk', '08_TRUK', 'Truk (plat nomor)'],
  ];
  const LABEL_PREFIX = '09_LABEL';
  const UP = { ok: false, root: '' };
  let docTarget = null;   // jenis foto yang sedang diambil
  let docBusy = 0;        // foto dokumentasi yang masih diproses

  async function prepDocImage(file) {   // pratinjau 1200px + thumbnail (tanpa dibaca OCR)
    const bmp = await decode(file);
    const w = bmp.width || bmp.naturalWidth, h = bmp.height || bmp.naturalHeight;
    if (!w || !h) throw new Error('gambar kosong');
    const ps = Math.min(1, 1200 / Math.max(w, h));
    const pv = canvasOf(bmp, Math.round(w * ps), Math.round(h * ps));
    const preview = await new Promise(r => pv.toBlob(r, 'image/jpeg', 0.78));
    const ts = 160 / Math.max(w, h), th = canvasOf(bmp, Math.max(1, Math.round(w * ts)), Math.max(1, Math.round(h * ts)));
    const thumb = th.toDataURL('image/jpeg', 0.7);
    if (bmp.close) bmp.close();
    return { preview, thumb, w, h };
  }
  async function addDocs(type, files) {
    files = [...files].filter(f => f && (/^image\//.test(f.type) || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name || '')));
    if (!files.length) return;
    const c = cont(); c.docs = c.docs || [];
    docBusy++; renderSend();
    try { for (const f of files) {
      try {
        const p = await prepDocImage(f);
        const id = uid();
        await DB.put('photos', id, p.preview);
        if (UP.ok) await DB.put('orig', id, f).catch(() => {});   // foto asli resolusi penuh (hanya bila bisa dikirim ke laptop)
        const seq = (c.docs.filter(d => d.type === type).reduce((m, d) => Math.max(m, d.seq || 0), 0)) + 1;
        c.docs.push({ id, type, seq, thumb: p.thumb, file: f.name || 'foto', at: Date.now() });
        renderDocs(); save();
      } catch (e) { toast('Foto gagal diproses: ' + e.message); }
    } } finally { docBusy--; renderSend(); }
    renderDocs(); save();
  }
  function renderDocs() {
    const c = cont(); c.docs = c.docs || [];
    const html = DOC_TYPES.map(([t, , label], i) => {
      const list = c.docs.filter(d => d.type === t);
      const th = list.map(d => `<span class="dthumb"><img src="${d.thumb}" data-doc-view="${d.id}" alt="${esc(label)}"><button class="dx" data-doc-del="${d.id}" title="Hapus foto">✕</button></span>`).join('');
      return `<div class="slot ${list.length ? 'done' : ''}" data-type="${t}">
        <div class="slot-h"><span class="slot-no">${i + 1}</span><b>${esc(label)}</b><span class="slot-cnt">${list.length ? '✓ ' + list.length : 'belum'}</span></div>
        <div class="slot-body">${th}<button class="slot-btn" data-doc-cam="${t}" title="Ambil foto">📷</button><button class="slot-btn sm" data-doc-pick="${t}" title="Pilih dari galeri">🖼</button></div></div>`;
    }).join('');
    $('#docs').innerHTML = html;
    const n = DOC_TYPES.filter(([t]) => c.docs.some(d => d.type === t)).length;
    $('#docSum').textContent = n + ' / ' + DOC_TYPES.length + ' jenis foto';
    renderSend();
  }
  function renderSend() {
    const c = cont();
    const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
    $('#btnSend').hidden = !UP.ok;
    $('#btnSend').disabled = sending || docBusy > 0;
    $('#sendHint').hidden = UP.ok;
    $('#btnSendLbl').textContent = local ? 'Simpan ke Folder Laptop' : 'Kirim ke Laptop';
    $('#btnSendSub').textContent = UP.ok ? (UP.root + '\\' + (safeCont(c.info.cntr) || '<No Container>')) : '';
    $('#sendStatus').textContent = c.sent ? ('Terakhir dikirim: ' + new Date(c.sent.at).toLocaleString('id-ID') + ' · ' + c.sent.n + ' file → ' + c.sent.path) : '';
  }
  const safeCont = v => String(v || '').toUpperCase().replace(/[^A-Z0-9._-]/g, '').replace(/^[._-]+/, '').slice(0, 40);
  const extOf = (blob) => /png/i.test(blob.type) ? 'png' : (/webp/i.test(blob.type) ? 'webp' : 'jpg');

  // daftar file untuk 1 container: foto asli + REKAP_BARANG.xlsx + DOKUMENTASI_CONTAINER.pdf
  async function photoFiles(c) {
    const out = [];
    for (const [t, prefix, label] of DOC_TYPES) {
      const list = (c.docs || []).filter(d => d.type === t);
      for (let i = 0; i < list.length; i++) {
        const d = list[i];
        let blob = await DB.get('orig', d.id).catch(() => null);
        if (!blob || !/^image\/(jpe?g|png|webp)$/i.test(blob.type)) blob = await DB.get('photos', d.id).catch(() => null);
        const sq = d.seq || (i + 1);
        if (blob) out.push({ name: prefix + (sq > 1 ? '_' + sq : '') + '.' + extOf(blob), blob, caption: label + (list.length > 1 ? ' (' + (i + 1) + ')' : ''), preview: d.id, kind: 'doc' });
      }
    }
    const rows = c.rows.filter(r => !r.proc);
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i], key = r.photo || r.id;
      let blob = await DB.get('orig', key).catch(() => null);
      if (!blob || !/^image\/(jpe?g|png|webp)$/i.test(blob.type)) blob = await DB.get('photos', key).catch(() => null);
      if (!blob) continue;
      out.push({ name: LABEL_PREFIX + '_PALLET_' + String(r.seq || (i + 1)).padStart(3, '0') + '.' + extOf(blob), blob, caption: 'Label No. ' + (i + 1) + (r.data && r.data.id ? ' · ' + r.data.id : ''), preview: key, kind: 'label' });
    }
    return out;
  }
  const blobToDataURL = b => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error); fr.readAsDataURL(b); });
  const imgSize = src => new Promise(res => { const im = new Image(); im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight }); im.onerror = () => res({ w: 4, h: 3 }); im.src = src; });

  async function buildPdf(c, photos, onStep) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
    const W = 210, M = 12, info = c.info || {};
    const no = info.cntr || c.name;
    const fmtD = v => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || ''); return m ? m[3] + '-' + m[2] + '-' + m[1] : (v || '-'); };
    const rows = c.rows.filter(r => !r.proc);
    let y = M;
    doc.setFillColor(31, 58, 95); doc.rect(0, 0, W, 24, 'F');
    doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(16);
    doc.text('DOKUMENTASI CONTAINER', M, 11); doc.setFontSize(12); doc.text(String(no), M, 18.5);
    doc.setTextColor(31, 41, 55); y = 32;
    const kv = [['No. Container', info.cntr || '-'], ['BL No.', info.bl || '-'], ['Kendaraan', info.veh || '-'], ['Storage Location', info.loc || '-'],
      ['Tanggal masuk', fmtD(info.date)], ['Jam', info.time || '-'], ['Jumlah label', rows.length + (info.pallets ? ' / ' + info.pallets : '')],
      ['Foto dokumentasi', String((c.docs || []).length)], ['Dibuat', new Date().toLocaleString('id-ID')]];
    doc.setFontSize(10);
    kv.forEach(([k, v], i) => {
      const cx = M + (i % 2) * 93, cy = y + Math.floor(i / 2) * 7;
      doc.setFont('helvetica', 'normal'); doc.setTextColor(107, 114, 128); doc.text(k, cx, cy);
      doc.setFont('helvetica', 'bold'); doc.setTextColor(31, 41, 55); doc.text(String(v), cx + 34, cy);
    });
    y += Math.ceil(kv.length / 2) * 7 + 4;
    // tabel label
    const cols = [['No', 9], ['ID', 52], ['Batch', 25], ['Material P/N', 38], ['Supplier Batch', 36], ['Prod. Date', 26]];
    const head = () => {
      doc.setFillColor(221, 235, 247); doc.rect(M, y - 4.5, W - 2 * M, 6.5, 'F');
      doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(31, 41, 55);
      let x = M + 1; cols.forEach(([t, w]) => { doc.text(t, x, y); x += w; }); y += 6.5;
    };
    head();
    doc.setFont('helvetica', 'normal');
    rows.forEach((r, i) => {
      if (y > 285) { doc.addPage(); y = M + 6; head(); doc.setFont('helvetica', 'normal'); }
      const d = r.data || {}, vals = [String(i + 1), d.id || '', d.batch || '', d.pn || '', d.supp || '', d.date || ''];
      let x = M + 1;
      vals.forEach((v, k) => {
        const f = ['', 'id', 'batch', 'pn', 'supp', 'date'][k];
        if (f && r.flag && r.flag[f]) doc.setTextColor(192, 0, 0); else doc.setTextColor(31, 41, 55);
        doc.text(v || (k ? '—' : ''), x, y); x += cols[k][1];
      });
      doc.setDrawColor(226, 230, 236); doc.line(M, y + 1.8, W - M, y + 1.8);
      y += 5.6;
    });
    doc.setTextColor(31, 41, 55);
    // foto
    const docsP = photos.filter(p => p.kind === 'doc'), labs = photos.filter(p => p.kind === 'label');
    const put = async (p, x, yy, bw, bh) => {
      const blob = await DB.get('photos', p.preview).catch(() => null) || p.blob;
      const url = await blobToDataURL(blob), s = await imgSize(url);
      const k = Math.min(bw / s.w, (bh - 7) / s.h), iw = s.w * k, ih = s.h * k;
      doc.addImage(url, 'JPEG', x + (bw - iw) / 2, yy, iw, ih, undefined, 'FAST');
      doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.text(p.caption, x + bw / 2, yy + ih + 5, { align: 'center' });
    };
    for (let i = 0; i < docsP.length; i += 2) {
      doc.addPage(); if (onStep) onStep('PDF: foto dokumentasi ' + (i + 1) + '/' + docsP.length);
      await put(docsP[i], M, M, W - 2 * M, 133);
      if (docsP[i + 1]) await put(docsP[i + 1], M, M + 140, W - 2 * M, 133);
    }
    for (let i = 0; i < labs.length; i += 6) {
      doc.addPage(); if (onStep) onStep('PDF: foto label ' + (i + 1) + '/' + labs.length);
      for (let k = 0; k < 6 && labs[i + k]; k++) {
        const bw = (W - 2 * M - 6) / 2, bh = 88, x = M + (k % 2) * (bw + 6), yy = M + Math.floor(k / 2) * (bh + 3);
        await put(labs[i + k], x, yy, bw, bh);
      }
    }
    const n = doc.getNumberOfPages();
    for (let i = 1; i <= n; i++) { doc.setPage(i); doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(150, 150, 150); doc.text(no + ' · hal ' + i + '/' + n, W - M, 292, { align: 'right' }); }
    return doc.output('blob');
  }
  async function buildRekap(c) {
    if (CatlExcel.missingDate([c]).length) throw new Error('isi dulu Warehouse Entry Date (tanggal bongkar)');
    const buf = await CatlExcel.buildWorkbook([c], cc => cc.rows.filter(r => !r.proc), { markRed: $('#markRed').checked });
    return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
  function sendProgress(txt, frac) {
    $('#sendProg').hidden = txt === null;
    if (txt !== null) { $('#sendProgTxt').textContent = txt; $('#sendBar').style.width = Math.round((frac || 0) * 100) + '%'; }
  }
  let sending = false, sendAbort = false, sendCtl = null;
  async function sendToLaptop() {
    if (sending) return;
    if (busy || Q.length || docBusy) return toast('Tunggu sampai semua foto label selesai dibaca.');
    const c = cont(), folder = safeCont(c.info.cntr);
    if (!folder) { setInfoOpen(true); toast('Isi No. Container dulu (dipakai sebagai nama folder di laptop).'); const i = document.querySelector('[data-info="cntr"]'); if (i) i.focus(); return; }
    sending = true; $('#btnSend').disabled = true;
    try {
      refineAll();
      sendProgress('Menyiapkan foto…', 0);
      const photos = await photoFiles(c);
      sendProgress('Membuat REKAP_BARANG.xlsx…', 0.02);
      const files = photos.map(p => ({ name: p.name, blob: p.blob }));
      files.push({ name: 'REKAP_BARANG.xlsx', blob: await buildRekap(c) });
      sendProgress('Membuat DOKUMENTASI_CONTAINER.pdf…', 0.04);
      files.push({ name: 'DOKUMENTASI_CONTAINER.pdf', blob: await buildPdf(c, photos, s => sendProgress(s, 0.05)) });
      const total = files.reduce((a, f) => a + f.blob.size, 0);
      let sent = 0, path = '', failed = [], notes = [];
      sendAbort = false;
      for (let i = 0; i < files.length && !sendAbort; i++) {
        const f = files[i];
        sendProgress('Mengirim ' + (i + 1) + ' / ' + files.length + ' · ' + f.name, sent / total);
        let ok = false, err = '';
        for (let tries = 0; tries < 3 && !ok && !sendAbort; tries++) {
          const ac = new AbortController(); sendCtl = ac;
          const tm = setTimeout(() => ac.abort(), 30000 + f.blob.size / 100);   // ±100 KB/detik minimum
          try {
            const r = await fetch('upload/' + encodeURIComponent(folder) + '/' + encodeURIComponent(f.name), { method: 'POST', body: f.blob, headers: { 'Content-Type': 'application/octet-stream' }, signal: ac.signal });
            const j = await r.json().catch(() => ({}));
            if (r.ok && j.ok) { ok = true; path = j.path || path; if (j.note && j.note !== 'sama' && j.note.indexOf('dibuka') >= 0) notes.push(f.name + ': ' + j.note); }
            else err = j.error || ('HTTP ' + r.status);
          } catch (e) { err = ac.signal.aborted ? (sendAbort ? 'dibatalkan' : 'waktu habis') : e.message; if (!sendAbort) await new Promise(res => setTimeout(res, 1200)); }
          finally { clearTimeout(tm); sendCtl = null; }
        }
        if (ok) sent += f.blob.size; else failed.push(f.name + ' (' + err + ')');
      }
      if (sendAbort) throw new Error('dibatalkan – ' + (files.length - failed.length) + ' file sudah terkirim sebelum dibatalkan');
      if (failed.length) throw new Error(failed.length + ' file gagal: ' + failed.slice(0, 3).join(', ') + (failed.length > 3 ? ', …' : ''));
      if (notes.length) toast(notes.join(' · '));
      const dir = path ? path.replace(/[\\/][^\\/]*$/, '') : UP.root + '\\' + folder;
      c.sent = { at: Date.now(), n: files.length, path: dir };
      save(); sendProgress(null); renderSend();
      toast('Terkirim ' + files.length + ' file ke laptop: ' + dir);
    } catch (e) {
      sendProgress(null);
      toast('Gagal mengirim: ' + e.message + '. Pastikan laptop menyala & WiFi sama, lalu coba lagi.');
      $('#sendStatus').textContent = 'Gagal: ' + e.message;
    } finally { sending = false; $('#btnSend').disabled = false; }
  }
  async function downloadPdf() {
    if (busy || Q.length || docBusy) return toast('Tunggu sampai semua foto label selesai dibaca.');
    const c = cont(), btn = $('#btnPdf'); btn.disabled = true;
    try {
      refineAll(); sendProgress('Membuat PDF…', 0);
      const photos = await photoFiles(c);
      const blob = await buildPdf(c, photos, s => sendProgress(s, 0.5));
      sendProgress(null);
      lastExport = { blob, name: 'DOKUMENTASI_CONTAINER ' + (safeCont(c.info.cntr) || c.name) + '.pdf' };
      if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) openExportSheet(); else { saveExport(); toast('PDF diunduh: ' + lastExport.name); }
    } catch (e) { sendProgress(null); toast('Gagal membuat PDF: ' + e.message); } finally { btn.disabled = false; }
  }
  async function checkUpload() {
    try {
      const r = await fetch('info', { cache: 'no-store' }); if (!r.ok) throw 0;
      const j = await r.json(); UP.ok = !!(j && j.app === 'catl-scan' && j.upload); UP.root = j.saveRoot || 'D:\\GAP_WAREHOUSE';
    } catch (e) { UP.ok = false; }
    renderSend();
  }
  function bindDocs() {
    $('#docs').addEventListener('click', async e => {
      const cam = e.target.closest('[data-doc-cam]'), pick = e.target.closest('[data-doc-pick]');
      const del = e.target.closest('[data-doc-del]'), view = e.target.closest('[data-doc-view]');
      if (cam) { docTarget = cam.dataset.docCam; $('#inDoc').dataset.type = docTarget; $('#inDoc').click(); }
      else if (pick) { docTarget = pick.dataset.docPick; $('#inDocPick').dataset.type = docTarget; $('#inDocPick').click(); }
      else if (del) {
        const c = cont(), d = (c.docs || []).find(x => x.id === del.dataset.docDel); if (!d) return;
        if (!confirm('Hapus foto ini?')) return;
        c.docs.splice(c.docs.indexOf(d), 1); DB.del('photos', d.id).catch(() => {}); DB.del('orig', d.id).catch(() => {});
        renderDocs(); save();
      } else if (view) {
        const c = cont(), d = (c.docs || []).find(x => x.id === view.dataset.docView); if (!d) return;
        const t = DOC_TYPES.find(x => x[0] === d.type);
        openViewer({ id: d.id, photo: d.id, thumb: d.thumb, file: (t ? t[2] : '') });
      }
    });
    const onDoc = e => { const t = e.target.dataset.type || docTarget; if (t) addDocs(t, e.target.files); e.target.value = ''; };
    $('#inDoc').addEventListener('change', onDoc);
    $('#inDocPick').addEventListener('change', onDoc);
    $('#btnSend').addEventListener('click', sendToLaptop);
    $('#btnSendCancel').addEventListener('click', () => { sendAbort = true; if (sendCtl) sendCtl.abort(); });
    $('#btnPdf').addEventListener('click', downloadPdf);
  }

  // ---- serah-terima file Excel (di HP harus lewat ketukan langsung supaya tidak diblokir browser/APK)
  let lastExport = null;
  function openExportSheet() {
    const canShare = (() => { try { const f = new File([lastExport.blob], lastExport.name, { type: lastExport.blob.type }); return !!(navigator.canShare && navigator.canShare({ files: [f] })); } catch (e) { return false; } })();
    $('#expName').textContent = lastExport.name;
    $('#expShare').hidden = !canShare;
    $('#expMsg').textContent = '';
    $('#expSheet').hidden = false;
  }
  function saveExport() {
    const a = document.createElement('a'); a.href = URL.createObjectURL(lastExport.blob); a.download = lastExport.name; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  async function shareExport() {
    const f = new File([lastExport.blob], lastExport.name, { type: lastExport.blob.type });
    try { await navigator.share({ files: [f], title: lastExport.name }); $('#expMsg').textContent = 'Terkirim / dibagikan.'; }
    catch (e) { if (e.name !== 'AbortError') $('#expMsg').textContent = 'Tidak bisa membagikan (' + e.message + '). Pakai "Simpan ke HP".'; }
  }
  function bindExportSheet() {
    $('#expShare').addEventListener('click', shareExport);
    $('#expSave').addEventListener('click', () => { saveExport(); $('#expMsg').textContent = 'Disimpan ke folder Download HP (cek notifikasi unduhan / aplikasi File > Download).'; });
    $('#expClose').addEventListener('click', () => { $('#expSheet').hidden = true; });
  }

  let tT = null;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(tT); tT = setTimeout(() => t.classList.remove('show'), 4200); }

  function setInfoOpen(open) {
    $('#infoBody').hidden = !open; $('#btnInfo').textContent = open ? 'Data container ▾' : 'Data container ▸';
    $('#btnInfo').setAttribute('aria-expanded', String(open));
  }
  async function phoneInfo() {
    if (!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return;
    try {
      const r = await fetch('info', { cache: 'no-store' }); if (!r.ok) return;
      const j = await r.json(); if (!j.ips || !j.ips.length) return;
      const url = 'http://' + j.ips[0] + ':' + (j.port || location.port) + '/';
      $('#lanUrl').textContent = url + (j.ips.length > 1 ? '   (atau ' + j.ips.slice(1).map(ip => 'http://' + ip + ':' + j.port + '/').join(' , ') + ')' : '');
      if (typeof qrcode === 'function') { const q = qrcode(0, 'M'); q.addData(url); q.make(); $('#qr').innerHTML = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); }
      if (j.warn) { const w = document.createElement('p'); w.className = 'banner bad'; w.style.margin = '10px 0 0'; w.textContent = j.warn; $('#phoneCard').appendChild(w); }
      $('#phoneCard').hidden = false;
    } catch (e) { /* bukan server lokal */ }
  }

  // ------------------------------------------------------------ mulai
  async function boot() {
    bind(); bindExportSheet(); bindDocs();
    await DB.open();
    try {
      const st = await DB.get('kv', 'state');
      if (st && st.conts && st.conts.length) {
        S = st;
        for (const c of S.conts) { c.info = Object.assign({}, INFO_DEFAULT, c.info); c.rows = (c.rows || []).filter(r => !r.proc); }
        if (!S.conts.some(c => c.id === S.active)) S.active = S.conts[0].id;
      }
    } catch (e) { /* data lama rusak -> mulai baru */ }
    if (!S.conts.length) newCont();
    for (const c of S.conts) { c.docs = c.docs || []; let m = 0; for (const r of c.rows) { if (!r.seq) r.seq = ++m; else m = Math.max(m, r.seq); } if (!c.nextSeq || c.nextSeq <= m) c.nextSeq = m + 1; }
    refineAll(); setInfoOpen(cont().rows.length === 0); render();
    (async () => {   // hapus foto yang tidak dipakai lagi (mis. baris terhapus saat aplikasi tertutup)
      const used = new Set();
      for (const c of S.conts) { c.rows.forEach(r => { used.add(r.photo || r.id); used.add(r.id); }); (c.docs || []).forEach(d => used.add(d.id)); }
      for (const st of ['photos', 'orig']) { const ks = await DB.keys(st).catch(() => []) || []; for (const k of ks) if (!used.has(k)) DB.del(st, k).catch(() => {}); }
    })();
    if (!DB.db) toast('Perhatian: penyimpanan browser tidak tersedia – data hilang bila halaman ditutup.');
    startWorker(); phoneInfo(); checkUpload();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  boot();
})();
