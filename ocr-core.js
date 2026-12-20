/* ocr-core.js — pembaca label CATL (barcode + OCR PaddleOCR v4) dalam JavaScript murni.
   Dipakai di browser (laptop & HP) dan di Node (uji otomatis). Tanpa internet.
   Gambar = {data: Uint8ClampedArray RGBA, width, height}. */
(function (G) {
  'use strict';
  let ort = null, zx = null, detSess = null, recSess = null, CHARS = null;

  // ---------------------------------------------------------------- init
  async function init(o) {
    ort = o.ort; zx = o.zxing;
    const so = { executionProviders: o.providers || ['wasm'], graphOptimizationLevel: 'all' };
    detSess = await ort.InferenceSession.create(o.det, so);
    recSess = await ort.InferenceSession.create(o.rec, so);
    const lines = String(o.dict).replace(/\r/g, '').split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    CHARS = ['blank'].concat(lines, [' ']);
  }

  // ---------------------------------------------------------------- gambar
  function makeImg(w, h) { return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; }

  // putar searah jarum jam: 90, 180, 270
  function rotate(img, deg) {
    deg = ((deg % 360) + 360) % 360;
    if (!deg) return img;
    const { width: w, height: h, data: s } = img;
    const out = deg === 180 ? makeImg(w, h) : makeImg(h, w), d = out.data, W = out.width, H = out.height;
    for (let dy = 0; dy < H; dy++) for (let dx = 0; dx < W; dx++) {
      let sx, sy;
      if (deg === 90) { sx = dy; sy = h - 1 - dx; }
      else if (deg === 270) { sx = w - 1 - dy; sy = dx; }
      else { sx = w - 1 - dx; sy = h - 1 - dy; }
      const si = (sy * w + sx) * 4, di = (dy * W + dx) * 4;
      d[di] = s[si]; d[di + 1] = s[si + 1]; d[di + 2] = s[si + 2]; d[di + 3] = 255;
    }
    return out;
  }

  function half(img) {  // rata-rata 2x2 (anti-aliasing saat perkecil banyak)
    const w = img.width >> 1, h = img.height >> 1, s = img.data, W = img.width, out = makeImg(w, h), d = out.data;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const a = ((2 * y) * W + 2 * x) * 4, b = a + 4, c = a + W * 4, e = c + 4, o = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) d[o + k] = (s[a + k] + s[b + k] + s[c + k] + s[e + k] + 2) >> 2;
      d[o + 3] = 255;
    }
    return out;
  }

  function resize(img, nw, nh) {
    while (img.width >= nw * 2 && img.height >= nh * 2) img = half(img);
    if (img.width === nw && img.height === nh) return img;
    const { width: w, height: h, data: s } = img, out = makeImg(nw, nh), d = out.data;
    const fx = w / nw, fy = h / nh;
    for (let y = 0; y < nh; y++) {
      let sy = (y + 0.5) * fy - 0.5; if (sy < 0) sy = 0;
      const y0 = Math.min(h - 1, Math.floor(sy)), y1 = Math.min(h - 1, y0 + 1), wy = sy - y0;
      for (let x = 0; x < nw; x++) {
        let sx = (x + 0.5) * fx - 0.5; if (sx < 0) sx = 0;
        const x0 = Math.min(w - 1, Math.floor(sx)), x1 = Math.min(w - 1, x0 + 1), wx = sx - x0;
        const i00 = (y0 * w + x0) * 4, i01 = (y0 * w + x1) * 4, i10 = (y1 * w + x0) * 4, i11 = (y1 * w + x1) * 4, o = (y * nw + x) * 4;
        for (let k = 0; k < 3; k++) {
          d[o + k] = (s[i00 + k] * (1 - wx) + s[i01 + k] * wx) * (1 - wy) + (s[i10 + k] * (1 - wx) + s[i11 + k] * wx) * wy;
        }
        d[o + 3] = 255;
      }
    }
    return out;
  }

  function limitSize(img, maxSide) {
    const m = Math.max(img.width, img.height);
    if (m <= maxSide) return img;
    const r = maxSide / m;
    return resize(img, Math.max(1, Math.round(img.width * r)), Math.max(1, Math.round(img.height * r)));
  }

  // ---------------------------------------------------------------- barcode
  const RE_ID = /^B[A-Z]{0,4}\d{12,25}$/;
  const RE_PN = /^[A-Z0-9]{2,8}(-[A-Z0-9]{1,8}){1,4}$/;
  const RE_BAT = /^\d{10}$/;
  const RE_SUPP = /^[A-Z]{1,4}\d{6,10}-\d{1,3}$/;
  const RE_SUPP2 = /^[A-Z]{1,4}[0-9][0-9A-Z]{5,16}$/;
  const RE_DATEISH = /^(19|20)\d{2}-\d{1,2}-\d{1,2}$/;

  function toImageData(img) {
    if (typeof ImageData !== 'undefined') {
      try { return new ImageData(img.data, img.width, img.height); } catch (e) { /* lanjut */ }
    }
    return img;
  }

  async function readCodes(img) {
    const found = []; const seen = new Set();
    const tries = [
      { img, bin: 'LocalAverage' },
      { img, bin: 'GlobalHistogram' },
    ];
    const add = (res, scale) => {
      for (const r of res) {
        if (!r.isValid || !r.text) continue;
        const t = r.text.trim();
        if (seen.has(t)) continue;
        seen.add(t);
        found.push({ text: t, format: r.format, orientation: r.orientation, position: scalePos(r.position, scale) });
      }
    };
    const opts = (bin) => ({ tryHarder: true, tryRotate: true, tryInvert: false, tryDownscale: true, binarizer: bin, maxNumberOfSymbols: 12,
      formats: ['Code128', 'Code39', 'Code93', 'QRCode', 'DataMatrix', 'EAN-13', 'ITF'] });
    for (const t of tries) {
      add(await zx.readBarcodes(toImageData(t.img), opts(t.bin)), 1);
      if (found.some(f => RE_ID.test(f.text))) break;
    }
    if (!found.some(f => RE_ID.test(f.text))) {  // coba ukuran lain
      for (const sc of [0.5, 1.5]) {
        if (Math.max(img.width, img.height) * sc > 3000) continue;
        const im2 = resize(img, Math.round(img.width * sc), Math.round(img.height * sc));
        add(await zx.readBarcodes(toImageData(im2), opts('LocalAverage')), sc);
        if (found.some(f => RE_ID.test(f.text))) break;
      }
    }
    return found;
  }
  function scalePos(p, sc) {
    if (!p) return null;
    const f = q => ({ x: q.x / sc, y: q.y / sc });
    return { topLeft: f(p.topLeft), topRight: f(p.topRight), bottomRight: f(p.bottomRight), bottomLeft: f(p.bottomLeft) };
  }
  // orientasi barcode -> putaran searah jarum jam agar teks tegak
  function rotFromOrientation(o) {
    if (o === undefined || o === null || isNaN(o)) return null;
    const n = (((Math.round(o / 90) * 90) % 360) + 360) % 360;
    return n === 0 ? 0 : (n === 90 ? 270 : (n === 180 ? 180 : 90));
  }

  // ---------------------------------------------------------------- deteksi teks (DB)
  async function detect(img) {
    const { width: w, height: h } = img;
    let r = 1;
    if (Math.max(w, h) > 1600) r = 1600 / Math.max(w, h);
    if (Math.min(w, h) * r < 736) r = 736 / Math.min(w, h);
    const nw = Math.max(32, Math.round(w * r / 32) * 32), nh = Math.max(32, Math.round(h * r / 32) * 32);
    const im = resize(img, nw, nh), N = nw * nh, t = new Float32Array(3 * N), s = im.data;
    for (let i = 0; i < N; i++) {
      t[i] = s[i * 4] / 127.5 - 1; t[N + i] = s[i * 4 + 1] / 127.5 - 1; t[2 * N + i] = s[i * 4 + 2] / 127.5 - 1;
    }
    const feeds = {}; feeds[detSess.inputNames[0]] = new ort.Tensor('float32', t, [1, 3, nh, nw]);
    const out = await detSess.run(feeds);
    const prob = out[detSess.outputNames[0]].data;
    const boxes = dbPost(prob, nw, nh);
    const sx = w / nw, sy = h / nh;
    for (const b of boxes) b.pts = b.pts.map(p => ({ x: Math.min(w, Math.max(0, p.x * sx)), y: Math.min(h, Math.max(0, p.y * sy)) }));
    return boxes;
  }

  function dbPost(prob, w, h) {
    const N = w * h, m = new Uint8Array(N);
    for (let i = 0; i < N; i++) m[i] = prob[i] > 0.3 ? 1 : 0;
    const dm = new Uint8Array(N);  // dilasi 2x2
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      dm[i] = m[i] | (x > 0 ? m[i - 1] : 0) | (y > 0 ? m[i - w] : 0) | (x > 0 && y > 0 ? m[i - w - 1] : 0);
    }
    const lab = new Int32Array(N), stack = new Int32Array(N), boxes = [];
    let cur = 0;
    for (let i0 = 0; i0 < N; i0++) {
      if (!dm[i0] || lab[i0]) continue;
      cur++; let sp = 0; stack[sp++] = i0; lab[i0] = cur;
      const pts = [];
      while (sp) {
        const i = stack[--sp]; pts.push(i);
        const x = i % w, y = (i - x) / w;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const j = yy * w + xx;
          if (dm[j] && !lab[j]) { lab[j] = cur; stack[sp++] = j; }
        }
      }
      if (pts.length < 4 || boxes.length >= 1000) continue;
      const b = rectOf(pts, w, prob, h);
      if (b) boxes.push(b);
    }
    return boxes;
  }

  function rectOf(pts, w, prob, h) {
    let mx = 0, my = 0;
    for (const i of pts) { mx += i % w; my += (i / w) | 0; }
    mx /= pts.length; my /= pts.length;
    let cxx = 0, cyy = 0, cxy = 0;
    for (const i of pts) { const dx = i % w - mx, dy = ((i / w) | 0) - my; cxx += dx * dx; cyy += dy * dy; cxy += dx * dy; }
    let th = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    let ux = Math.cos(th), uy = Math.sin(th);
    // sumbu x = yang paling mendatar, arah ke kanan
    if (Math.abs(ux) < Math.abs(uy)) { const t = ux; ux = -uy; uy = t; }
    if (ux < 0) { ux = -ux; uy = -uy; }
    const vx = -uy, vy = ux;   // sumbu y ke bawah
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const i of pts) {
      const dx = i % w - mx, dy = ((i / w) | 0) - my, a = dx * ux + dy * uy, b = dx * vx + dy * vy;
      if (a < a0) a0 = a; if (a > a1) a1 = a; if (b < b0) b0 = b; if (b > b1) b1 = b;
    }
    a0 -= 0.5; a1 += 0.5; b0 -= 0.5; b1 += 0.5;
    let la = a1 - a0, lb = b1 - b0;
    if (Math.min(la, lb) < 3) return null;
    // skor rata-rata prob di dalam persegi
    const corner = (a, b) => ({ x: mx + a * ux + b * vx, y: my + a * uy + b * vy });
    const c4 = [corner(a0, b0), corner(a1, b0), corner(a1, b1), corner(a0, b1)];
    let xmin = Math.max(0, Math.floor(Math.min(...c4.map(p => p.x)))), xmax = Math.min(w - 1, Math.ceil(Math.max(...c4.map(p => p.x))));
    let ymin = Math.max(0, Math.floor(Math.min(...c4.map(p => p.y)))), ymax = Math.min(h - 1, Math.ceil(Math.max(...c4.map(p => p.y))));
    let sum = 0, cnt = 0;
    for (let y = ymin; y <= ymax; y++) for (let x = xmin; x <= xmax; x++) {
      const dx = x - mx, dy = y - my, a = dx * ux + dy * uy, b = dx * vx + dy * vy;
      if (a >= a0 && a <= a1 && b >= b0 && b <= b1) { sum += prob[y * w + x]; cnt++; }
    }
    if (!cnt || sum / cnt < 0.5) return null;
    // unclip (rasio 1.6)
    const d = (la * lb * 1.6) / (2 * (la + lb));
    a0 -= d; a1 += d; b0 -= d; b1 += d; la = a1 - a0; lb = b1 - b0;
    if (Math.min(la, lb) < 5) return null;
    return { pts: [corner(a0, b0), corner(a1, b0), corner(a1, b1), corner(a0, b1)], score: sum / cnt };
  }

  // potong kotak miring dari gambar asli (sampling bilinear)
  function cropQuad(img, q) {
    const [p0, p1, , p3] = q;
    const W = Math.max(1, Math.round(Math.hypot(p1.x - p0.x, p1.y - p0.y)));
    const H = Math.max(1, Math.round(Math.hypot(p3.x - p0.x, p3.y - p0.y)));
    const ax = (p1.x - p0.x) / W, ay = (p1.y - p0.y) / W, bx = (p3.x - p0.x) / H, by = (p3.y - p0.y) / H;
    const out = makeImg(W, H), d = out.data, s = img.data, iw = img.width, ih = img.height;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      let x = p0.x + (i + 0.5) * ax + (j + 0.5) * bx - 0.5, y = p0.y + (i + 0.5) * ay + (j + 0.5) * by - 0.5;
      x = Math.min(iw - 1, Math.max(0, x)); y = Math.min(ih - 1, Math.max(0, y));
      const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(iw - 1, x0 + 1), y1 = Math.min(ih - 1, y0 + 1), wx = x - x0, wy = y - y0;
      const o = (j * W + i) * 4;
      for (let k = 0; k < 3; k++) {
        d[o + k] = (s[(y0 * iw + x0) * 4 + k] * (1 - wx) + s[(y0 * iw + x1) * 4 + k] * wx) * (1 - wy) +
                   (s[(y1 * iw + x0) * 4 + k] * (1 - wx) + s[(y1 * iw + x1) * 4 + k] * wx) * wy;
      }
      d[o + 3] = 255;
    }
    return (H / W >= 1.5) ? rotate(out, 270) : out;
  }

  // ---------------------------------------------------------------- pengenalan teks (CTC)
  async function recognize(crops) {
    const res = new Array(crops.length);
    const order = crops.map((c, i) => i).sort((a, b) => crops[a].width / crops[a].height - crops[b].width / crops[b].height);
    for (let s = 0; s < order.length; s += 6) {
      const idx = order.slice(s, s + 6);
      let maxR = 320 / 48;
      for (const i of idx) maxR = Math.max(maxR, crops[i].width / crops[i].height);
      const W = Math.min(3200, Math.floor(48 * maxR)), n = idx.length, plane = 48 * W;
      const t = new Float32Array(n * 3 * plane);  // padding 0
      idx.forEach((ci, k) => {
        const c = crops[ci];
        const rw = Math.max(1, Math.min(W, Math.ceil(48 * c.width / c.height)));
        const im = resize(c, rw, 48), sd = im.data, base = k * 3 * plane;
        for (let y = 0; y < 48; y++) for (let x = 0; x < rw; x++) {
          const si = (y * rw + x) * 4, o = y * W + x;
          t[base + o] = sd[si] / 127.5 - 1; t[base + plane + o] = sd[si + 1] / 127.5 - 1; t[base + 2 * plane + o] = sd[si + 2] / 127.5 - 1;
        }
      });
      const feeds = {}; feeds[recSess.inputNames[0]] = new ort.Tensor('float32', t, [n, 3, 48, W]);
      const out = (await recSess.run(feeds))[recSess.outputNames[0]];
      const [, T, C] = out.dims, p = out.data;
      idx.forEach((ci, k) => {
        let text = '', ps = [], last = -1;
        for (let tt = 0; tt < T; tt++) {
          const off = (k * T + tt) * C; let bi = 0, bv = -1;
          for (let c = 0; c < C; c++) if (p[off + c] > bv) { bv = p[off + c]; bi = c; }
          if (bi !== 0 && bi !== last) { text += CHARS[bi] || ''; ps.push(bv); }
          last = bi;
        }
        res[ci] = { text, score: ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : 0, minp: ps.length ? Math.min(...ps) : 0 };
      });
    }
    return res;
  }

  async function ocrLines(img) {
    const boxes = await detect(img);
    if (!boxes.length) { const e = []; e.vfrac = 0; return e; }
    const crops = boxes.map(b => cropQuad(img, b.pts));
    const rec = await recognize(crops);
    const lines = [];
    boxes.forEach((b, i) => {
      const r = rec[i]; if (!r || !r.text.trim() || r.score < 0.5) return;
      const xs = b.pts.map(p => p.x), ys = b.pts.map(p => p.y);
      const y0 = Math.min(...ys), y1 = Math.max(...ys);
      lines.push({ text: r.text.trim(), score: r.score, minp: r.minp, x0: Math.min(...xs), x1: Math.max(...xs), y0, y1, cy: (y0 + y1) / 2, h: y1 - y0 });
    });
    lines.sort((a, b) => a.cy - b.cy || a.x0 - b.x0);
    // porsi kotak teks yang tegak (vertikal): tinggi -> arah foto salah (miring 90 derajat)
    let vert = 0, n = 0;
    for (const b of boxes) {
      const W = Math.hypot(b.pts[1].x - b.pts[0].x, b.pts[1].y - b.pts[0].y), H = Math.hypot(b.pts[3].x - b.pts[0].x, b.pts[3].y - b.pts[0].y);
      if (Math.max(W, H) < 24) continue;
      n++; if (H / W >= 1.5) vert++;
    }
    lines.vfrac = n ? vert / n : 0;
    return lines;
  }

  // ---------------------------------------------------------------- penguraian isi label
  const KEYS = ['生产日期', '供应商批次', '批次', 'P/N', 'Goods', 'Label', 'Vendor', 'Date', 'CATL'];
  function keyScore(lines) { return KEYS.reduce((n, k) => n + (lines.some(l => l.text.includes(k)) ? 1 : 0), 0); }

  function groupRows(lines) {
    const rows = [];
    for (const l of lines) {
      let r = rows.find(r => Math.abs(r.cy - l.cy) < 0.55 * Math.min(r.h, l.h));
      if (!r) { r = { cy: l.cy, h: l.h, items: [] }; rows.push(r); }
      r.items.push(l);
      r.cy = r.items.reduce((a, b) => a + b.cy, 0) / r.items.length;
      r.h = Math.max(...r.items.map(x => x.h));
    }
    rows.sort((a, b) => a.cy - b.cy);
    for (const r of rows) {
      r.items.sort((a, b) => a.x0 - b.x0);
      r.text = r.items.map(x => x.text).join(' ');
      r.minp = Math.min(...r.items.map(x => x.minp));
    }
    return rows;
  }

  const nz = s => s.replace(/\s+/g, '');
  // perbaiki salah baca huruf -> angka di bagian yang harusnya angka
  const digitsFix = s => s.replace(/[OoQDU]/g, '0').replace(/[Il|!i]/g, '1').replace(/[Zz]/g, '2').replace(/[S]/g, '5').replace(/[B]/g, '8').replace(/[G]/g, '6');
  const KW_BATCH = /(B\/?N|[8B]\/N|批次|批|次B)/;
  const KW_SUPP = /(供应|应商|商批|Vendor|endor|ndor|供|肉府)/;
  const KW_PN = /(P\/?[NM]|物料P|料P|PAN|\/N;)/;
  const KW_PROD = /(生产|产日|Product|Porduct|Parduct|Poduct|roduct|rduct|Prod)/i;
  const KW_EXP = /(有效|效日|Expire|xpire|xpired|Exp|pired|plred|nired)/i;
  const KW_ID_LIKE = /\d{12,}/;

  // nilai kandidat dari item-item baris (setelah buang kata kunci & titik dua)
  function valueTexts(row, kwRe) {
    const out = [];
    for (const it of row.items) {
      let t = it.text;
      if (kwRe && kwRe.test(t)) {          // "物料P/N: MD-APG..." -> ambil sesudah titik dua
        const parts = t.split(/[：:;；]/);
        if (parts.length < 2) continue;
        t = parts.slice(1).join(':');
      }
      t = t.replace(/^[：:;；.\s]+/, '').trim();
      if (t) out.push({ t, minp: it.minp, score: it.score, x0: it.x0 });
    }
    return out;
  }

  // tahun harus diawali awal teks / bukan huruf-angka (supaya 'WH20260820-3' tidak dianggap tanggal)
  const DATE_RE = /(?:^|[^A-Za-z0-9])([2Z5][0-9OoIlZ]{3})\s*[.\-/,，。:·]?\s*([0-9OoIl]{1,2})\s*[.\-/,，。:·]\s*([0-9OoIl]{1,2})(?![0-9A-Za-z])/g;
  const DATE_RE8 = /(?:^|[\s:：])(20[0-9]{2})([01][0-9])([0-3][0-9])(?![0-9A-Za-z\-])/g;   // 20261030
  const DATE_RE7 = /(?:^|[^A-Za-z0-9])([2Z][0-9OoIlZ]{3})\s*[.\-/,，。:·]\s*([01][0-9])([0-3][0-9])(?![0-9A-Za-z])/g; // 2026.1108
  function findDates(text) {
    const out = [];
    if (KW_ID_LIKE.test(text.replace(/\s/g, '')) && !/[.\-/,:]/.test(text)) return out;
    const push = (Y, M, D, raw) => {
      const y = +digitsFix(Y), mo = +digitsFix(M), d = +digitsFix(D);
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) out.push({ y, mo, d, fixed: /[^0-9]/.test(Y + M + D), yearOk: y >= 2015 && y <= 2045, raw });
    };
    let m;
    DATE_RE.lastIndex = 0;
    while ((m = DATE_RE.exec(text))) { push(m[1], m[2], m[3], m[0]); if (DATE_RE.lastIndex > 0) DATE_RE.lastIndex--; }
    if (!out.length) { DATE_RE7.lastIndex = 0; while ((m = DATE_RE7.exec(text))) push(m[1], m[2], m[3], m[0]); }
    if (!out.length) { DATE_RE8.lastIndex = 0; while ((m = DATE_RE8.exec(text))) push(m[1], m[2], m[3], m[0]); }
    return out;
  }
  const fmtDate = x => `${x.y}.${String(x.mo).padStart(2, '0')}.${String(x.d).padStart(2, '0')}`;
  const dnum = x => Date.UTC(x.y, x.mo - 1, x.d) / 86400000;

  function parse(lines, codes) {
    const data = {}, src = {}, conf = {}, cap = {};
    // capped = nilai berasal dari tebakan/perbaikan huruf -> tidak boleh dianggap 'yakin' walau dibaca ulang
    const set = (k, v, s, c, capped) => { if (v && !data[k]) { data[k] = v; src[k] = s; conf[k] = Math.max(0, Math.min(capped ? 0.89 : 1, c)); if (capped) cap[k] = true; } };
    for (const c of codes) {
      const t = c.text;
      if (RE_ID.test(t)) set('id', t, 'barcode', 1);
      else if (RE_BAT.test(t)) set('batch', t, 'barcode', 1);
      else if (RE_SUPP.test(t)) set('supp', t, 'barcode', 1);
      else if (RE_PN.test(t) && !RE_DATEISH.test(t)) set('pn', t, 'barcode', 1);
    }
    const rows = groupRows(lines);
    const camRow = r => /(pukul|POCO|Desember|December|Pro\s?5G)/i.test(r.text) || /20\d{2}\D{1,2}\d{1,2}\D{1,2}\d{1,2}\s+\d{1,2}[:.]\d{2}/.test(r.text);

    // --- ID (cadangan dari teks)
    const idFromText = () => {
      for (const l of lines) {
        const t = nz(l.text).toUpperCase().replace(/^8/, 'B');
        const m = t.match(/^(B[A-Z]{0,4})([0-9OIlSZDQ]{12,25})$/);
        if (m) { const v = m[1].replace(/C$/, 'G') + digitsFix(m[2]); if (RE_ID.test(v)) return { v, c: Math.min(l.minp, v === t ? 1 : 0.8), fixed: v !== t, l }; }
      }
      return null;
    };
    const idt = idFromText();
    if (!data.id && idt) set('id', idt.v, 'teks', idt.c, idt.fixed);

    // --- P/N
    if (!data.pn) {
      const cands = [];
      rows.forEach((r, ri) => {
        if (!KW_PN.test(r.text) || /B\/N|批次/.test(r.text)) return;
        for (const v of valueTexts(r, KW_PN)) {
          let t = v.t.toUpperCase().split(/版本|版|本[：:]/)[0].trim();
          const variants = [t.replace(/\s+/g, '-'), nz(t)];
          for (const [k, x] of variants.entries()) {
            const y = x.replace(/[^A-Z0-9\-]/g, '');
            const okPN = RE_PN.test(y) && !RE_DATEISH.test(y) && y.length >= 6 && !RE_BAT.test(y) && (/[A-Z]/.test(y) || /^\d{3,}-\d{2,}/.test(y));
            if (okPN) { const sp = k === 0 && /\s/.test(t); cands.push({ t: y, c: sp ? Math.min(v.minp, 0.8) : v.minp, cap: sp }); break; }
          }
        }
      });
      if (!cands.length) for (const l of lines) {
        const t = nz(l.text).toUpperCase();
        if (RE_PN.test(t) && !RE_DATEISH.test(t) && /[A-Z]/.test(t) && /\d/.test(t) && t.length >= 8 && !/^BN-/.test(t)) { cands.push({ t, c: Math.min(l.minp, 0.85), cap: true }); break; }
      }
      cands.sort((a, b) => b.t.length - a.t.length || b.c - a.c);
      if (cands.length) set('pn', cands[0].t, 'teks', cands[0].c, cands[0].cap);
    }

    // --- Batch
    if (!data.batch) {
      const pick = (r) => {
        for (const v of valueTexts(r, null)) {
          for (const tok of v.t.split(/[\s：:;]+/)) {
            const m = tok.match(/([0-9OoIlDU]{10})(?![0-9])/);
            if (m && /^[0-9OoIlDU]{10}$/.test(m[1]) && (m[1].match(/[0-9]/g) || []).length >= 8) {
              const vv = digitsFix(m[1]);
              if (RE_BAT.test(vv) && (!data.id || !data.id.includes(vv) || /^00/.test(vv))) return { v: vv, c: vv === m[1] ? v.minp : Math.min(v.minp, 0.8), cap: vv !== m[1] };
            }
          }
        }
        return null;
      };
      let p = null;
      for (const r of rows) if (KW_BATCH.test(r.text) && !KW_SUPP.test(r.text)) { p = pick(r); if (p) break; }
      if (!p) for (const l of lines) { const t = nz(l.text); if (/^[0-9]{10}$/.test(t)) { p = { v: t, c: Math.min(l.minp, 0.85), cap: true }; break; } }
      if (p) set('batch', p.v, 'teks', p.c, p.cap);
    }

    // --- Supplier batch
    if (!data.supp) {
      const cand = [];
      rows.forEach((r, ri) => {
        const isKw = KW_SUPP.test(r.text) || (/批次/.test(r.text) && !/B\/?N|[8B]\/N/.test(r.text));
        if (!isKw) return;
        [[r, 0], [rows[ri + 1], 1], [rows[ri - 1], 2]].forEach(([rr, dist]) => {
          if (!rr) return;
          for (const v of valueTexts(rr, KW_SUPP)) {
            for (const tok of [nz(v.t), ...v.t.split(/\s+/)]) {
              const t = tok.toUpperCase().replace(/[^A-Z0-9\-]/g, '');
              if (t.length < 6 || !/\d{3}/.test(t) || /^(VENDOR|BN)/.test(t)) continue;
              if (t === data.id || RE_BAT.test(t) || (findDates(tok).length && !RE_SUPP.test(t) && !RE_SUPP2.test(t)) || /^\d+$/.test(t) || /^(QTY|KG)/.test(t)) continue;
              if (RE_SUPP.test(t) || RE_SUPP2.test(t)) { cand.push({ t, c: v.minp, d: dist }); break; }
            }
          }
        });
      });
      cand.sort((a, b) => a.d - b.d || b.t.length - a.t.length || b.c - a.c);
      if (cand.length) set('supp', cand[0].t, 'teks', cand[0].c);
      else for (const l of lines) { const t = nz(l.text).toUpperCase(); if (RE_SUPP.test(t)) { set('supp', t, 'teks', Math.min(l.minp, 0.85), true); break; } }
    }

    // --- Tanggal produksi (tanggal kedaluwarsa dipakai hanya untuk memeriksa)
    {
      // potongan teks yang berbentuk ID / Supplier Batch / Batch / P/N tidak boleh dibaca sebagai tanggal
      const notDateItem = it => { const t = nz(it.text).toUpperCase(); return RE_ID.test(t) || /[A-Z]{1,4}\d{6,}/.test(t) || /^\d{10}$/.test(t) || KW_PN.test(it.text); };
      const usable = rows.filter(r => !camRow(r));
      const cands = [];
      usable.forEach((r, i) => {
        const ds = findDates(r.items.filter(it => !notDateItem(it)).map(it => it.text).join(' '));
        if (!ds.length) return;
        let kind = '?';
        const nxt = usable[i + 1] ? usable[i + 1].text : '';
        if (KW_EXP.test(r.text)) kind = 'exp';
        else if (KW_PROD.test(r.text)) kind = 'prod';
        else if (/(Product|Porduct|Parduct|roduct|rduct)/i.test(nxt)) kind = 'prod2';
        else if (/(Expire|xpire|pired)/i.test(nxt)) kind = 'exp';
        for (const d of ds) cands.push({ d, kind, i, c: r.minp });
      });
      let prod = cands.find(x => x.kind === 'prod') || cands.find(x => x.kind === 'prod2'), heur = false;
      const exp = cands.find(x => x.kind === 'exp' && x.d.yearOk);
      const unk = cands.filter(x => x.kind === '?');
      if (!prod && unk.length >= 2) {           // tanpa kata kunci: tanggal atas = produksi
        const u = unk.slice().sort((a, b) => a.i - b.i);
        if (u[0].d.yearOk && u[1].d.yearOk && dnum(u[1].d) > dnum(u[0].d)) { prod = u[0]; heur = true; }
      }
      if (!prod && exp && unk.length === 1 && unk[0].d.yearOk && dnum(unk[0].d) < dnum(exp.d)) { prod = unk[0]; heur = true; }
      if (prod) {
        let d = Object.assign({}, prod.d), c = prod.c, capped = heur || !!d.fixed;
        if (!d.yearOk && exp) {               // tahun salah baca (mis. 2328) -> perbaiki dari tgl kedaluwarsa bila cocok
          for (const y of [exp.d.y - 1, exp.d.y]) {
            const g = dnum(exp.d) - dnum({ y, mo: d.mo, d: d.d });
            if (g >= 300 && g <= 400) { d.y = y; d.yearOk = true; capped = true; break; }
          }
        }
        if (d.yearOk) {
          if (exp) {   // masa simpan harus masuk akal (label CATL: 360 hari)
            const gap = dnum(exp.d) - dnum(d);
            if (!((gap >= 300 && gap <= 400) || (gap >= 700 && gap <= 740))) capped = true;
          }
          set('date', fmtDate(d), 'teks', capped ? Math.min(c, 0.85) : c, capped);
        }
      }
      if (exp) data._exp = fmtDate(exp.d);
    }
    return { data, src, conf, cap };
  }

  // ---------------------------------------------------------------- koreksi antar-label (1 container / 1 sesi)
  function lev(a, b) {
    a = String(a); b = String(b);
    const m = a.length, n = b.length, d = Array.from({ length: m + 1 }, (_, i) => [i].concat(new Array(n).fill(0)));
    for (let j = 1; j <= n; j++) d[0][j] = j;
    for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[m][n];
  }
  const OKC = 0.9;
  // recs: [{base:{data,src,conf,cap}, ...}] -> mengisi r.data/src/conf (+ r.flag, r.orig). Aman dijalankan berulang.
  // Prinsip: nilai yang YAKIN tidak pernah diubah; yang ragu boleh dikoreksi dari mayoritas label lain (ditandai 'koreksi');
  // ketidakcocokan selalu DITANDAI, bukan disembunyikan; ID tidak pernah dikarang.
  function refineSession(recs) {
    const F5 = ['id', 'batch', 'pn', 'supp', 'date'];
    for (const r of recs) {
      if (!r.base) r.base = { data: Object.assign({}, r.data || {}), src: Object.assign({}, r.src || {}), conf: Object.assign({}, r.conf || {}) };
      r.data = Object.assign({}, r.base.data); r.src = Object.assign({}, r.base.src); r.conf = Object.assign({}, r.base.conf);
      r.orig = {}; r.flag = {};
    }
    const good = (r, f) => !!r.data[f] && (r.src[f] === 'barcode' || r.src[f] === 'manual' || (r.src[f] !== 'koreksi' && (r.conf[f] || 0) >= OKC));
    const counts = (list, f) => { const m = new Map(); for (const r of list) if (good(r, f)) m.set(r.data[f], (m.get(r.data[f]) || 0) + 1); return m; };
    const majority = (list, f) => { const c = [...counts(list, f).entries()].sort((a, b) => b[1] - a[1]); return c.length ? { v: c[0][0], n: c[0][1], second: c[1] ? c[1][1] : 0 } : null; };
    const fixable = (r, f) => r.data[f] && !good(r, f) && r.src[f] !== 'manual' && r.src[f] !== 'barcode';
    const fix = (r, f, v) => { if (!fixable(r, f) || r.data[f] === v) return; r.orig[f] = r.data[f]; r.data[f] = v; r.src[f] = 'koreksi'; r.conf[f] = 0.89; };
    const near = (a, b, maxD, f) => lev(a, b) <= maxD || (f === 'pn' && a.length >= 8 && b.endsWith(a));
    const okByMajority = {};   // r.id|f -> nilai ragu tapi sama persis dengan mayoritas yakin -> tidak perlu ditandai
    const mark = (r, f) => { okByMajority[(r.id || recs.indexOf(r)) + '|' + f] = true; };
    const isOkByMajority = (r, f) => !!okByMajority[(r.id || recs.indexOf(r)) + '|' + f];

    // 1) ID dari tulisan: TIDAK pernah diubah. Ditandai cek bila ragu atau bentuknya beda dengan ID barcode.
    {
      const sure = recs.filter(r => r.data.id && (r.src.id === 'barcode' || r.src.id === 'manual')).map(r => r.data.id);
      const L = sure.length ? sure[0].length : 0, same = sure.filter(s => s.length === L);
      const tail = 6;   // 6 digit terakhir = nomor urut (boleh beda)
      const constPos = [];
      if (same.length >= 10) for (let i = 0; i < L - tail; i++) if (same.every(s => s[i] === same[0][i])) constPos.push(i);
      for (const r of recs) {
        if (!r.data.id || r.src.id === 'barcode' || r.src.id === 'manual') continue;
        const id = r.data.id;
        const shapeBad = same.length >= 3 && (id.length !== L || constPos.some(i => id[i] !== same[0][i]));
        if (shapeBad || (r.conf.id || 0) < 0.97 || (r.base.cap && r.base.cap.id)) r.flag.id = 'cek';
      }
    }
    // 2) P/N: umumnya sama untuk semua label
    {
      const mj = majority(recs, 'pn');
      if (mj && mj.n >= 2) for (const r of recs) {
        if (!r.data.pn) continue;
        if (r.data.pn === mj.v) { if (!good(r, 'pn') && mj.n >= 3) mark(r, 'pn'); continue; }
        if (fixable(r, 'pn') && near(r.data.pn, mj.v, 3, 'pn')) fix(r, 'pn', mj.v);
      }
    }
    // 3) batch ragu: supplier yakin yang sama -> batch yang sama; atau selisih 1 digit dari batch besar yang tunggal
    {
      const bySupp = new Map();
      for (const r of recs) if (good(r, 'supp') && good(r, 'batch')) {
        const k = r.data.supp; if (!bySupp.has(k)) bySupp.set(k, new Map());
        const m = bySupp.get(k); m.set(r.data.batch, (m.get(r.data.batch) || 0) + 1);
      }
      const bc = counts(recs, 'batch');
      for (const r of recs) {
        // batch yakin tapi tunggal, padahal supplier-nya milik batch lain yang besar -> tandai (tidak diubah)
        if (good(r, 'batch') && r.src.batch !== 'manual' && r.src.batch !== 'barcode' && (bc.get(r.data.batch) || 0) <= 1 && good(r, 'supp') && bySupp.has(r.data.supp)) {
          const [bv, bn] = [...bySupp.get(r.data.supp).entries()].sort((a, b) => b[1] - a[1])[0];
          if (bv !== r.data.batch && bn >= 3) r.flag.batch = 'beda';
        }
        if (!fixable(r, 'batch')) { if (r.data.batch && !good(r, 'batch') && (bc.get(r.data.batch) || 0) >= 3) mark(r, 'batch'); continue; }
        if ((bc.get(r.data.batch) || 0) >= 2) { mark(r, 'batch'); continue; }   // sama dengan batch yang sudah dikenal
        let target = null;
        if (good(r, 'supp') && bySupp.has(r.data.supp)) {
          const [bv, bn] = [...bySupp.get(r.data.supp).entries()].sort((a, b) => b[1] - a[1])[0];
          if (bv !== r.data.batch && bn >= 3 && lev(bv, r.data.batch) <= 2) target = bv;
        }
        if (!target) {
          const ds = [...bc.entries()].filter(([, n]) => n >= 3).map(([v]) => ({ v, d: lev(v, r.data.batch) })).sort((a, b) => a.d - b.d);
          if (ds.length && ds[0].d === 1 && (!ds[1] || ds[1].d > 2)) target = ds[0].v;
        }
        if (target) fix(r, 'batch', target);
      }
    }
    // 4) supplier & tanggal: seragam dalam 1 batch (hanya nilai ragu yang dikoreksi)
    const byBatch = new Map();
    for (const r of recs) if (r.data.batch) { if (!byBatch.has(r.data.batch)) byBatch.set(r.data.batch, []); byBatch.get(r.data.batch).push(r); }
    for (const list of byBatch.values()) for (const [f, d] of [['supp', 3], ['date', 2]]) {
      const mj = majority(list, f);
      if (!mj || mj.n < 2) continue;
      for (const r of list) {
        if (!r.data[f]) continue;
        if (r.data[f] === mj.v) { if (!good(r, f) && mj.n >= 3 && good(r, 'batch')) mark(r, f); continue; }
        if (fixable(r, f) && (mj.n >= 3 || mj.second === 0) && near(r.data[f], mj.v, d, f)) fix(r, f, mj.v);
      }
    }
    // 5) tandai
    for (const r of recs) for (const f of F5) {
      if (!r.data[f] || r.flag[f]) continue;
      if (r.src[f] === 'koreksi') r.flag[f] = 'koreksi';
      else if (!good(r, f) && !isOkByMajority(r, f)) r.flag[f] = 'cek';
    }
    for (const list of byBatch.values()) for (const f of ['supp', 'date']) {
      const mj = majority(list, f); if (!mj || mj.n < 3) continue;
      for (const r of list) if (r.data[f] && r.data[f] !== mj.v && r.src[f] !== 'manual') {
        if (!r.flag[f] || r.flag[f] === 'cek') r.flag[f] = 'beda';
        if (r.src.batch !== 'barcode' && r.src.batch !== 'manual' && !r.flag.batch) r.flag.batch = 'cek';   // mungkin batch-nya yang salah baca
      }
    }
    { const mj = majority(recs, 'pn');
      if (mj && mj.n >= 3) for (const r of recs) if (r.data.pn && r.data.pn !== mj.v && (!r.flag.pn || r.flag.pn === 'cek') && r.src.pn !== 'manual') r.flag.pn = 'beda'; }
    for (const r of recs) if (r.base.idWarn && r.data.id && r.src.id !== 'manual') { r.flag.id = r.flag.id === 'dobel' ? 'dobel' : 'cek'; }
    const ids = new Map();
    for (const r of recs) if (r.data.id) ids.set(r.data.id, (ids.get(r.data.id) || 0) + 1);
    for (const r of recs) if (r.data.id && ids.get(r.data.id) > 1) r.flag.id = 'dobel';
    return recs;
  }

  // ---------------------------------------------------------------- utama
  function cropRect(img, x0, y0, x1, y1) {
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(img.width, Math.ceil(x1)); y1 = Math.min(img.height, Math.ceil(y1));
    const w = x1 - x0, h = y1 - y0;
    if (w < 8 || h < 8) return null;
    const out = makeImg(w, h);
    for (let y = 0; y < h; y++) out.data.set(img.data.subarray(((y0 + y) * img.width + x0) * 4, ((y0 + y) * img.width + x1) * 4), y * w * 4);
    return out;
  }

  // kontras lokal (meratakan silau / teks pudar)
  function enhance(img) {
    const { width: w, height: h, data: s } = img, N = w * h, g = new Float32Array(N);
    for (let i = 0; i < N; i++) g[i] = 0.299 * s[i * 4] + 0.587 * s[i * 4 + 1] + 0.114 * s[i * 4 + 2];
    const I = new Float64Array((w + 1) * (h + 1)), I2 = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) { let a = 0, b = 0; for (let x = 0; x < w; x++) { const v = g[y * w + x]; a += v; b += v * v;
      I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + a; I2[(y + 1) * (w + 1) + x + 1] = I2[y * (w + 1) + x + 1] + b; } }
    const R = Math.max(8, Math.round(Math.max(w, h) / 60)), out = makeImg(w, h), d = out.data;
    for (let y = 0; y < h; y++) { const ya = Math.max(0, y - R), yb = Math.min(h, y + R + 1);
      for (let x = 0; x < w; x++) { const xa = Math.max(0, x - R), xb = Math.min(w, x + R + 1), n = (yb - ya) * (xb - xa);
        const S = I[yb * (w + 1) + xb] - I[ya * (w + 1) + xb] - I[yb * (w + 1) + xa] + I[ya * (w + 1) + xa];
        const S2 = I2[yb * (w + 1) + xb] - I2[ya * (w + 1) + xb] - I2[yb * (w + 1) + xa] + I2[ya * (w + 1) + xa];
        const m = S / n, sd = Math.sqrt(Math.max(0, S2 / n - m * m));
        let v = 160 + (g[y * w + x] - m) * (60 / Math.max(12, sd));
        v = v < 0 ? 0 : v > 255 ? 255 : v; const o = (y * w + x) * 4; d[o] = d[o + 1] = d[o + 2] = v; d[o + 3] = 255; } }
    return out;
  }

  async function codesInCrop(img, box) {
    const c = cropRect(img, box[0], box[1], box[2], box[3]);
    if (!c) return [];
    const out = [];
    for (const sc of [2, 1, 3]) {
      const im = sc === 1 ? c : resize(c, Math.round(c.width * sc), Math.round(c.height * sc));
      if (im.width * im.height > 9e6) continue;
      for (const bin of ['LocalAverage', 'GlobalHistogram']) {
        const res = await zx.readBarcodes(toImageData(im), { tryHarder: true, tryRotate: false, tryInvert: false, tryDownscale: false, binarizer: bin, maxNumberOfSymbols: 4, formats: ['Code128', 'Code39', 'Code93'] });
        for (const r of res) if (r.isValid && r.text) out.push({ text: r.text.trim() });
        if (out.length) return out;
      }
    }
    return out;
  }

  async function readLabel(img, onStep) {
    const step = m => { if (onStep) onStep(m); };
    const base = limitSize(img, 2000);
    step('barcode');
    const codes = await readCodes(base);
    const idc = codes.find(c => RE_ID.test(c.text)) || codes[0];
    const r0 = idc ? rotFromOrientation(idc.orientation) : null;
    const order = [];
    for (const r of [r0 === null ? 0 : r0, 0, 90, 270, 180]) if (!order.includes(r)) order.push(r);
    let best = null;
    for (const rot of order) {
      step('teks');
      const im = rotate(base, rot);
      const lines = await ocrLines(im);
      const sc = lines.vfrac > 0.5 ? 0 : keyScore(lines);   // teks tegak = arah salah, coba putaran lain
      if (!best || sc > best.sc) best = { lines, sc, rot, im };
      if (sc >= 3 || (r0 !== null && rot === r0 && sc >= 2)) break;
    }
    const im = best.im, L = best.lines;
    // barcode terarah: ID (di atas teks ID) & P/N (barcode bawah)
    if (!codes.some(c => RE_ID.test(c.text))) {
      const l = L.find(l => /^8?B?[A-Z]{0,4}[0-9OIlSZ]{12,25}$/.test(nz(l.text).toUpperCase()) && nz(l.text).length >= 14);
      if (l) {
        const w = l.x1 - l.x0;
        step('barcode');
        codes.push(...await codesInCrop(im, [l.x0 - 0.25 * w, l.y0 - 3.5 * l.h, l.x1 + 0.25 * w, l.y0 + 0.2 * l.h]));
      }
    }
    if (!codes.some(c => RE_PN.test(c.text) && !RE_ID.test(c.text))) {
      const rows = groupRows(L);
      const a = rows.find(r => /(WBS|W450|标识)/.test(r.text)), b = rows.find(r => /(备注|备)/.test(r.text));
      if (a || b) {
        const xs = L.map(l => l.x0), xe = L.map(l => l.x1);
        const y0 = a ? a.cy - 0.5 * a.h : b.cy - 4 * b.h, y1 = b && (!a || b.cy > a.cy) ? b.cy + 0.3 * b.h : (a.cy + 5 * a.h);
        step('barcode');
        codes.push(...await codesInCrop(im, [Math.min(...xs) - 20, y0, Math.max(...xe) + 20, y1]));
      }
    }
    let p = parse(L, codes);
    // pass kedua (kontras ditingkatkan) bila ada yang kosong / ragu
    const weak = ['id', 'batch', 'pn', 'supp', 'date'].filter(f => !p.data[f] || (p.src[f] !== 'barcode' && p.conf[f] < 0.9));
    let lines2 = null;
    if (weak.length && best.sc >= 1) {
      step('teks+');
      lines2 = await ocrLines(enhance(im));
      const p2 = parse(lines2, codes);
      for (const f of weak) {
        if (p2.data[f] && (!p.data[f] || (p2.conf[f] || 0) > (p.conf[f] || 0) + 0.03)) {
          p.data[f] = p2.data[f]; p.src[f] = p2.src[f]; p.conf[f] = p2.conf[f];
          if (p2.cap[f]) p.cap[f] = true; else delete p.cap[f];
        } else if (p2.data[f] && p.data[f] === p2.data[f]) {
          // dua pembacaan sepakat -> keyakinan naik, KECUALI nilai hasil tebakan/perbaikan huruf (tetap ditandai cek)
          const capped = p.cap[f] || p2.cap[f];
          p.conf[f] = Math.min(capped ? 0.89 : 0.95, Math.max(p.conf[f], (p.conf[f] + p2.conf[f]) / 2 + 0.1));
          if (capped) p.cap[f] = true;
        }
      }
      if (!p.data._exp && p2.data._exp) p.data._exp = p2.data._exp;
    }
    // cocokkan ID barcode vs ID tertulis; deteksi foto berisi lebih dari 1 label
    p.idWarn = '';
    const ids = [...new Set(codes.filter(c => RE_ID.test(c.text)).map(c => c.text))];
    if (ids.length > 1) p.idWarn = 'Foto berisi lebih dari 1 label (' + ids.length + ' barcode ID) – foto 1 label saja';
    else if (p.src.id === 'barcode') {
      const tids = L.map(l => nz(l.text).toUpperCase()).filter(t => /^[8B][A-Z]{0,4}[0-9OIlSZ]{14,}$/.test(t));
      if (tids.length && Math.min(...tids.map(t => lev(t, p.data.id))) > 4) p.idWarn = 'Barcode ID berbeda dengan ID tertulis – cek label';
    }
    const exp = p.data._exp; delete p.data._exp;
    return Object.assign(p, { exp, codes: codes.map(c => c.text), rot: best.rot, lines: L.map(l => l.text), lines2: lines2 && lines2.map(l => l.text),
      isLabel: best.sc >= 2 || !!p.data.id, quality: best.sc });
  }

  const api = { init, readLabel, parse, refineSession, enhance, lev, rotate, resize, limitSize, ocrLines, readCodes, groupRows, RE: { RE_ID, RE_PN, RE_BAT, RE_SUPP } };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else G.CatlOCR = api;
})(typeof self !== 'undefined' ? self : globalThis);
