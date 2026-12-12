// CanvasView: draws the workspace, checkerboard, document, grids, mirror axis and selection
// marquee onto one <canvas> that covers the workspace. View pan/zoom are in CSS px relative
// to the workspace's top-left; zoom is always an integer.
import { flatten } from '../core/doc.js';
import { screenToPixel, zoomAt, fitView } from '../core/viewmath.js';

const WORK_BG = '#5a5a5a';
const WORK_GRID = '#626262';
const CHECK_A = '#9a9a9a';
const CHECK_B = '#bdbdbd';
const LANTERN = '#f2b33d';

export class CanvasView {
  constructor(canvasEl, workspaceEl) {
    this.canvas = canvasEl;
    this.workspace = workspaceEl;
    this.g = canvasEl.getContext('2d');
    this.doc = null;
    this.view = { zoom: 1, panX: 0, panY: 0 };
    this.showGrid = true;
    this.tileGrid = 0; // 0 | 8 | 16
    this.mirror = false;
    this._selection = null; // null | {x,y,w,h}; use the `selection` accessor
    this.onSelection = null; // (sel|null) => void, called when the rectangle changes
    this.reserveBottom = 0; // room kept free under the fitted canvas (where the selection bar appears)
    this.inset = { right: 0, bottom: 0, top: 0, left: 0 }; // workspace area covered by the layers drawer/sheet
    this.cssW = 0;
    this.cssH = 0;
    this.dpr = 1;
    this._docDirty = true;
    this._dirty = true;
    this._autoFit = true; // keep the doc fitted+centered until the user pans/zooms
    this._onion = null; // PixelImage of the previous frame (character docs), drawn faint under the document
    this.onionAlpha = 0.3;
    this._onionDirty = false;
    this._onionCanvas = document.createElement('canvas');
    this._off = document.createElement('canvas');
    this._offG = this._off.getContext('2d');
    this._raf = 0;

    this._ro = new ResizeObserver(() => this._resize());
    this._ro.observe(workspaceEl);
    this._resize();
    this._tick = this._tick.bind(this);
    this._raf = requestAnimationFrame(this._tick);
  }

  get selection() { return this._selection; }
  set selection(v) {
    const a = this._selection;
    const same = a === v || (a && v && a.x === v.x && a.y === v.y && a.w === v.w && a.h === v.h);
    this._selection = v;
    this._dirty = true;
    if (!same && this.onSelection) this.onSelection(v);
  }

  get onion() { return this._onion; }
  set onion(img) {
    this._onion = img || null;
    this._onionDirty = true;
    this._dirty = true;
  }

  setDoc(doc) {
    this.doc = doc;
    this._off.width = doc.w;
    this._off.height = doc.h;
    this.selection = null;
    this.fit();
    this.markDirty();
  }

  // The document pixels changed: re-flatten and redraw on the next frame.
  markDirty() {
    this._docDirty = true;
    this._dirty = true;
  }

  // Only the view/overlays changed.
  redraw() { this._dirty = true; }

  fit() {
    if (!this.doc || !this.cssW) return;
    this.view = fitView(this.doc.w, this.doc.h, this.cssW - this.inset.left - this.inset.right, this.cssH - this.inset.top - this.inset.bottom - this.reserveBottom);
    this.view = { ...this.view, panX: this.view.panX + this.inset.left, panY: this.view.panY + this.inset.top }; // fitted inside the reserved bands
    this._autoFit = true;
    this._dirty = true;
  }

