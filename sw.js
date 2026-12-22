/* sw.js — agar aplikasi bisa dipakai offline bila dipasang di alamat https (mis. GitHub Pages). */
const CACHE = 'catl-scan-v5';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'excel.js', 'ocr-core.js', 'worker.js', 'manifest.json', 'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png',
  'lib/exceljs.min.js', 'lib/qrcode.js', 'lib/jspdf.umd.min.js', 'lib/fflate.min.js', 'lib/ort.wasm.min.js', 'lib/ort-wasm-simd-threaded.mjs', 'lib/ort-wasm-simd-threaded.wasm',
  'lib/zxing-reader.js', 'lib/zxing_reader.wasm', 'models/det.onnx', 'models/rec.onnx', 'models/dict.txt'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const big = /\.(onnx|wasm)$/.test(new URL(e.request.url).pathname);
  if (big) { e.respondWith(caches.match(e.request).then(r => r || fetch(e.request))); return; }
  e.respondWith(fetch(e.request).then(r => { const cp = r.clone(); caches.open(CACHE).then(c => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request)));
});
