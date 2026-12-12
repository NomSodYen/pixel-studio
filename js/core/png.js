// Minimal exact PNG writer (RGBA 8-bit, no premultiplication, filter 0). Needs CompressionStream
// ('deflate' = zlib format, which is what IDAT wants); callers fall back to canvas without it.
let table = null;
function crcTable() {
  if (table) return table;
  table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
}
export function crc32(bytes, crc = 0) {
  const t = crcTable();
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = t[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}

export const hasCompression = () => typeof CompressionStream === 'function';

async function zlib(bytes) {
  const cs = new CompressionStream('deflate');
  const w = cs.writable.getWriter();
  w.write(bytes);
  w.close();
  return new Uint8Array(await new Response(cs.readable).arrayBuffer());
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

// tEXt payload: keyword, NUL, text. Both Latin-1 (PNG spec); the keyword is 1-79 printable characters.
function textChunk(keyword, text) {
  if (!/^[\x20-\x7e\xa1-\xff]{1,79}$/.test(keyword)) throw new Error('png tEXt keyword must be 1-79 Latin-1 characters');
  if (typeof text !== 'string' || /[^\x01-\xff]/.test(text)) throw new Error('png tEXt text must be Latin-1');
  const bytes = new Uint8Array(keyword.length + 1 + text.length);
  for (let i = 0; i < keyword.length; i++) bytes[i] = keyword.charCodeAt(i);
  for (let i = 0; i < text.length; i++) bytes[keyword.length + 1 + i] = text.charCodeAt(i);
  return chunk('tEXt', bytes);
}

// img: PixelImage (data = Uint32 packed ABGR, i.e. bytes r,g,b,a on little-endian machines)
// text: optional { keyword: string } written as tEXt chunks right after IHDR (none by default).
export async function encodePng(img, { text } = {}) {
  const { w, h } = img;
  const src = new Uint8Array(img.data.buffer, img.data.byteOffset, w * h * 4);
  const raw = new Uint8Array(h * (1 + w * 4));
  for (let y = 0; y < h; y++) raw.set(src.subarray(y * w * 4, (y + 1) * w * 4), y * (1 + w * 4) + 1);
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const parts = [
    Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    chunk('IHDR', ihdr),
    ...Object.entries(text || {}).map(([k, v]) => textChunk(k, v)),
    chunk('IDAT', await zlib(raw)), chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