  // The drawer/sheet covers `right`/`bottom` px of the workspace. Auto-fit views refit to the
  // visible rest; a manual view is panned just enough to bring the canvas (or as much as fits) into it.
  // `top` / `left` are bands kept free around the canvas (character docs: the pad, the linked banner and the preview).
  setInset(right, bottom, top = 0, left = 0) {
    this.inset = { right: Math.max(0, right), bottom: Math.max(0, bottom), top: Math.max(0, top), left: Math.max(0, left) };
    if (!this.doc || !this.cssW) return;
    if (this._autoFit) { this.fit(); return; }
    if (!this.inset.right && !this.inset.bottom && !this.inset.top && !this.inset.left) return;
    const aw = this.cssW - this.inset.left - this.inset.right, ah = this.cssH - this.inset.top - this.inset.bottom;
    const dw = this.doc.w * this.view.zoom, dh = this.doc.h * this.view.zoom;
    const place = (pan, d, a) => (d <= a ? Math.min(Math.max(pan, 0), a - d) : Math.min(Math.max(pan, a - d), 0));
    const panX = this.inset.left + place(this.view.panX - this.inset.left, dw, aw), panY = this.inset.top + place(this.view.panY - this.inset.top, dh, ah);
    if (panX !== this.view.panX || panY !== this.view.panY) {
      this.view = { ...this.view, panX, panY };
      this._dirty = true;
    }
  }

  // Keep `px` of the workspace bottom free when auto-fitting (see selbar.js). Manual views are left alone.
  setReserveBottom(px) {
    this.reserveBottom = Math.max(0, px);
    if (this._autoFit) this.fit();
  }

  zoomAt(newZoom, cx, cy) {
    this.view = zoomAt(this.view, newZoom, cx, cy);
    this._autoFit = false;
    this._dirty = true;
  }

  panBy(dx, dy) {
    this.view = { ...this.view, panX: this.view.panX + dx, panY: this.view.panY + dy };
    this._autoFit = false;
    this._dirty = true;
  }

  // Workspace-relative -> canvas pixel; arguments are CLIENT coordinates.
  screenToPixel(clientX, clientY) {
    const r = this.workspace.getBoundingClientRect();
    const v = { ...this.view, panX: Math.round(this.view.panX), panY: Math.round(this.view.panY) };
    return screenToPixel(v, clientX - r.left, clientY - r.top);
  }

  // Re-measure now (the workspace was hidden and has just been shown again).
  refreshSize() { this._resize(); }

  _resize() {
    const w = this.workspace.clientWidth;
    const h = this.workspace.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    this.cssW = w;
    this.cssH = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    if (this.doc && this._autoFit) this.fit();
    this._dirty = true;
  }

  _tick(now) {
    this._raf = requestAnimationFrame(this._tick);
    if (this.selection) this._dirty = true; // marching ants
    if (!this._dirty || !this.doc || !this.cssW) return;
    this._dirty = false;
    this._draw(now || 0);
  }

