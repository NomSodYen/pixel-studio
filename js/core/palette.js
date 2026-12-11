// Palette helpers: hex <-> packed color, luminance, auto ramps, game palette loading. No DOM.
import { rgba, unpack } from './image.js';

const HEX_RE = /^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/;

export function hexToColor(hex) {
  const m = typeof hex === 'string' ? HEX_RE.exec(hex) : null;
  if (!m) throw new Error(`Bad hex color: ${hex}`);
  const v = parseInt(m[1], 16);
  const a = m[2] ? parseInt(m[2], 16) : 255;
  return rgba((v >> 16) & 255, (v >> 8) & 255, v & 255, a);
}

export function colorToHex(c) {
  const [r, g, b, a] = unpack(c);
  const h = (n) => n.toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}${a < 255 ? h(a) : ''}`;
}

export function luminance(c) {
  const lin = (n) => {
    const s = n / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = unpack(c);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
  let h = 0;
  if (d > 0) {
    h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return [h, mx === 0 ? 0 : d / mx, mx];
}

function hsvToRgb(h, s, v) {
  const f = (n) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [f(5), f(3), f(1)].map((x) => Math.round(x * 255));
}

// Move hue `from` toward `to` along the shorter arc by at most `amount` degrees.
function moveHue(from, to, amount) {
  let diff = ((to - from + 540) % 360) - 180;
  if (Math.abs(diff) <= amount) return to;
  return (from + Math.sign(diff) * amount + 360) % 360;
}

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// Mix toward white (ceil) or black (floor) so a step always moves at least 1 level when possible.
function mixToward(c, target, t) {
  const [r, g, b, a] = unpack(c);
  const round = target === 255 ? Math.ceil : Math.floor;
  const m = (x) => round(x + (target - x) * t);
  return rgba(m(r), m(g), m(b), a);
}

export function makeRamp(c, steps = 5) {
  const [r, g, b, a] = unpack(c);
  const [h, s, v] = rgbToHsv(r, g, b);
  const mid = Math.floor(steps / 2);
  const grey = s < 0.08; // pure value ramp: no hue shift, no saturation change
  const ramp = new Array(steps);
  ramp[mid] = c;
  for (let i = mid - 1; i >= 0; i--) ramp[i] = step(i - mid, ramp[i + 1]);
  for (let i = mid + 1; i < steps; i++) ramp[i] = step(i - mid, ramp[i - 1]);
  return ramp;

  function step(d, prev) {
    const n = Math.abs(d);
    const nv = clamp(v + d * 0.13, 0.06, 0.98);
    let ns = s, nh = h;
    if (!grey) {
      ns = d < 0 ? clamp(s + 0.06 * n, 0, 1) : clamp(s - 0.08 * n, 0, 1);
      nh = d < 0 ? moveHue(h, 240, 8 * n) : moveHue(h, 60, 6 * n);
    }
    const [nr, ng, nb] = hsvToRgb(nh, ns, nv);
    const cand = rgba(nr, ng, nb, a);
    const ok = d < 0 ? luminance(cand) < luminance(prev) : luminance(cand) > luminance(prev);
    // Clamped extremes: keep the ramp ordered by mixing the previous step toward black/white.
    return ok ? cand : mixToward(prev, d < 0 ? 0 : 255, 0.25);
  }
}

function validatePalette(p) {
  const hexes = (arr) => Array.isArray(arr) && arr.every((x) => typeof x === 'string' && HEX_RE.test(x));
  if (!p || typeof p !== 'object' || !hexes(p.colors)) {
    throw new Error('Invalid game palette: "colors" must be an array of hex strings');
  }
  for (const key of ['ramps', 'skin']) {
    if (p[key] !== undefined && !(Array.isArray(p[key]) && p[key].every(hexes))) {
      throw new Error(`Invalid game palette: "${key}" must be an array of hex-string arrays`);
    }
  }
  return p;
}

export async function loadGamePalette(fetchFn = fetch) {
  const res = await fetchFn('data/palette-zombie.json');
  if (!res || !res.ok) throw new Error(`Could not load game palette (HTTP ${res && res.status})`);
  return validatePalette(await res.json());
}
