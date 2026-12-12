import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const PUBLIC_DIR = path.resolve(process.cwd(), 'public');
fs.mkdirSync(PUBLIC_DIR, { recursive: true });

// CRC32 table for valid PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter type None
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function insideRoundedRect(x, y, rx, ry, rw, rh, radius) {
  if (x < rx || x > rx + rw || y < ry || y > ry + rh) return false;
  const cx1 = rx + radius;
  const cx2 = rx + rw - radius;
  const cy1 = ry + radius;
  const cy2 = ry + rh - radius;
  if (x < cx1 && y < cy1) return (x - cx1) ** 2 + (y - cy1) ** 2 <= radius ** 2;
  if (x > cx2 && y < cy1) return (x - cx2) ** 2 + (y - cy1) ** 2 <= radius ** 2;
  if (x < cx1 && y > cy2) return (x - cx1) ** 2 + (y - cy2) ** 2 <= radius ** 2;
  if (x > cx2 && y > cy2) return (x - cx2) ** 2 + (y - cy2) ** 2 <= radius ** 2;
  return true;
}

// Point-to-segment distance for crisp geometric RD strokes in 0..128 design space
function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function insideRDMonogram(u, v) {
  // Letter R (left): x in [33..56], y in [52..84], stroke ~5.4
  if (u >= 33 && u <= 38.6 && v >= 52 && v <= 84) return true; // vertical stem
  if (u >= 33 && u <= 46.5 && v >= 52 && v <= 57.2) return true; // top bar
  if (u >= 33 && u <= 46.5 && v >= 64.5 && v <= 69.7) return true; // middle bar
  // R bowl arc centered at (46.5, 60.85), outer radius 8.85, inner radius 3.55
  if (u >= 46.5) {
    const dr = Math.hypot(u - 46.5, v - 60.85);
    if (dr <= 8.85 && dr >= 3.55) return true;
  }
  // R diagonal leg from (45.8, 68.5) to (53.8, 82.8)
  if (v >= 68 && v <= 84 && distToSegment(u, v, 46.2, 68.2, 53.5, 83.2) <= 2.95) return true;

  // Letter D (right): x in [61..84], y in [52..84]
  if (u >= 61 && u <= 66.6 && v >= 52 && v <= 84) return true; // vertical stem
  if (u >= 61 && u <= 70.5 && v >= 52 && v <= 57.2) return true; // top bar
  if (u >= 61 && u <= 70.5 && v >= 78.8 && v <= 84) return true; // bottom bar
  // D curved outer/inner ellipse centered at (70.5, 68), rx=13.5, ry=16 (outer), rx=7.8, ry=10.8 (inner)
  if (u >= 70.5) {
    const ox = (u - 70.5) / 13.5;
    const oy = (v - 68) / 16.0;
    const ix = (u - 70.5) / 7.8;
    const iy = (v - 68) / 10.8;
    if (ox * ox + oy * oy <= 1 && ix * ix + iy * iy >= 1) return true;
  }
  return false;
}

function sampleMark(u, v, maskable) {
  // Base background #0B1210
  let r = 11, g = 18, b = 16, a = 255;

  if (!maskable && !insideRoundedRect(u, v, 0, 0, 128, 128, 30)) {
    return [0, 0, 0, 0];
  }

  // Transform coordinates inward for maskable safe-zone (15% padding)
  let x = u;
  let y = v;
  if (maskable) {
    const scale = 0.68;
    x = (u - 64) / scale + 64;
    y = (v - 64) / scale + 64;
  }

  // Back stacked sheet (#3D6B55 blended over #0B1210)
  if (insideRoundedRect(x, y, 34, 20, 66, 76, 11)) {
    r = 62; g = 104; b = 85;
  }
  // Middle stacked sheet (#D5F2E4)
  if (insideRoundedRect(x, y, 28, 26, 66, 76, 11)) {
    r = 213; g = 242; b = 228;
  }
  // Front crisp white sheet (#FFFFFF)
  if (insideRoundedRect(x, y, 22, 32, 66, 76, 11)) {
    r = 255; g = 255; b = 255;
    if (insideRDMonogram(x, y)) {
      r = 11; g = 18; b = 16;
    } else if (insideRoundedRect(x, y, 33, 92, 28, 5, 2.5)) {
      r = 24; g = 121; b = 78; // #18794E deep mint bar
    }
  }
  return [r, g, b, a];
}

function renderIcon(size, maskable = false) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = size <= 64 ? 4 : 2; // supersampling for anti-aliased edges
  const invSamples = 1 / (ss * ss);

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let sr = 0, sg = 0, sb = 0, sa = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = ((px + (sx + 0.5) / ss) / size) * 128;
          const v = ((py + (sy + 0.5) / ss) / size) * 128;
          const [r, g, b, a] = sampleMark(u, v, maskable);
          sr += r * (a / 255);
          sg += g * (a / 255);
          sb += b * (a / 255);
          sa += a;
        }
      }
      const alpha = sa * invSamples;
      const idx = (py * size + px) * 4;
      if (alpha > 0.5) {
        const factor = 255 / alpha;
        rgba[idx] = Math.min(255, Math.round(sr * invSamples * factor));
        rgba[idx + 1] = Math.min(255, Math.round(sg * invSamples * factor));
        rgba[idx + 2] = Math.min(255, Math.round(sb * invSamples * factor));
        rgba[idx + 3] = Math.min(255, Math.round(alpha));
      }
    }
  }
  return encodePng(size, size, rgba);
}

// Wrap a 32x32 PNG into a standards-compliant single-image ICO container
function wrapPngAsIco(pngBuf, size = 32) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(1, 4); // count = 1

  const entry = Buffer.alloc(16);
  entry[0] = size === 256 ? 0 : size;
  entry[1] = size === 256 ? 0 : size;
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4); // color planes
  entry.writeUInt16LE(32, 6); // bits per pixel
  entry.writeUInt32LE(pngBuf.length, 8);
  entry.writeUInt32LE(22, 12); // offset = 6 + 16

  return Buffer.concat([header, entry, pngBuf]);
}

const outputs = [
  { file: 'favicon-32x32.png', buf: renderIcon(32, false) },
  { file: 'apple-touch-icon.png', buf: renderIcon(180, true) },
  { file: 'pwa-192x192.png', buf: renderIcon(192, false) },
  { file: 'pwa-512x512.png', buf: renderIcon(512, false) },
  { file: 'pwa-maskable-512x512.png', buf: renderIcon(512, true) },
];

for (const { file, buf } of outputs) {
  fs.writeFileSync(path.join(PUBLIC_DIR, file), buf);
}

const favicon32 = outputs[0].buf;
fs.writeFileSync(path.join(PUBLIC_DIR, 'favicon.ico'), wrapPngAsIco(favicon32, 32));

console.log('Generated Review Desk PWA icons & favicon in /public/');
