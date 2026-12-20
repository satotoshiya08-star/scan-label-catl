/* worker.js — membaca label di latar belakang supaya tampilan tidak macet */
/* global ort, ZXingWASM, CatlOCR */
let ready = null;

function libUrl(p) { return new URL(p, self.location.href).href; }

async function init() {
  importScripts(libUrl('lib/ort.wasm.min.js'), libUrl('lib/zxing-reader.js'), libUrl('ocr-core.js'));
  ort.env.wasm.wasmPaths = libUrl('lib/');
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)) : 1;
  ort.env.wasm.proxy = false;
  ZXingWASM.prepareZXingModule({ overrides: { locateFile: (p) => libUrl('lib/' + p) } });
  const get = async (p, kind) => {
    const r = await fetch(libUrl(p));
    if (!r.ok) throw new Error('Gagal memuat ' + p + ' (' + r.status + ')');
    return kind === 'text' ? r.text() : new Uint8Array(await r.arrayBuffer());
  };
  const [det, rec, dict] = await Promise.all([get('models/det.onnx'), get('models/rec.onnx'), get('models/dict.txt', 'text')]);
  await CatlOCR.init({ ort, zxing: ZXingWASM, det, rec, dict });
}

self.onmessage = async (ev) => {
  const m = ev.data;
  if (m.type === 'init') {
    try {
      if (!ready) ready = init();
      await ready;
      self.postMessage({ type: 'ready', threads: ort.env.wasm.numThreads });
    } catch (e) {
      ready = null;
      self.postMessage({ type: 'error', message: String(e && e.message || e) });
    }
    return;
  }
  if (m.type === 'read') {
    try {
      await ready;
      const img = { data: new Uint8ClampedArray(m.buffer), width: m.width, height: m.height };
      const t0 = Date.now();
      const r = await CatlOCR.readLabel(img, (step) => self.postMessage({ type: 'step', id: m.id, step }));
      self.postMessage({ type: 'result', id: m.id, ms: Date.now() - t0,
        result: { data: r.data, src: r.src, conf: r.conf, cap: r.cap, idWarn: r.idWarn, exp: r.exp, isLabel: r.isLabel, quality: r.quality, codes: r.codes, lines: r.lines } });
    } catch (e) {
      self.postMessage({ type: 'result', id: m.id, error: String(e && e.message || e) });
    }
  }
};
