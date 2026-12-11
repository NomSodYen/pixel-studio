// Document model: layers and layer operations. No DOM, no deps.
// Every layer op mutates the doc and returns a Patch (or null when nothing happened).
import { PixelImage, compositeImages } from './image.js';
import { isCharacter, makeCharLayer } from './anim.js';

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
  const lname = name || `เลเยอร์ ${doc.layers.length + 1}`;
  const layer = isCharacter(doc) ? makeCharLayer(doc, lname) : makeLayer(doc.w, doc.h, lname);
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
  const parts = [];
  for (const L of doc.layers) if (L.visible) parts.push({ img: L.img, alpha: useOpacity ? L.opacity : 1 });
  return compositeImages(doc.w, doc.h, parts);
}
