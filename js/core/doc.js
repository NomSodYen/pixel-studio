// Document model: layers and layer operations. No DOM, no deps.
// Every layer op mutates the doc and returns a Patch (or null when nothing happened).
import { PixelImage } from './image.js';

function makeLayer(w, h, name) {
  return {
    id: crypto.randomUUID(),
    name,
    visible: true,
    locked: false,
    opacity: 1,
    img: new PixelImage(w, h),
  };
}

export function createDoc({ w, h, name = 'Untitled' }) {
  return {
    id: crypto.randomUUID(),
    name,
    w,
    h,
    layers: [makeLayer(w, h, 'เลเยอร์ 1')],
    active: 0,
  };
}

export function clampActive(doc) {
  doc.active = Math.max(0, Math.min(doc.layers.length - 1, doc.active));
}

export function addLayer(doc, name) {
  const activeBefore = doc.active;
  const layer = makeLayer(doc.w, doc.h, name || `เลเยอร์ ${doc.layers.length + 1}`);
  const index = doc.active + 1;
  doc.layers.splice(index, 0, layer);
  doc.active = index;
  return { type: 'layer-add', index, layer, activeBefore, activeAfter: index };
}

export function removeLayer(doc, index) {
  if (doc.layers.length <= 1 || index < 0 || index >= doc.layers.length) return null;
  const activeBefore = doc.active;
  const [layer] = doc.layers.splice(index, 1);
  if (doc.active > index || doc.active >= doc.layers.length) doc.active -= 1;
  clampActive(doc);
  return { type: 'layer-remove', index, layer, activeBefore, activeAfter: doc.active };
}

export function moveLayer(doc, from, to) {
  const n = doc.layers.length;
  if (from === to || from < 0 || to < 0 || from >= n || to >= n) return null;
  const activeBefore = doc.active;
  const activeLayer = doc.layers[doc.active];
  const [layer] = doc.layers.splice(from, 1);
  doc.layers.splice(to, 0, layer);
  doc.active = doc.layers.indexOf(activeLayer);
  return { type: 'layer-move', from, to, activeBefore, activeAfter: doc.active };
}

const PROPS = ['name', 'visible', 'locked', 'opacity'];

export function setLayerProp(doc, index, key, value) {
  const layer = doc.layers[index];
  if (!layer || !PROPS.includes(key) || layer[key] === value) return null;
  const before = layer[key];
  layer[key] = value;
  return { type: 'layer-prop', layerId: layer.id, key, before, after: value };
}

// Visible layers bottom -> top, source-over. Layer opacity is a VIEW setting (spec 7.2): the
// on-screen canvas passes useOpacity:true (the default); export, the picker and thumbnails pass false.
export function flatten(doc, { useOpacity = true } = {}) {
  const out = new PixelImage(doc.w, doc.h);
  const n = doc.w * doc.h;
  for (let i = 0; i < n; i++) {
    let r = 0, g = 0, b = 0, a = 0; // non-premultiplied, a in 0..1
    for (const L of doc.layers) {
      if (!L.visible) continue;
      const c = L.img.data[i];
      const sa = ((c >>> 24) / 255) * (useOpacity ? L.opacity : 1);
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
