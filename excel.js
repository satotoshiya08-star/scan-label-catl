/* excel.js — membuat Excel format TJ PRIOK Warehouse Template:
   sheet "Ringkasan" + 1 sheet per container ("Container 1", "Container 2", ...).
   Kolom: No | Storage Location | Warehouse Entry Date | Time | BL No. | Inbound Vehicle Information | Container No. |
          ID | Batch Number | Material Part Number | Supplier Batch No. | Production Date | Quantity (Pallets) | Warehouse Address
   Yang tidak diketahui dibiarkan KOSONG (diisi manual nanti). */
/* global ExcelJS */
(function (G) {
  'use strict';
  const HEAD_EN = ['No.', 'Storage Location', 'Warehouse Entry Date', 'Time', 'BL No.', 'Inbound Vehicle Information', 'Container No.',
    'ID', 'Batch Number', 'Material Part Number', 'Supplier Batch No.', 'Production Date', 'Quantity (Pallets)', 'Warehouse Address'];
  const HEAD_CN = ['序号', '库位', '入库日期', '时间', '提单号', '入库车辆信息', '货柜号', 'ID', '批次 B/N', '物料P/N', '供应商批次', '生产时间', '数量 (托)', '仓库地址'];
  const WIDTH = [5.2, 7.5, 12.3, 8.8, 16.5, 12.1, 15.5, 27, 14.9, 21, 18.1, 13.5, 8.6, 12.5];
  const FONT = { name: '等线', size: 11, family: 2 };
  const thin = { style: 'thin', color: { argb: 'FF000000' } };
  const BORDER = { top: thin, left: thin, bottom: thin, right: thin };
  const RED = 'FFC00000';
  const LABEL_COL = { id: 8, batch: 9, pn: 10, supp: 11, date: 12 };
  const FNAME = { id: 'ID', batch: 'Batch', pn: 'P/N', supp: 'Supplier Batch', date: 'Production Date' };
  const FLAG_TEXT = { cek: 'Hasil baca ragu - cek fisik label', koreksi: 'Dikoreksi otomatis dari label lain', beda: 'Beda dengan label lain di batch yang sama - cek', dobel: 'ID dobel - cek' };

  function parseDate(s) {          // 'yyyy-mm-dd' -> Date (UTC, agar tidak bergeser zona waktu)
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
    return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
  }
  function parseTime(s) {          // 'HH:MM' -> pecahan hari (format jam Excel)
    const m = /^(\d{1,2}):(\d{2})$/.exec(s || '');
    return m ? (+m[1] * 60 + +m[2]) / 1440 : null;
  }
  const val = v => (v === undefined || v === null || String(v).trim() === '') ? null : String(v).trim();

  function containerSheet(wb, name, cont, rows, markRed) {
    const ws = wb.addWorksheet(name, {
      pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 1,
        margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 }, horizontalCentered: true },
      views: [{ state: 'frozen', ySplit: 3 }],
    });
    ws.columns = WIDTH.map(w => ({ width: w }));
    ws.getRow(1).height = 31;
    const hdr = (r, vals, h) => {
      const row = ws.getRow(r); row.height = h;
      vals.forEach((v, i) => {
        const c = row.getCell(i + 1); c.value = v; c.font = FONT; c.border = BORDER;
        c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      });
    };
    hdr(2, HEAD_EN, 50); hdr(3, HEAD_CN, 41);
    ['I3', 'J3'].forEach(a => { ws.getCell(a).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } }; });

    const info = cont.info || {};
    const nRows = Math.max(+info.pallets || 0, rows.length, 1);
    const entry = parseDate(info.date), time = parseTime(info.time), qty = val(info.qty);
    for (let k = 0; k < nRows; k++) {
      const r = rows[k], rr = 4 + k, row = ws.getRow(rr);
      const d = r ? r.data : {};
      const vals = [k + 1, val(info.loc), entry, time, val(info.bl), val(info.veh), val(info.cntr),
        val(d.id), val(d.batch), val(d.pn), val(d.supp), val(d.date), qty === null ? null : (isNaN(+qty) ? qty : +qty), val(info.addr)];
      vals.forEach((v, i) => {
        const c = row.getCell(i + 1);
        c.value = v; c.font = FONT; c.border = BORDER; c.alignment = { horizontal: 'center' };
        if (i === 2) c.numFmt = 'mm-dd-yy';
        if (i === 3) c.numFmt = 'h:mm';
        if (i >= 7 && i <= 11) c.numFmt = '@';
      });
      if (r && markRed && r.flag) {
        for (const [f, col] of Object.entries(LABEL_COL)) {
          const fl = r.flag[f];
          if (!fl || !d[f]) continue;
          const c = row.getCell(col);
          c.font = Object.assign({}, FONT, { color: { argb: RED }, bold: true });
          let note = FLAG_TEXT[fl] || 'Cek';
          if (fl === 'koreksi' && r.orig && r.orig[f]) note += ' (terbaca: ' + r.orig[f] + ')';
          c.note = note;
        }
      }
    }
    ws.pageSetup.printArea = 'A1:N' + (3 + nRows);
    return ws;
  }

  function summarySheet(wb, conts, rowsOf, markRed) {
    const ws = wb.addWorksheet('Ringkasan', { pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 1 } });
    const DARK = 'FF1F2937';
    ws.columns = [{ width: 13 }, { width: 16 }, { width: 15 }, { width: 17 }, { width: 11 }, { width: 46 }];
    const t = ws.getCell('A1'); t.value = 'RINGKASAN DATA LABEL CATL'; t.font = { bold: true, size: 12, color: { argb: DARK } };
    const heads = ['Container', 'No. Container', 'No. Kendaraan', 'B/L', 'Data Label', 'Keterangan'];
    const hr = ws.getRow(3); hr.height = 22;
    heads.forEach((h, i) => { const c = hr.getCell(i + 1); c.value = h; c.font = { bold: true, size: 10, color: { argb: DARK } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDDEBF7' } }; c.border = BORDER;
      c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; });
    let tot = 0, totTarget = 0;
    conts.forEach((ct, i) => {
      const rows = rowsOf(ct), info = ct.info || {};
      const target = Math.max(+info.pallets || 0, rows.length);
      const kosong = rows.reduce((n, r) => n + ['id', 'batch', 'pn', 'supp', 'date'].filter(f => !val(r.data[f])).length, 0);
      const cek = rows.reduce((n, r) => n + Object.keys(r.flag || {}).filter(f => val(r.data[f])).length, 0);
      const ket = [];
      if (!rows.length) ket.push('belum ada label');
      else if (!(+info.pallets > 0)) ket.push('jumlah pallet belum diisi');
      if (rows.length < target) ket.push((target - rows.length) + ' label belum ada');
      if (kosong) ket.push(kosong + ' kolom kosong (isi manual)');
      if (cek) {
        if (markRed) ket.push(cek + ' isian perlu dicek (merah)');
        else {
          const list = [];
          rows.forEach((r, k) => Object.keys(r.flag || {}).forEach(f => { if (val(r.data[f])) list.push('No.' + (k + 1) + ' ' + (FNAME[f] || f)); }));
          ket.push('perlu dicek: ' + list.slice(0, 12).join(', ') + (list.length > 12 ? ', …' : ''));
        }
      }
      tot += rows.length; totTarget += target;
      const vals = [ct.name, val(info.cntr) || '-', val(info.veh) || '-', val(info.bl) || '-', rows.length + ' / ' + target, ket.join('; ') || 'Lengkap'];
      const row = ws.getRow(4 + i); row.height = 17;
      vals.forEach((v, j) => { const c = row.getCell(j + 1); c.value = v; c.border = BORDER;
        c.font = { size: 10, color: { argb: (j >= 4 && ket.length) ? RED : DARK } };
        c.alignment = { horizontal: j === 5 ? 'left' : 'center', vertical: 'middle' }; });
    });
    const tr = ws.getRow(5 + conts.length);
    [['D', 'Total'], ['E', tot + ' / ' + totTarget]].forEach(([col, v]) => { const c = tr.getCell(col); c.value = v;
      c.font = { bold: true, size: 10, color: { argb: DARK } }; c.border = BORDER; c.alignment = { horizontal: 'center' }; });
    ws.views = [{ state: 'frozen', ySplit: 3 }];
    return ws;
  }

  async function buildWorkbook(conts, rowsOf, opts) {
    opts = opts || {};
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Scan Label CATL'; wb.created = new Date();
    summarySheet(wb, conts, rowsOf, opts.markRed !== false);
    const used = new Set(['ringkasan', 'history']);   // nama yang sudah dipakai / dilarang Excel
    conts.forEach((ct, i) => {
      let name = String(ct.name || '').replace(/[\\/?*[\]:]/g, ' ').replace(/'/g, '\u2019').replace(/\s+/g, ' ').slice(0, 31).trim();
      if (!name) name = 'Container ' + (i + 1);
      let n = name, k = 2; while (used.has(n.toLowerCase())) n = (name.slice(0, 26) + ' (' + (k++) + ')');
      used.add(n.toLowerCase());
      try { containerSheet(wb, n, ct, rowsOf(ct), opts.markRed !== false); }
      catch (e) { const alt = 'Container ' + (i + 1) + ' (' + (k++) + ')'; used.add(alt.toLowerCase()); containerSheet(wb, alt, ct, rowsOf(ct), opts.markRed !== false); }
    });
    return wb.xlsx.writeBuffer();
  }

  G.CatlExcel = { buildWorkbook, HEAD_EN, HEAD_CN };
})(typeof self !== 'undefined' ? self : globalThis);
