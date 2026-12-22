/* app.js — tampilan & alur aplikasi Scan Label CATL */
/* global CatlOCR, CatlExcel, qrcode */
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const F5 = ['id', 'batch', 'pn', 'supp', 'date'];
  const FNAME = { id: 'ID', batch: 'Batch Number', pn: 'Material P/N', supp: 'Supplier Batch', date: 'Production Date' };
  const PH = { id: 'ID – isi manual', batch: 'isi manual', pn: 'isi manual', supp: 'isi manual', date: 'yyyy.mm.dd' };
  const INFO_DEFAULT = { cntr: '', bl: '', veh: '', loc: '', date: '', time: '', qty: '1', pallets: '40', addr: '' };

  // ------------------------------------------------------------ data
  let S = { conts: [], active: null, next: 1 };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const cont = () => S.conts.find(c => c.id === S.active) || S.conts[0];
  function newCont() {
    const n = S.conts.length + 1;
    let name = 'Container ' + n, k = n;
    while (S.conts.some(c => c.name === name)) name = 'Container ' + (++k);
    const c = { id: uid(), name, info: Object.assign({}, INFO_DEFAULT), rows: [] };
    S.conts.push(c); S.active = c.id; return c;
  }

  // ------------------------------------------------------------ penyimpanan (IndexedDB)
  const DB = {
    db: null,
    open() {
      return new Promise((res) => {
        if (!('indexedDB' in window)) return res(null);
        const rq = indexedDB.open('catl-scan', 1);
        rq.onupgradeneeded = () => { const d = rq.result; d.createObjectStore('kv'); d.createObjectStore('photos'); };
        rq.onsuccess = () => { this.db = rq.result; res(this.db); };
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
      const clean = { conts: S.conts.map(c => ({ id: c.id, name: c.name, info: c.info, rows: c.rows.filter(r => !r.proc) })), active: S.active, next: S.next };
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
      const r = { id: uid(), proc: true, step: 'antri', file: f.name || 'foto', base: { data: {}, src: {}, conf: {} }, data: {}, src: {}, conf: {}, flag: {}, orig: {} };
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
        paintProc(row);
        if (W.broken) throw new Error('pembaca tidak aktif');
        const m = await readInWorker(row.id, p.img);
        if (m.error) throw new Error(m.error);
        if (!c.rows.includes(row)) { DB.del('photos', row.id).catch(() => {}); continue; }   // baris sudah dihapus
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
      c.rows.splice(c.rows.indexOf(row), 1); DB.del('photos', row.id).catch(() => {});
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
        if (!o.thumb && row.thumb) { o.thumb = row.thumb; o.photo = row.id; } else DB.del('photos', row.id).catch(() => {});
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
      cont().info[inp.dataset.info] = v; save(); if (inp.dataset.info === 'pallets') render();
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
        const c = cont(); c.rows.splice(c.rows.indexOf(r), 1); DB.del('photos', r.photo || r.id).catch(() => {});
        refineAll(); render(); save();
      } else if (a.dataset.act === 'view') openViewer(r);
    });
    $('#btnAddRow').addEventListener('click', () => {
      const c = cont();
      c.rows.push({ id: uid(), file: '(manual)', base: { data: {}, src: {}, conf: {} }, data: {}, src: {}, conf: {}, flag: {}, orig: {} });
      refineAll(); render(); save();
      const last = document.querySelector('#rows .row:last-child input'); if (last) last.focus();
    });
    $('#btnExport').addEventListener('click', exportExcel);
    $('#btnDelCont').addEventListener('click', () => {
      const c = cont();
      if (c.rows.some(r => r.proc)) return toast('Tunggu sampai semua foto selesai dibaca.');
      if (!confirm('Hapus "' + c.name + '" beserta ' + c.rows.length + ' barisnya?')) return;
      c.rows.forEach(r => DB.del('photos', r.photo || r.id).catch(() => {}));
      S.conts.splice(S.conts.indexOf(c), 1);
      if (!S.conts.length) newCont(); S.active = S.conts[Math.max(0, S.conts.length - 1)].id;
      refineAll(); render(); save();
    });
    $('#btnReset').addEventListener('click', async () => {
      if (busy || Q.length) return toast('Tunggu sampai semua foto selesai dibaca.');
      if (!confirm('Mulai baru? SEMUA container, data & foto di aplikasi ini akan dihapus.\n(Excel yang sudah diunduh tidak terpengaruh.)')) return;
      await DB.clear('photos').catch(() => {});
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
      const buf = await CatlExcel.buildWorkbook(conts, c => c.rows.filter(r => !r.proc), { markRed: $('#markRed').checked });
      const d = new Date(), p2 = n => String(n).padStart(2, '0');
      const tag = conts.length === 1 && conts[0].info.cntr ? ' - ' + conts[0].info.cntr : '';
      const name = `Data Label CATL${tag} - ${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}${p2(d.getMinutes())}.xlsx`;
      const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      lastExport = { blob, name };
      if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) openExportSheet();   // HP: pilih Bagikan / Simpan dengan ketukan sendiri
      else { saveExport(); toast('Excel diunduh ke folder Download: ' + name); }
    } catch (e) {
      toast('Gagal membuat Excel: ' + e.message);
    } finally { btn.disabled = false; }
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
    bind(); bindExportSheet();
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
    refineAll(); setInfoOpen(cont().rows.length === 0); render();
    if (!DB.db) toast('Perhatian: penyimpanan browser tidak tersedia – data hilang bila halaman ditutup.');
    startWorker(); phoneInfo();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  boot();
})();
