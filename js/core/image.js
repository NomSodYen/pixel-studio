// Raster core: color packing, PixelImage and shape/fill helpers. No DOM, no deps.

export const TRANSPARENT = 0;

export function rgba(r, g, b, a = 255) {
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

export function unpack(c) {
  return [c & 255, (c >>> 8) & 255, (c >>> 16) & 255, (c >>> 24) & 255];
}

export class PixelImage {
  constructor(w, h, data) {
    this.w = w;
    this.h = h;
    this.data = data || new Uint32Array(w * h);
  }
  inBounds(x, y) {
    return x >= 0 && y >= 0 && x < this.w && y < this.h;
  }
  get(x, y) {
    return this.inBounds(x, y) ? this.data[y * this.w + x] : TRANSPARENT;
  }
  set(x, y, c) {
    if (this.inBounds(x, y)) this.data[y * this.w + x] = c;
  }
  clone() {
    return new PixelImage(this.w, this.h, this.data.slice());
  }
}

// Bresenham, inclusive, start -> end.
export function linePoints(x0, y0, x1, y1) {
  const pts = [];
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0, y = y0;
  for (;;) {
    pts.push([x, y]);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x += sx; }
    if (e2 <= dx) { err += dx; y += sy; }
  }
  return pts;
}

// Drop L-corner points so strokes stay one pixel thick.
export function pixelPerfect(points) {
  if (points.length < 3) return points.slice();
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = out[out.length - 1], [cx, cy] = points[i], [nx, ny] = points[i + 1];
    const diag = Math.abs(nx - px) === 1 && Math.abs(ny - py) === 1;
    const orthoPrev = Math.abs(cx - px) + Math.abs(cy - py) === 1;
    const orthoNext = Math.abs(cx - nx) + Math.abs(cy - ny) === 1;
    if (!(diag && orthoPrev && orthoNext)) out.push(points[i]);
  }
  out.push(points[points.length - 1]);
  return out;
}

export function rectPoints(x0, y0, x1, y1, filled) {
  const ax = Math.min(x0, x1), bx = Math.max(x0, x1);
  const ay = Math.min(y0, y1), by = Math.max(y0, y1);
  const pts = [];
  for (let y = ay; y <= by; y++) {
    for (let x = ax; x <= bx; x++) {
      if (filled || x === ax || x === bx || y === ay || y === by) pts.push([x, y]);
    }
  }
  return pts;
}

// Pixel-center inside test against the bounding-box ellipse; outline = filled
// pixels with a 4-neighbour outside. Row-major, no duplicates.
export function ellipsePoints(x0, y0, x1, y1, filled) {
  const ax = Math.min(x0, x1), bx = Math.max(x0, x1);
  const ay = Math.min(y0, y1), by = Math.max(y0, y1);
  const w = bx - ax + 1, h = by - ay + 1;
  const rx = w / 2, ry = h / 2;
  const inside = new Uint8Array(w * h);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const dx = (i + 0.5 - rx) / rx, dy = (j + 0.5 - ry) / ry;
      inside[j * w + i] = dx * dx + dy * dy <= 1 ? 1 : 0;
    }
  }
  const at = (i, j) => (i >= 0 && j >= 0 && i < w && j < h ? inside[j * w + i] : 0);
  const pts = [];
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      if (!inside[j * w + i]) continue;
      if (filled || !(at(i - 1, j) && at(i + 1, j) && at(i, j - 1) && at(i, j + 1))) {
        pts.push([ax + i, ay + j]);
      }
    }
  }
  return pts;
}

// Indices to change: 4-way contiguous exact-color region. Iterative scanline.
export function floodFill(img, x, y, color) {
  if (!img.inBounds(x, y)) return new Uint32Array(0);
  const { w, h, data } = img;
  const target = data[y * w + x];
  if (target === color) return new Uint32Array(0);
  const seen = new Uint8Array(w * h);
  const out = [];
  const stack = [x, y];
  while (stack.length) {
    const cy = stack.pop(), cx = stack.pop();
    if (seen[cy * w + cx] || data[cy * w + cx] !== target) continue;
    let l = cx, r = cx;
    while (l > 0 && !seen[cy * w + l - 1] && data[cy * w + l - 1] === target) l--;
    while (r < w - 1 && !seen[cy * w + r + 1] && data[cy * w + r + 1] === target) r++;
    for (let i = l; i <= r; i++) {
      seen[cy * w + i] = 1;
      out.push(cy * w + i);
    }
    for (const ny of [cy - 1, cy + 1]) {
      if (ny < 0 || ny >= h) continue;
      let inRun = false;
      for (let i = l; i <= r; i++) {
        const ok = !seen[ny * w + i] && data[ny * w + i] === target;
        if (ok && !inRun) stack.push(i, ny);
        inRun = ok;
      }
    }
  }
  return Uint32Array.from(out);
}

export function flipH(img) {
  const o = new PixelImage(img.w, img.h);
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) o.data[y * img.w + (img.w - 1 - x)] = img.data[y * img.w + x];
  }
  return o;
}

export function flipV(img) {
  const o = new PixelImage(img.w, img.h);
  for (let y = 0; y < img.h; y++) {
    o.data.set(img.data.subarray(y * img.w, (y + 1) * img.w), (img.h - 1 - y) * img.w);
  }
  return o;
}

// Clockwise.
export function rotate90(img) {
  const o = new PixelImage(img.h, img.w);
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) o.data[x * o.w + (img.h - 1 - y)] = img.data[y * img.w + x];
  }
  return o;
}

// Bottom -> top, non-premultiplied source-over. parts: [{img, alpha}] with alpha 0..1 multiplying the
// image's own alpha. All images are w x h.
export function compositeImages(w, h, parts) {
  const out = new PixelImage(w, h);
  const n = w * h;
  for (let i = 0; i < n; i++) {
    let r = 0, g = 0, b = 0, a = 0; // non-premultiplied, a in 0..1
    for (const P of parts) {
      const c = P.img.data[i];
      const sa = ((c >>> 24) / 255) * P.alpha;
      if (sa <= 0) continue;
      const oa = sa + a * (1 - sa);
      r = ((c & 255) * sa + r * a * (1 - sa)) / oa;
      g = (((c >>> 8) & 255) * sa + g * a * (1 - sa)) / oa;
      b = (((c >>> 16) & 255) * sa + b * a * (1 - sa)) / oa;
      a = oa;
    }
    if (a > 0) {
      out.data[i] = ((Math.round(a * 255) << 24) | (Math.round(b) << 16) | (Math.round(g) << 8) | Math.round(r)) >>> 0;
    }
  }
  return out;
}
