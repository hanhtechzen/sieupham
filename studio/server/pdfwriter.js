// Minimal PDF writer: one JPEG image per page, embedded as-is with /DCTDecode (no re-encode,
// no dependencies). Objects: 1 Catalog, 2 Pages, 3 Info, then per page [Page, Image, Content].
const fs = require('fs');
const { parseJpegInfo } = require('./imageinfo');

const PX_TO_PT = 0.75; // 96 dpi screen pixels -> PDF points
const MAX_PAGE_PT = 14400; // Acrobat's maximum page dimension (200 in)

/** PDF text string: plain literal for ASCII, UTF-16BE hex with BOM otherwise. */
function pdfString(text) {
  const s = String(text || '');
  if (/^[\x20-\x7e]*$/.test(s)) return `(${s.replace(/([\\()])/g, '\\$1')})`;
  const be = Buffer.from(`﻿${s}`, 'utf16le').swap16();
  return `<${be.toString('hex').toUpperCase()}>`;
}

function pdfDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

function fmt(n) {
  return Number(n.toFixed(2)).toString();
}

/**
 * writePdf(outPath, pages, { title })
 *  pages: [{ path } | { data: Buffer }] — each must be a baseline or progressive JPEG.
 * Returns { path, pages, bytes }.
 */
function writePdf(outPath, pages, { title = '' } = {}) {
  if (!Array.isArray(pages) || pages.length === 0) throw new Error('PDF không có trang nào.');
  const tmpPath = `${outPath}.part`;
  const fd = fs.openSync(tmpPath, 'w');
  const offsets = [];
  let pos = 0;
  const write = (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'latin1');
    fs.writeSync(fd, buf, 0, buf.length);
    pos += buf.length;
  };
  const beginObj = (num) => {
    offsets[num] = pos;
    write(`${num} 0 obj\n`);
  };

  const pageCount = pages.length;
  const pageObj = (i) => 4 + i * 3;
  try {
    // Header + binary comment so transfer tools treat the file as binary.
    write('%PDF-1.4\n');
    write(Buffer.from([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    for (let i = 0; i < pageCount; i++) {
      const src = pages[i];
      const data = src.data ? src.data : fs.readFileSync(src.path);
      const info = parseJpegInfo(data);
      if (!info || !info.width || !info.height) {
        throw new Error(`Trang ${i + 1} không phải JPEG hợp lệ${src.path ? ` (${src.path})` : ''}.`);
      }
      if (info.bits !== 8) throw new Error(`Trang ${i + 1}: JPEG ${info.bits}-bit không được hỗ trợ.`);
      const colorSpace = info.components === 1 ? '/DeviceGray' : info.components === 4 ? '/DeviceCMYK' : '/DeviceRGB';
      const decode = info.components === 4 && info.adobe ? ' /Decode [1 0 1 0 1 0 1 0]' : '';

      let wPt = info.width * PX_TO_PT;
      let hPt = info.height * PX_TO_PT;
      const scale = Math.min(1, MAX_PAGE_PT / Math.max(wPt, hPt));
      wPt *= scale;
      hPt *= scale;

      const pNum = pageObj(i);
      const imgNum = pNum + 1;
      const contentNum = pNum + 2;

      beginObj(pNum);
      write(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(wPt)} ${fmt(hPt)}] ` +
          `/Resources << /XObject << /Im0 ${imgNum} 0 R >> /ProcSet [/PDF /ImageB /ImageC] >> ` +
          `/Contents ${contentNum} 0 R >>\nendobj\n`
      );

      beginObj(imgNum);
      write(
        `<< /Type /XObject /Subtype /Image /Width ${info.width} /Height ${info.height} ` +
          `/ColorSpace ${colorSpace} /BitsPerComponent 8${decode} /Filter /DCTDecode /Length ${data.length} >>\nstream\n`
      );
      write(data);
      write('\nendstream\nendobj\n');

      const content = `q\n${fmt(wPt)} 0 0 ${fmt(hPt)} 0 0 cm\n/Im0 Do\nQ\n`;
      beginObj(contentNum);
      write(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream\nendobj\n`);
    }

    const kids = Array.from({ length: pageCount }, (_, i) => `${pageObj(i)} 0 R`).join(' ');
    beginObj(2);
    write(`<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>\nendobj\n`);
    beginObj(1);
    write('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    beginObj(3);
    write(`<< /Title ${pdfString(title || 'Manga')} /Producer (N3ON Studio) /CreationDate (${pdfDate()}) >>\nendobj\n`);

    const size = 4 + pageCount * 3;
    const xrefPos = pos;
    let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
    for (let n = 1; n < size; n++) {
      if (offsets[n] === undefined) throw new Error(`Thiếu object ${n} khi ghi PDF.`);
      xref += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
    }
    write(xref);
    write(`trailer\n<< /Size ${size} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  } catch (err) {
    fs.closeSync(fd);
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    throw err;
  }
  fs.closeSync(fd);
  if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
  fs.renameSync(tmpPath, outPath);
  return { path: outPath, pages: pageCount, bytes: pos };
}

module.exports = { writePdf, pdfString };
