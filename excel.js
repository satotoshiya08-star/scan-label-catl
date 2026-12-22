/* excel.js — Excel format gabungan "Summary & Detail" (JDLink Whouse - Data Label CATL Gabungan):
   - Summary: pilih "Dari tanggal" / "Sampai tanggal" (dropdown) -> GRAND TOTAL, Sub total per tanggal, 1 baris per container
              (ID & Quantity dihitung dengan rumus dari sheet Detail). Area cetak mengikuti tanggal yang dipilih.
   - Detail : semua label; tiap tanggal diawali baris kuning; baris kosong antar container; filter di judul kolom.
   Yang tidak diketahui dibiarkan KOSONG (diisi manual nanti). */
/* global ExcelJS */
(function (G) {
  'use strict';
  const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  const thin = { style: 'thin', color: { argb: 'FF000000' } };
  const BORDER = { top: thin, left: thin, bottom: thin, right: thin };
  const RED = 'FFC00000', BLUE = 'FF1F4E79', CREAM = 'FFFFF2CC';
  const FONT_CN = '等线';
  const FLAG_TEXT = { cek: 'Hasil baca ragu - cek fisik label', koreksi: 'Dikoreksi otomatis dari label lain', beda: 'Beda dengan label lain di batch yang sama - cek', dobel: 'ID dobel - cek' };
  const val = v => (v === undefined || v === null || String(v).trim() === '') ? null : String(v).trim();
  function parseDate(s) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null; }
  const dateKey = d => d.toISOString().slice(0, 10);
  const longDate = d => d.getUTCDate() + ' ' + BULAN[d.getUTCMonth()] + ' ' + d.getUTCFullYear();
  const uniq = a => [...new Set(a.filter(Boolean))];

  // Kendaraan format "1-B9429VZ": nomor urut container di tanggal itu + plat tanpa spasi
  function vehicle(info, seq) {
    const v = val(info.veh); if (!v) return null;
    if (/^\d+\s*-/.test(v)) return v.replace(/\s+/g, '');
    return seq + '-' + v.replace(/\s+/g, '').toUpperCase();
  }
  // "2026.10.30" atau "2026.11.08 - 11.10"
  function prodRange(rows) {
    const ds = uniq(rows.map(r => val(r.data && r.data.date))).filter(d => /^\d{4}\.\d{2}\.\d{2}$/.test(d)).sort();
    if (!ds.length) return null;
    if (ds.length === 1) return ds[0];
    const a = ds[0], b = ds[ds.length - 1];
    return a + ' - ' + (a.slice(0, 4) === b.slice(0, 4) ? b.slice(5) : b);
  }

  function groupByDate(conts) {
    const map = new Map();
    for (const c of conts) {
      const d = parseDate(c.info && c.info.date);
      if (!d) continue;
      const k = dateKey(d);
      if (!map.has(k)) map.set(k, { date: d, conts: [] });
      map.get(k).conts.push(c);
    }
    return [...map.values()].sort((a, b) => a.date - b.date);
  }

  // ------------------------------------------------------------ Detail
  function detailSheet(wb, groups, rowsOf, markRed) {
    const ws = wb.addWorksheet('Detail', {
      pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true,
        margins: { left: 0.35, right: 0.35, top: 0.55, bottom: 0.55, header: 0.3, footer: 0.3 } },
      views: [{ state: 'frozen', ySplit: 4 }],
    });
    [9, 9, 12.27, 17, 14, 14, 24, 14.9, 19, 13.54, 9, 16].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
    ws.getCell('A1').value = 'DATA LABEL BONGKAR CONTAINER CATL - JD LINK WHOUSE (DETAIL GABUNGAN)';
    ws.getCell('A1').font = { name: 'Calibri', size: 13, bold: true }; ws.getRow(1).height = 17;
    ws.getCell('A2').value = 'Pilih tanggal / container / batch lewat tombol filter di baris judul kolom (kolom Warehouse Entry Date = tanggal bongkar).';
    ws.getCell('A2').font = { name: 'Calibri', size: 10 };
    const EN = ['No.', 'Storage Location', 'Warehouse Entry Date', 'BL No.', 'Inbound Vehicle Information', 'Container No.', 'ID', 'Batch Number', 'Material Part Number', 'Production Date', 'Quantity (Pallets)', 'Warehouse Address'];
    const CN = ['序号', '库位', '入库日期', '提单号', '入库车辆信息', '货柜号', 'ID', '批次 B/N', '物料P/N', '生产时间', '数量 (托)', '仓库地址'];
    [[3, EN, 44], [4, CN, 30]].forEach(([r, vals, h]) => {
      const row = ws.getRow(r); row.height = h;
      vals.forEach((v, i) => { const c = row.getCell(i + 1); c.value = v; c.font = { name: 'Calibri', size: 11 }; c.border = BORDER; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; });
    });
    ['H4', 'I4'].forEach(a => { ws.getCell(a).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } }; });
    let r = 5;
    const FLAGCOL = { id: 7, batch: 8, pn: 9, date: 10 };
    groups.forEach((g, gi) => {
      if (gi > 0) r++;   // 1 baris kosong antar tanggal
      const gudang = uniq(g.conts.map(c => val(c.info.gudang))).join(' / ');
      const barang = uniq(g.conts.map(c => val(c.info.barang))).join(' / ');
      const banner = [longDate(g.date).toUpperCase(), gudang, barang, g.conts.length + ' container'].filter(Boolean).join('   |   ');
      const br = ws.getRow(r); br.height = 20;
      for (let i = 1; i <= 12; i++) { const c = br.getCell(i); c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: CREAM } }; c.border = BORDER; c.font = { name: 'Calibri', size: 11 }; }
      br.getCell(1).value = banner; br.getCell(1).font = { name: FONT_CN, size: 11, bold: true, color: { argb: BLUE } }; br.getCell(1).alignment = { horizontal: 'left', vertical: 'middle' };
      r++;
      g.conts.forEach((ct, ci) => {
        if (ci > 0) { ws.getRow(r).height = 8; r++; }
        const info = ct.info || {}, rows = rowsOf(ct);
        const n = Math.max(+info.pallets || 0, rows.length, 1);
        const qty = val(info.qty), q = qty === null ? null : (isNaN(+qty) ? qty : +qty);
        const veh = vehicle(info, ci + 1);
        for (let k = 0; k < n; k++) {
          const lr = rows[k], d = lr ? (lr.data || {}) : {};
          const vals = [k + 1, val(info.loc), g.date, val(info.bl), veh, val(info.cntr), val(d.id), val(d.batch), val(d.pn), val(d.date), q, val(info.addr)];
          const row = ws.getRow(r);
          vals.forEach((v, i) => {
            const c = row.getCell(i + 1); c.value = v; c.border = BORDER; c.alignment = { horizontal: 'center', vertical: 'middle' };
            c.font = { name: 'Calibri', size: 11 };
            if (i === 2) c.numFmt = 'd-mmm-yy';
            if (i >= 6 && i <= 9) c.numFmt = '@';
          });
          if (lr && markRed && lr.flag) for (const [f, col] of Object.entries(FLAGCOL)) {
            const fl = lr.flag[f]; if (!fl || !d[f]) continue;
            const c = row.getCell(col);
            c.font = { name: 'Calibri', size: 11, bold: true, color: { argb: RED } };
            c.note = (FLAG_TEXT[fl] || 'Cek') + (fl === 'koreksi' && lr.orig && lr.orig[f] ? ' (terbaca: ' + lr.orig[f] + ')' : '');
          }
          r++;
        }
      });
    });
    const last = Math.max(5, r - 1);
    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: last, column: 12 } };
    return { ws, last };
  }

  // ------------------------------------------------------------ Summary
  function summarySheet(wb, groups, rowsOf, detLast) {
    const ws = wb.addWorksheet('Summary', {
      pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true,
        margins: { left: 0.35, right: 0.35, top: 0.55, bottom: 0.55, header: 0.3, footer: 0.3 } },
      views: [{ state: 'frozen', xSplit: 1, ySplit: 7 }],
    });
    const W = { 1: 20, 2: 9, 3: 9, 4: 11, 5: 17, 6: 14, 7: 14, 8: 7, 9: 9, 10: 22, 11: 18, 12: 9, 13: 22 };
    for (const [c, w] of Object.entries(W)) ws.getColumn(+c).width = w;
    for (const c of [27, 28]) { ws.getColumn(c).width = 13; ws.getColumn(c).hidden = true; }
    for (let c = 30; c <= 48; c++) { ws.getColumn(c).width = 13; ws.getColumn(c).hidden = true; }

    // --- data pembantu (kolom AD..AV, tersembunyi): B = jarak, S = sub total tanggal, D = container
    const H0 = 8; let h = H0;
    const helper = [];
    const DET = (col) => `Detail!$${col}$5:$${col}$${detLast}`;
    groups.forEach(g => {
      helper.push({ t: 'B', g });
      helper.push({ t: 'S', g });
      g.conts.forEach((c, i) => helper.push({ t: 'D', g, c, i }));
    });
    const hEnd = Math.max(H0, H0 + helper.length - 1);
    const R = (col) => `$${col}$${H0}:$${col}$${hEnd}`;
    const gudangOf = g => uniq(g.conts.map(c => val(c.info.gudang))).join(' / ');
    const barangOf = g => uniq(g.conts.map(c => val(c.info.barang))).join(' / ');
    helper.forEach((x, k) => {
      const row = ws.getRow(H0 + k), set = (col, v) => { if (v !== null && v !== undefined && v !== '') row.getCell(col).value = v; };
      set('AD', x.t); set('AE', x.g.date);
      row.getCell('AE').numFmt = 'd-mmm-yy';
      if (x.t === 'S') {
        const pns = uniq(x.g.conts.flatMap(c => rowsOf(c).map(r => val(r.data && r.data.pn))));
        set('AF', longDate(x.g.date)); set('AG', 'Sub total');
        set('AJ', uniq(x.g.conts.map(c => val(c.info.bl))).length + ' B/L');
        set('AL', x.g.conts.length + ' container');
        row.getCell('AM').value = { formula: `SUMIFS(${R('AM')},${R('AD')},"D",${R('AE')},AE${H0 + k})` };
        set('AO', pns.join(' / ') || null);
        row.getCell('AQ').value = { formula: `SUMIFS(${R('AQ')},${R('AD')},"D",${R('AE')},AE${H0 + k})` };
        set('AR', gudangOf(x.g) || null);
      } else if (x.t === 'D') {
        const c = x.c, info = c.info || {}, rows = rowsOf(c);
        if (x.i === 0) set('AF', barangOf(x.g) || null);
        if (x.i === 1) set('AF', gudangOf(x.g) || null);
        set('AG', x.i + 1); set('AH', val(info.loc)); set('AI', x.g.date); row.getCell('AI').numFmt = 'd-mmm-yy';
        set('AJ', val(info.bl)); set('AK', vehicle(info, x.i + 1)); set('AL', val(info.cntr));
        row.getCell('AM').value = { formula: `COUNTIFS(${DET('F')},AL${H0 + k},${DET('C')},AE${H0 + k},${DET('G')},"<>")` };
        const nb = uniq(rows.map(r => val(r.data && r.data.batch))).length;
        set('AN', nb ? nb + ' batch' : null);
        set('AO', uniq(rows.map(r => val(r.data && r.data.pn))).join(' / ') || null);
        set('AP', prodRange(rows));
        row.getCell('AQ').value = { formula: `SUMIFS(${DET('K')},${DET('F')},AL${H0 + k},${DET('C')},AE${H0 + k})` };
        set('AR', val(info.addr));
      }
      row.getCell('AS').value = { formula: `AND(AE${H0 + k}>=$D$2,AE${H0 + k}<=$F$2)` };
      row.getCell('AT').value = { formula: `IF(AS${H0 + k},COUNTIF($AS$${H0}:AS${H0 + k},TRUE),"")` };
    });
    groups.forEach((g, i) => { const c = ws.getCell('AV' + (H0 + i)); c.value = g.date; c.numFmt = 'd-mmm-yy'; });

    // --- bagian atas
    ws.getCell('A1').value = 'SUMMARY BONGKAR CONTAINER CATL - JD LINK WHOUSE';
    ws.getCell('A1').font = { name: 'Calibri', size: 14, bold: true }; ws.getRow(1).height = 18.5;
    ws.getCell('A2').value = 'Dari tanggal :'; ws.getCell('A2').font = { name: 'Calibri', size: 11, bold: true };
    ws.getCell('E2').value = 'Sampai tanggal :'; ws.getCell('E2').font = { name: 'Calibri', size: 11, bold: true }; ws.getCell('E2').alignment = { horizontal: 'right' };
    const first = groups.length ? groups[0].date : null, lastD = groups.length ? groups[groups.length - 1].date : null;
    for (const [a, v] of [['D2', first], ['F2', lastD]]) {
      const c = ws.getCell(a); c.value = v; c.numFmt = 'd-mmm-yy';
      c.font = { name: 'Calibri', size: 11, bold: true, color: { argb: BLUE } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: CREAM } }; c.border = BORDER; c.alignment = { horizontal: 'center' };
      if (groups.length) c.dataValidation = { type: 'list', allowBlank: false, formulae: [`$AV$${H0}:$AV$${H0 + groups.length - 1}`],
        showErrorMessage: true, errorTitle: 'Tanggal', error: 'Pilih tanggal dari daftar.' };
    }
    const bulanList = BULAN.map(b => '"' + b + '"').join(',');
    const dtxt = (c) => `DAY(${c})&" "&CHOOSE(MONTH(${c}),${bulanList})&" "&YEAR(${c})`;
    ws.getCell('G2').value = { formula: `IF($F$2<$D$2,"PERHATIAN: tanggal Sampai lebih awal dari tanggal Dari","Periode "&IF($D$2=$F$2,${dtxt('$D$2')},${dtxt('$D$2')}&" s/d "&${dtxt('$F$2')})&"  |  "&COUNTIFS(${R('AD')},"S",${R('AS')},TRUE)&" hari")` };
    ws.getCell('G2').font = { name: 'Calibri', size: 10, bold: true, color: { argb: BLUE } };

    const EN = ['Unloading Date', 'No.', 'Storage Location', 'Warehouse Entry Date', 'BL No.', 'Inbound Vehicle Information', 'Container No.', 'ID', 'Batch Number', 'Material Part Number', 'Production Date', 'Quantity (Pallets)', 'Warehouse Address'];
    const CN = ['卸货日期', '序号', '库位', '入库日期', '提单号', '入库车辆信息', '货柜号', 'ID', '批次 B/N', '物料P/N', '生产时间', '数量 (托)', '仓库地址'];
    [[4, EN, 44], [5, CN, 30]].forEach(([r, vals, ht]) => {
      const row = ws.getRow(r); row.height = ht;
      vals.forEach((v, i) => { const c = row.getCell(i + 1); c.value = v; c.font = { name: i ? 'Calibri' : FONT_CN, size: 11, bold: (r === 5 && i === 0) }; c.border = BORDER; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; });
    });
    ws.getCell('A4').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: CREAM } };
    ['I5', 'J5'].forEach(a => { ws.getCell(a).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } }; });
    ws.getRow(6).height = 8;
    // GRAND TOTAL
    const gt = ws.getRow(7); gt.height = 22;
    ws.mergeCells('A7:D7');
    ws.getCell('A7').value = 'GRAND TOTAL';
    ws.getCell('E7').value = { formula: `COUNTIFS(${R('AD')},"S",${R('AS')},TRUE)&" hari"` };
    ws.getCell('G7').value = { formula: `COUNTIFS(${R('AD')},"D",${R('AS')},TRUE)&" container"` };
    ws.getCell('H7').value = { formula: `SUMIFS(${R('AM')},${R('AD')},"D",${R('AS')},TRUE)` };
    ws.getCell('L7').value = { formula: `SUMIFS(${R('AQ')},${R('AD')},"D",${R('AS')},TRUE)` };
    for (let i = 1; i <= 13; i++) {
      if (i >= 2 && i <= 4) continue;
      const c = gt.getCell(i); c.font = { name: FONT_CN, size: 12, bold: true };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9D9D9' } }; c.border = BORDER; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    }
    // --- baris tampil (rumus INDEX ke data pembantu, hanya tanggal terpilih)
    const V = Math.max(400, helper.length + 20), vEnd = 7 + V;
    const SRC = ['AF', 'AG', 'AH', 'AI', 'AJ', 'AK', 'AL', 'AM', 'AN', 'AO', 'AP', 'AQ', 'AR'];
    for (let i = 1; i <= V; i++) {
      const rr = 7 + i, row = ws.getRow(rr); row.height = 16;
      row.getCell('AA').value = { formula: `IFERROR(MATCH(${i},${R('AT')},0)+${H0 - 1},"")` };
      row.getCell('AB').value = { formula: `IF(AA${rr}="","",INDEX($AD:$AD,AA${rr}))` };
      SRC.forEach((s, k) => {
        const c = row.getCell(k + 1);
        c.value = { formula: `IF($AA${rr}="","",IF(INDEX($${s}:$${s},$AA${rr})="","",INDEX($${s}:$${s},$AA${rr})))` };
        c.font = k === 0 ? { name: FONT_CN, size: 10, bold: true, color: { argb: BLUE } } : { name: FONT_CN, size: 10, color: { argb: 'FF000000' } };
        c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: k !== 0 };
        if (k === 3) c.numFmt = 'd-mmm-yy';
      });
    }
    const cf = (ref, formula, style) => ws.addConditionalFormatting({ ref, rules: [{ type: 'expression', formulae: [formula], style }] });
    const tb = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
    cf(`A8:A${vEnd}`, 'OR($AB8="S",$AB8="D")', { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: CREAM } }, border: tb });
    cf(`A8:M${vEnd}`, '$AB8="S"', { font: { bold: true }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFEDEDED' } }, border: tb });
    cf(`B8:M${vEnd}`, '$AB8="D"', { border: tb });
    cf(`H8:H${vEnd}`, 'AND($AB8="D",H8<40)', { font: { bold: true, color: { argb: RED } } });
    return { ws, vEnd };
  }

  async function buildWorkbook(conts, rowsOf, opts) {
    opts = opts || {};
    const groups = groupByDate(conts);
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Scan Label CATL'; wb.created = new Date();
    wb.calcProperties = { fullCalcOnLoad: true };
    // Summary dulu (urutan sheet), Detail dibuat setelahnya tetapi barisnya dihitung lebih dulu
    const probe = new ExcelJS.Workbook();
    const det0 = detailSheet(probe, groups, rowsOf, false);
    const sum = summarySheet(wb, groups, rowsOf, det0.last);
    detailSheet(wb, groups, rowsOf, opts.markRed !== false);
    wb.views = [{ activeTab: 0 }];
    const buf = await wb.xlsx.writeBuffer();
    return injectNames(new Uint8Array(buf), sum.vEnd, det0.last);
  }

  // area cetak dinamis Summary (ikut tanggal terpilih) + judul cetak + filter Detail -> disisipkan langsung ke workbook.xml
  function injectNames(bytes, vEnd, detLast) {
    const ff = G.fflate;
    if (!ff) return bytes;
    const files = ff.unzipSync(bytes);
    let x = ff.strFromU8(files['xl/workbook.xml']);
    x = x.replace(/<definedNames>[\s\S]*?<\/definedNames>/, '');
    const names = '<definedNames>' +
      '<definedName name="_xlnm._FilterDatabase" localSheetId="1" hidden="1">Detail!$A$4:$L$' + detLast + '</definedName>' +
      '<definedName name="_xlnm.Print_Area" localSheetId="0">OFFSET(Summary!$A$1,0,0,7+MAX(1,COUNT(Summary!$AA$8:$AA$' + vEnd + ')),13)</definedName>' +
      '<definedName name="_xlnm.Print_Titles" localSheetId="0">Summary!$1:$5</definedName>' +
      '<definedName name="_xlnm.Print_Titles" localSheetId="1">Detail!$1:$4</definedName>' +
      '</definedNames>';
    x = x.replace('</sheets>', '</sheets>' + names);
    files['xl/workbook.xml'] = ff.strToU8(x);
    return ff.zipSync(files, { level: 6 });
  }

  // tanggal yang belum diisi -> container tidak masuk Excel (dilaporkan ke aplikasi)
  function missingDate(conts) { return conts.filter(c => !parseDate(c.info && c.info.date)); }

  G.CatlExcel = { buildWorkbook, missingDate };
})(typeof self !== 'undefined' ? self : globalThis);