  _draw(now) {
    const { g, doc, cssW, cssH, dpr } = this;
    // pan is kept as a float while dragging; only the drawing (and hit-testing) snaps to whole px
    const { zoom } = this.view;
    const panX = Math.round(this.view.panX), panY = Math.round(this.view.panY);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.imageSmoothingEnabled = false;

    // workspace + faint 16px grid
    g.fillStyle = WORK_BG;
    g.fillRect(0, 0, cssW, cssH);
    g.fillStyle = WORK_GRID;
    for (let x = 0; x < cssW; x += 16) g.fillRect(x, 0, 1, cssH);
    for (let y = 0; y < cssH; y += 16) g.fillRect(0, y, cssW, 1);

    const dw = doc.w * zoom;
    const dh = doc.h * zoom;
    // visible part of the document, in screen px
    const vx0 = Math.max(0, panX), vy0 = Math.max(0, panY);
    const vx1 = Math.min(cssW, panX + dw), vy1 = Math.min(cssH, panY + dh);
    if (vx1 <= vx0 || vy1 <= vy0) return;

    g.save();
    g.beginPath();
    g.rect(vx0, vy0, vx1 - vx0, vy1 - vy0);
    g.clip();

    // checkerboard: one checker per canvas pixel at zoom >= 8, else per 8 canvas px
    const cell = (zoom >= 8 ? 1 : 8) * zoom;
    g.fillStyle = CHECK_A;
    g.fillRect(vx0, vy0, vx1 - vx0, vy1 - vy0);
    g.fillStyle = CHECK_B;
    const c0 = Math.floor((vx0 - panX) / cell), c1 = Math.ceil((vx1 - panX) / cell);
    const r0 = Math.floor((vy0 - panY) / cell), r1 = Math.ceil((vy1 - panY) / cell);
    for (let r = r0; r < r1; r++) {
      for (let c = c0 + (((c0 + r) & 1) ? 0 : 1); c < c1; c += 2) {
        g.fillRect(panX + c * cell, panY + r * cell, cell, cell);
      }
    }

    // onion skin: the previous frame, faint, over the checkerboard and under the document
    if (this._onion) {
      if (this._onionDirty) {
        this._onionDirty = false;
        const o = this._onion, c = this._onionCanvas;
        c.width = o.w; c.height = o.h;
        c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(o.data.buffer.slice(0)), o.w, o.h), 0, 0);
      }
      g.globalAlpha = this.onionAlpha;
      g.drawImage(this._onionCanvas, panX, panY, dw, dh);
      g.globalAlpha = 1;
    }

    // document pixels
    if (this._docDirty) {
      this._docDirty = false;
      const flat = flatten(doc, { useOpacity: true }); // opacity is a view-only setting
      this._offG.putImageData(new ImageData(new Uint8ClampedArray(flat.data.buffer), doc.w, doc.h), 0, 0);
    }
    g.drawImage(this._off, panX, panY, dw, dh);

    // pixel grid
    if (this.showGrid && zoom >= 8) {
      g.fillStyle = 'rgba(0,0,0,0.18)';
      const i0 = Math.max(0, Math.floor((vx0 - panX) / zoom)), i1 = Math.min(doc.w, Math.ceil((vx1 - panX) / zoom));
      const j0 = Math.max(0, Math.floor((vy0 - panY) / zoom)), j1 = Math.min(doc.h, Math.ceil((vy1 - panY) / zoom));
      for (let i = i0; i <= i1; i++) g.fillRect(panX + i * zoom, vy0, 1, vy1 - vy0);
      for (let j = j0; j <= j1; j++) g.fillRect(vx0, panY + j * zoom, vx1 - vx0, 1);
    }

    // tile grid
    if (this.tileGrid) {
      g.fillStyle = 'rgba(255,255,255,0.35)';
      const n = this.tileGrid * zoom;
      for (let x = panX; x <= panX + dw; x += n) g.fillRect(x, vy0, 1, vy1 - vy0);
      for (let y = panY; y <= panY + dh; y += n) g.fillRect(vx0, y, vx1 - vx0, 1);
    }
    g.restore();

    // mirror axis (mirrored x -> w-1-x, so the axis is the vertical center line)
    if (this.mirror) {
      g.save();
      g.strokeStyle = LANTERN;
      g.lineWidth = 2;
      g.setLineDash([6, 4]);
      g.beginPath();
      g.moveTo(panX + dw / 2, Math.max(0, panY));
      g.lineTo(panX + dw / 2, Math.min(cssH, panY + dh));
      g.stroke();
      g.restore();
    }

    // selection marquee (animated dashes, black under lantern)
    const s = this.selection;
    if (s) {
      const x = panX + s.x * zoom + 0.5, y = panY + s.y * zoom + 0.5;
      const w = s.w * zoom - 1, h = s.h * zoom - 1;
      const off = Math.floor(now / 80) % 8;
      g.save();
      g.lineWidth = 1;
      g.setLineDash([4, 4]);
      g.strokeStyle = '#000';
      g.lineDashOffset = -off;
      g.strokeRect(x, y, w, h);
      g.strokeStyle = LANTERN;
      g.lineDashOffset = -off + 4;
      g.strokeRect(x, y, w, h);
      g.restore();
    }
  }

  destroy() {
    cancelAnimationFrame(this._raf);
    this._ro.disconnect();
  }
}
