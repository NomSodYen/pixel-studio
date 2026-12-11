// Drawing tools. No DOM, no deps. Tools get INTEGER canvas coords (floored again defensively).
// ToolContext = { doc, history, color, mirror, filled?, setColor, onPreview? }
import {
  TRANSPARENT, PixelImage, linePoints, pixelPerfect, rectPoints, ellipsePoints,
  floodFill, flipH, flipV, rotate90,
} from './image.js';
import { flatten } from './doc.js';
import { StrokeBuffer } from './history.js';

const fl = (n) => Math.floor(n);
const activeLayer = (ctx) => ctx.doc.layers[ctx.doc.active];
const preview = (ctx, pts) => { if (ctx.onPreview) ctx.onPreview(pts); };

function blockedReason(layer) {
  if (!layer) return 'hidden';
  if (layer.readOnly) return 'linked';
  if (layer.locked) return 'locked';
  if (!layer.visible) return 'hidden';
  return null;
}

function paintPoints(ctx, sb, pts, color) {
  const w = ctx.doc.w;
  for (const [x, y] of pts) {
    sb.set(x, y, color);
    if (ctx.mirror) sb.set(w - 1 - x, y, color);
  }
}

function finish(ctx, sb) {
  const patch = sb.toPatch();
  if (patch) ctx.history.push(patch);
}

// --- pen / eraser ---------------------------------------------------------
function makeBrush(id, eraser) {
  let s = null; // { sb, pts, last, ctx }
  const colorOf = (ctx) => (eraser ? TRANSPARENT : ctx.color);
  const repaint = (ctx) => {
    s.sb.revert();
    paintPoints(ctx, s.sb, pixelPerfect(s.pts), colorOf(ctx));
    preview(ctx, s.pts);
  };
  const tool = {
    id,
    down(ctx, x, y) {
      if (s) tool.up(s.ctx, s.last[0], s.last[1]);
      const layer = activeLayer(ctx);
      const b = blockedReason(layer);
      if (b) return { blocked: b };
      x = fl(x); y = fl(y);
      s = { sb: new StrokeBuffer(layer), pts: [[x, y]], last: [x, y], ctx };
      repaint(ctx);
    },
    move(ctx, x, y) {
      if (!s) return;
      x = fl(x); y = fl(y);
      if (x === s.last[0] && y === s.last[1]) return;
      const seg = linePoints(s.last[0], s.last[1], x, y);
      for (let i = 1; i < seg.length; i++) s.pts.push(seg[i]);
      s.last = [x, y];
      repaint(ctx);
    },
    up(ctx, x, y) {
      if (!s) return;
      if (x !== undefined && y !== undefined) tool.move(ctx, x, y);
      const cur = s;
      s = null;
      finish(ctx, cur.sb);
    },
    cancel(ctx) {
      if (!s) return;
      s.sb.revert();
      s = null;
      preview(ctx);
    },
  };
  return tool;
}

// --- fill -----------------------------------------------------------------
const fill = {
  id: 'fill',
  down(ctx, x, y) {
    const layer = activeLayer(ctx);
    const b = blockedReason(layer);
    if (b) return { blocked: b };
    const idx = floodFill(layer.img, fl(x), fl(y), ctx.color);
    if (!idx.length) return;
    const sb = new StrokeBuffer(layer);
    const w = layer.img.w;
    for (let k = 0; k < idx.length; k++) sb.set(idx[k] % w, (idx[k] / w) | 0, ctx.color);
    finish(ctx, sb);
    preview(ctx);
  },
  move() {},
  up() {},
  cancel() {},
};

