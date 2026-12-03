// Read image dimensions straight from file headers (PNG, JPEG, WebP) without decoding.
const fs = require('fs');

/** JPEG: walk the marker segments until a SOFn frame header. */
function parseJpegInfo(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  let adobe = false;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) {
      i++;
      continue;
    }
    let marker = buf[i + 1];
    // Fill bytes (0xFF 0xFF ...) are allowed before a marker.
    while (marker === 0xff && i + 2 < buf.length) {
      i++;
      marker = buf[i + 1];
    }
    i += 2;
    // Standalone markers without a length field.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) return null; // EOI / start of scan before any SOF
    if (i + 2 > buf.length) return null;
    const len = buf.readUInt16BE(i);
    if (len < 2) return null;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (i + 8 > buf.length) return null;
      const bits = buf[i + 2];
      const height = buf.readUInt16BE(i + 3);
      const width = buf.readUInt16BE(i + 5);
      const components = buf[i + 7];
      return { format: 'jpeg', width, height, components, bits, progressive: marker === 0xc2, adobe };
    }
    // APP14 "Adobe" segment: CMYK JPEGs written by Adobe tools store inverted channels.
    if (marker === 0xee && buf.toString('ascii', i + 2, i + 7) === 'Adobe') adobe = true;
    i += len;
  }
  return null;
}

function parsePngInfo(buf) {
  if (!buf || buf.length < 24) return null;
  if (buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) return null;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { format: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function parseWebpInfo(buf) {
  if (!buf || buf.length < 30) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return null;
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8X') {
    const width = 1 + buf.readUIntLE(24, 3);
    const height = 1 + buf.readUIntLE(27, 3);
    return { format: 'webp', width, height };
  }
  if (chunk === 'VP8 ') {
    // Frame tag (3 bytes) + start code 9d 01 2a + 14-bit width/height.
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
    return { format: 'webp', width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    if (buf[20] !== 0x2f) return null;
    const b = buf.readUInt32LE(21);
    return { format: 'webp', width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
  }
  return null;
}

function imageInfoFromBuffer(buf) {
  return parsePngInfo(buf) || parseJpegInfo(buf) || parseWebpInfo(buf);
}

/** Reads only the first 256 KB (enough for JPEG headers with big EXIF blocks in practice). */
function readImageInfo(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const head = Buffer.alloc(Math.min(size, 256 * 1024));
    fs.readSync(fd, head, 0, head.length, 0);
    let info = imageInfoFromBuffer(head);
    if (!info && head.length < size && head[0] === 0xff && head[1] === 0xd8) {
      info = parseJpegInfo(fs.readFileSync(filePath));
    }
    return info;
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { parseJpegInfo, parsePngInfo, parseWebpInfo, imageInfoFromBuffer, readImageInfo };
