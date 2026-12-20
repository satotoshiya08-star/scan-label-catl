# Scan Label CATL

Aplikasi web offline: foto label pallet CATL → baca barcode (ID, P/N) & tulisan (Batch, Supplier Batch, Production Date) → unduh Excel format TJ PRIOK Warehouse Template.

- Semua pembacaan foto terjadi di perangkat (HP/laptop). Foto & data **tidak dikirim** ke server mana pun; tersimpan di browser perangkat itu sendiri.
- Setelah dibuka sekali, aplikasi tetap bisa dipakai tanpa internet.

Pustaka pihak ketiga: onnxruntime-web (MIT), zxing-wasm (MIT), ExcelJS (MIT), qrcode-generator (MIT), model PaddleOCR PP-OCRv4 (Apache-2.0).