// --- line / rect / ellipse ------------------------------------------------
function makeShape(id, pointsFn) {
  let s = null; // { sb, x0, y0, x1, y1 }
  const repaint = (ctx) => {
    s.sb.revert();
    const pts = pointsFn(s.x0, s.y0, s.x1, s.y1, !!ctx.filled);
    paintPoints(ctx, s.sb, pts, ctx.color);
    preview(ctx, pts);
  };
  const tool = {
    id,
    down(ctx, x, y) {
      if (s) tool.up(ctx);
      const layer = activeLayer(ctx);
      const b = blockedReason(layer);
      if (b) return { blocked: b };
      x = fl(x); y = fl(y);
      s = { sb: new StrokeBuffer(layer), x0: x, y0: y, x1: x, y1: y };
      repaint(ctx);
    },
    move(ctx, x, y) {
      if (!s) return;
      x = fl(x); y = fl(y);
      if (x === s.x1 && y === s.y1) return;
      s.x1 = x; s.y1 = y;
      repaint(ctx);
    },
    up(ctx, x, y) {
      if (!s) return;
      if (x !== undefined && y !== undefined) tool.move(ctx, x, y);
      const cur = s;
      s = null;
      finish(ctx, cur.sb);
    },
    cancel(ctx) {
      if (!s) return;
      s.sb.revert();
      s = null;
      preview(ctx);
    },
  };
  return tool;
}

// --- picker ---------------------------------------------------------------
function makePicker() {
  let flat = null;
  const sample = (ctx, x, y) => {
    if (!flat) return;
    x = fl(x); y = fl(y);
    if (!flat.inBounds(x, y)) return;
    const c = flat.get(x, y);
    if ((c >>> 24) === 0) return;
    ctx.setColor((c | 0xff000000) >>> 0); // a picked colour is always fully opaque
  };
  return {
    id: 'picker',
    down(ctx, x, y) { flat = flatten(ctx.doc, { useOpacity: false }); sample(ctx, x, y); },
    move(ctx, x, y) { sample(ctx, x, y); },
    up() { flat = null; },
    cancel() { flat = null; },
  };
}

// --- select ---------------------------------------------------------------
// Module-level selection state (single document at a time):
//   sel   = { x, y, w, h } | null          current selection rectangle (canvas px)
//   float = null | { layer, sb, pixels, srcX, srcY, srcW, srcH }
//     While floating, the lifted pixels are already removed from the layer and drawn at
//     (sel.x, sel.y) directly in layer data; `sb` records everything for ONE patch on commit.
let sel = null;
let float = null;
let mode = null; // null | { type:'rect', ax, ay, moved } | { type:'move', ax, ay, ox, oy, moved }

const inside = (r, x, y) => !!r && x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h;

function renderFloat() {
  const { sb, pixels, srcX, srcY, srcW, srcH } = float;
  sb.revert();
  for (let j = 0; j < srcH; j++) for (let i = 0; i < srcW; i++) sb.set(srcX + i, srcY + j, TRANSPARENT);
  for (let j = 0; j < pixels.h; j++) {
    for (let i = 0; i < pixels.w; i++) {
      const c = pixels.data[j * pixels.w + i];
      if ((c >>> 24) !== 0) sb.set(sel.x + i, sel.y + j, c);
    }
  }
}

function lift(ctx) {
  if (float) return null;
  const layer = activeLayer(ctx);
  const b = blockedReason(layer);
  if (b) return { blocked: b };
  const pixels = new PixelImage(sel.w, sel.h);
  for (let j = 0; j < sel.h; j++) {
    for (let i = 0; i < sel.w; i++) pixels.data[j * sel.w + i] = layer.img.get(sel.x + i, sel.y + j);
  }
  float = { layer, sb: new StrokeBuffer(layer), pixels, srcX: sel.x, srcY: sel.y, srcW: sel.w, srcH: sel.h };
  renderFloat();
  return null;
}

function commitSelection(ctx) {
  if (!float) return;
  const f = float;
  float = null;
  mode = null; // a drag in progress ends here; later moves must not touch the (gone) float
  const patch = f.sb.toPatch();
  if (patch) ctx.history.push(patch);
  preview(ctx);
}

function transform(ctx, fn) {
  if (!sel) return;
  const blocked = lift(ctx);
  if (blocked) return blocked;
  float.pixels = fn(float.pixels);
  sel = { x: sel.x, y: sel.y, w: float.pixels.w, h: float.pixels.h };
  renderFloat();
  commitSelection(ctx);
}

