// Minimal ZIP writer (STORE method, no compression, no dependencies).
// Used for CBZ export: images are already compressed, so "store" costs nothing in size.
// Layout: [local header + data]* + central directory + end-of-central-directory record.
const fs = require('fs');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf, prev = 0) {
  let crc = (prev ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** MS-DOS date/time as used in ZIP headers (local time, 2-second resolution, 1980..2107). */
function dosDateTime(date = new Date()) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const day = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time: time & 0xffff, date: day & 0xffff };
}

const MAX_U32 = 0xffffffff;

/**
 * Write a ZIP archive to `outPath`.
 * entries: [{ name: 'folder/001.jpg', path?: '/abs/file', data?: Buffer|string, mtime?: Date }]
 * Files are streamed one at a time so a whole series does not have to sit in memory.
 * Returns { path, entries, bytes }.
 */
function writeZip(outPath, entries) {
  if (!Array.isArray(entries) || entries.length === 0) throw new Error('ZIP không có tệp nào.');
  if (entries.length > 0xffff) throw new Error('Quá nhiều tệp cho ZIP thường (tối đa 65535).');
  const seen = new Set();
  const central = [];
  const tmpPath = `${outPath}.part`;
  const fd = fs.openSync(tmpPath, 'w');
  let offset = 0;
  const write = (buf) => {
    fs.writeSync(fd, buf, 0, buf.length);
    offset += buf.length;
  };

  try {
    for (const entry of entries) {
      const name = String(entry.name || '').replace(/\\/g, '/').replace(/^\/+/, '');
      if (!name) throw new Error('Tên tệp trong ZIP trống.');
      if (seen.has(name)) throw new Error(`Trùng tên tệp trong ZIP: ${name}`);
      seen.add(name);

      let data;
      let mtime = entry.mtime;
      if (entry.data !== undefined) {
        data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8');
      } else if (entry.path) {
        data = fs.readFileSync(entry.path);
        if (!mtime) mtime = fs.statSync(entry.path).mtime;
      } else {
        throw new Error(`Thiếu dữ liệu cho ${name}`);
      }
      if (data.length >= MAX_U32 || offset >= MAX_U32) throw new Error('ZIP vượt quá 4 GB (không hỗ trợ ZIP64).');

      const nameBuf = Buffer.from(name, 'utf8');
      const crc = crc32(data);
      const { time, date } = dosDateTime(mtime);
      const flags = 0x0800; // bit 11: file name is UTF-8
      const localOffset = offset;

      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0); // local file header signature
      local.writeUInt16LE(20, 4); // version needed (2.0)
      local.writeUInt16LE(flags, 6);
      local.writeUInt16LE(0, 8); // method 0 = store
      local.writeUInt16LE(time, 10);
      local.writeUInt16LE(date, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(data.length, 18); // compressed size
      local.writeUInt32LE(data.length, 22); // uncompressed size
      local.writeUInt16LE(nameBuf.length, 26);
      local.writeUInt16LE(0, 28); // extra length
      write(local);
      write(nameBuf);
      write(data);

      central.push({ nameBuf, crc, size: data.length, time, date, flags, localOffset });
    }

    const cdStart = offset;
    for (const c of central) {
      const hdr = Buffer.alloc(46);
      hdr.writeUInt32LE(0x02014b50, 0); // central directory header signature
      hdr.writeUInt16LE(20, 4); // version made by (2.0, MS-DOS)
      hdr.writeUInt16LE(20, 6); // version needed
      hdr.writeUInt16LE(c.flags, 8);
      hdr.writeUInt16LE(0, 10); // store
      hdr.writeUInt16LE(c.time, 12);
      hdr.writeUInt16LE(c.date, 14);
      hdr.writeUInt32LE(c.crc, 16);
      hdr.writeUInt32LE(c.size, 20);
      hdr.writeUInt32LE(c.size, 24);
      hdr.writeUInt16LE(c.nameBuf.length, 28);
      hdr.writeUInt16LE(0, 30); // extra
      hdr.writeUInt16LE(0, 32); // comment
      hdr.writeUInt16LE(0, 34); // disk number start
      hdr.writeUInt16LE(0, 36); // internal attrs
      hdr.writeUInt32LE(0, 38); // external attrs
      hdr.writeUInt32LE(c.localOffset, 42);
      write(hdr);
      write(c.nameBuf);
    }
    const cdSize = offset - cdStart;
    if (offset >= MAX_U32) throw new Error('ZIP vượt quá 4 GB (không hỗ trợ ZIP64).');

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4); // this disk
    eocd.writeUInt16LE(0, 6); // disk with central directory
    eocd.writeUInt16LE(central.length, 8);
    eocd.writeUInt16LE(central.length, 10);
    eocd.writeUInt32LE(cdSize, 12);
    eocd.writeUInt32LE(cdStart, 16);
    eocd.writeUInt16LE(0, 20); // comment length
    write(eocd);
  } catch (err) {
    fs.closeSync(fd);
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    throw err;
  }
  fs.closeSync(fd);
  if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
  fs.renameSync(tmpPath, outPath);
  return { path: outPath, entries: central.length, bytes: offset };
}

module.exports = { writeZip, crc32, dosDateTime };