function deleteSelection(ctx) {
  if (!sel) return;
  if (float) {
    const f = float;
    float = null;
    f.sb.revert();
    for (let j = 0; j < f.srcH; j++) for (let i = 0; i < f.srcW; i++) f.sb.set(f.srcX + i, f.srcY + j, TRANSPARENT);
    const patch = f.sb.toPatch();
    if (patch) ctx.history.push(patch);
  } else {
    const layer = activeLayer(ctx);
    const b = blockedReason(layer);
    if (b) return { blocked: b };
    const sb = new StrokeBuffer(layer);
    for (let j = 0; j < sel.h; j++) for (let i = 0; i < sel.w; i++) sb.set(sel.x + i, sel.y + j, TRANSPARENT);
    finish(ctx, sb);
  }
  sel = null;
  mode = null;
  preview(ctx);
}

function clipRect(ctx, x0, y0, x1, y1) {
  const ax = Math.max(0, Math.min(x0, x1)), bx = Math.min(ctx.doc.w - 1, Math.max(x0, x1));
  const ay = Math.max(0, Math.min(y0, y1)), by = Math.min(ctx.doc.h - 1, Math.max(y0, y1));
  if (bx < ax || by < ay) return null;
  return { x: ax, y: ay, w: bx - ax + 1, h: by - ay + 1 };
}

const select = {
  id: 'select',
  down(ctx, x, y) {
    x = fl(x); y = fl(y);
    mode = null;
    if (inside(sel, x, y)) {
      const blocked = lift(ctx);
      if (blocked) return blocked;
      mode = { type: 'move', ax: x, ay: y, ox: sel.x, oy: sel.y, moved: false };
      return;
    }
    commitSelection(ctx);
    sel = null;
    mode = { type: 'rect', ax: x, ay: y, moved: false };
    sel = clipRect(ctx, x, y, x, y);
    preview(ctx);
  },
  move(ctx, x, y) {
    if (!mode) return;
    x = fl(x); y = fl(y);
    mode.moved = true;
    if (mode.type === 'rect') {
      sel = clipRect(ctx, mode.ax, mode.ay, x, y);
    } else {
      sel = { x: mode.ox + x - mode.ax, y: mode.oy + y - mode.ay, w: sel.w, h: sel.h };
      renderFloat();
    }
    preview(ctx);
  },
  up(ctx, x, y) {
    if (!mode) return;
    if (x !== undefined && y !== undefined) select.move(ctx, x, y);
    // a click without dragging deselects
    if (mode.type === 'rect' && !mode.moved) sel = null;
    mode = null;
    preview(ctx);
  },
  cancel(ctx) {
    if (!mode) return;
    if (mode.type === 'rect') {
      sel = null;
    } else {
      sel = { x: mode.ox, y: mode.oy, w: sel.w, h: sel.h };
      renderFloat();
    }
    mode = null;
    preview(ctx);
  },
};

// Put lifted pixels back exactly as before the lift; no patch; selection stays at its source.
// Returns true when the float had visibly changed something (so an undo can stop right here).
function cancelFloat(ctx) {
  if (!float) return false;
  const f = float;
  float = null;
  mode = null;
  const visible = f.sb.changed > 0;
  f.sb.revert();
  sel = { x: f.srcX, y: f.srcY, w: f.srcW, h: f.srcH };
  if (ctx) preview(ctx);
  return visible;
}

// Undo/redo while floating: if the float had moved something, cancelling it IS the undo step.
export function installSelectionGuard(history, getCtx) {
  history.beforeUndoRedo = () => selectionApi.cancelFloat(getCtx());
}

export const selectionApi = {
  cancelFloat,
  getSelection: () => (sel ? { ...sel } : null),
  isFloating: () => !!float,
  commitSelection,
  clearSelection(ctx) { commitSelection(ctx); sel = null; mode = null; if (ctx) preview(ctx); },
  selectionFlipH: (ctx) => transform(ctx, flipH),
  selectionFlipV: (ctx) => transform(ctx, flipV),
  selectionRotate90: (ctx) => transform(ctx, rotate90),
  deleteSelection,
};

export const TOOLS = {
  pen: makeBrush('pen', false),
  eraser: makeBrush('eraser', true),
  fill,
  line: makeShape('line', (x0, y0, x1, y1) => linePoints(x0, y0, x1, y1)),
  rect: makeShape('rect', rectPoints),
  ellipse: makeShape('ellipse', ellipsePoints),
  picker: makePicker(),
  select,
};
