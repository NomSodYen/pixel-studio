// Gesture state machine: pointer events in, view/stroke actions out. Pure, no DOM.
//
// Action shapes:
//   {kind:'stroke-start'|'stroke-move'|'stroke-end'|'stroke-cancel', x, y}  raw screen coords (floats)
//   {kind:'pan', dx, dy}                       incremental since the previous action
//   {kind:'pinch', scale, cx, cy, dx, dy}      scale is CUMULATIVE relative to the finger distance
//                                              at pinch start; cx,cy = current centroid; dx,dy =
//                                              centroid movement since the previous pinch action
//                                              (incremental). begin:true marks the first action of
//                                              a pinch (consumer snapshots its zoom there).
//   {kind:'pinch', scale:1, ..., reset:true}   compensation: restore the scale from before the gesture
//   {kind:'undo'} | {kind:'redo'}
// A 2/3-finger tap emits live pan/pinch while fingers move; on recognizing the tap it first emits
// compensating actions (pan by -total, pinch reset) so the view returns, then undo/redo.

const TAP_MS = 300;
const TAP_SLOP = 12;

export class GestureMachine {
  constructor({ fingerDraw = false } = {}) {
    this.fingerDraw = fingerDraw;
    this.spaceHeld = false;
    this.penId = null;
    this.mouse = null; // {id, mode:'stroke'|'pan', x, y}
    this.touches = new Map(); // id -> {x, y, sx, sy}
    this.ignored = new Set(); // touch ids ignored for their whole life
    this.touchStrokeId = null;
    this.g = null; // current touch gesture
    this.lastPenT = -Infinity; // time of the latest pen event (palm-tap suppression)
  }

  // Forget every tracked pointer (tab came back, project opened). Returns the actions needed to
  // close an open stroke, so a half-finished stroke is cancelled rather than left dangling.
  reset() {
    const out = [];
    if (this.penId !== null || this.touchStrokeId !== null || (this.mouse && this.mouse.mode === 'stroke')) {
      out.push({ kind: 'stroke-cancel', x: 0, y: 0 });
    }
    this.penId = null;
    this.mouse = null;
    this.touches.clear();
    this.ignored.clear();
    this.touchStrokeId = null;
    this.g = null;
    this.lastPenT = -Infinity;
    return out;
  }

  handle(ev) {
    switch (ev.pointerType) {
      case 'pen': return this._pen(ev);
      case 'touch': return this._touch(ev);
      default: return this._mouse(ev);
    }
  }

  // ---- pen ----
  _pen(ev) {
    const out = [];
    // hover moves of an untracked pen do not count as pen activity
    if (ev.t !== undefined && (ev.type === 'down' || ev.id === this.penId)) this.lastPenT = ev.t;
    if (ev.type === 'down') {
      // a pen-down while one is still tracked means the old pen's up/cancel was lost
      if (this.penId !== null) out.push({ kind: 'stroke-cancel', x: ev.x, y: ev.y });
      // a pen landing makes every current touch a palm: ignore them from now on
      else if (this.touchStrokeId !== null) out.push({ kind: 'stroke-cancel', x: ev.x, y: ev.y });
      for (const id of this.touches.keys()) this.ignored.add(id);
      this.touches.clear();
      this.touchStrokeId = null;
      this.g = null;
      this.penId = ev.id;
      out.push({ kind: 'stroke-start', x: ev.x, y: ev.y });
    } else if (ev.id === this.penId) {
      if (ev.type === 'move') out.push({ kind: 'stroke-move', x: ev.x, y: ev.y });
      else {
        out.push({ kind: ev.type === 'up' ? 'stroke-end' : 'stroke-cancel', x: ev.x, y: ev.y });
        this.penId = null;
      }
    }
    return out;
  }

  // ---- mouse ----
  _mouse(ev) {
    const out = [];
    if (ev.type === 'down') {
      if (this.penId !== null) return out;
      // a mouse-down while one is still tracked means the old up was lost: drop it, start fresh
      if (this.mouse) {
        if (this.mouse.mode === 'stroke') out.push({ kind: 'stroke-cancel', x: ev.x, y: ev.y });
        this.mouse = null;
      }
      const button = ev.button ?? 0;
      if (button === 1 || (button === 0 && this.spaceHeld)) {
        this.mouse = { id: ev.id, mode: 'pan', x: ev.x, y: ev.y };
      } else if (button === 0) {
        this.mouse = { id: ev.id, mode: 'stroke', x: ev.x, y: ev.y };
        out.push({ kind: 'stroke-start', x: ev.x, y: ev.y });
      }
      return out;
    }
    const m = this.mouse;
    if (!m || m.id !== ev.id) return out;
    if (ev.type === 'move') {
      if (m.mode === 'stroke') out.push({ kind: 'stroke-move', x: ev.x, y: ev.y });
      else out.push({ kind: 'pan', dx: ev.x - m.x, dy: ev.y - m.y });
      m.x = ev.x;
      m.y = ev.y;
    } else {
      if (m.mode === 'stroke') {
        out.push({ kind: ev.type === 'up' ? 'stroke-end' : 'stroke-cancel', x: ev.x, y: ev.y });
      }
      this.mouse = null;
    }
    return out;
  }

  // ---- touch ----
  _touch(ev) {
    const out = [];
    if (ev.type === 'down') {
      this.ignored.delete(ev.id); // an id seen before (lost up) starts over
      if (this.penId !== null || this.mouse) {
        this.ignored.add(ev.id);
        return out;
      }
      return this._touchDown(ev, out);
    }
    if (this.ignored.has(ev.id)) {
      if (ev.type !== 'move') this.ignored.delete(ev.id);
      return out;
    }
    const tc = this.touches.get(ev.id);
    if (!tc) return out;
    if (ev.type === 'move') return this._touchMove(ev, tc, out);
    return this._touchEnd(ev, out);
  }

  _touchDown(ev, out) {
    if (this.touches.has(ev.id)) { // stale entry: its up was lost
      this.touches.delete(ev.id);
      if (this.touchStrokeId === ev.id) {
        this.touchStrokeId = null;
        out.push({ kind: 'stroke-cancel', x: ev.x, y: ev.y });
      }
    }
    if (this.touches.size === 0) {
      this.g = {
        startT: ev.t, maxCount: 0, tapOk: true, anyUp: false,
        totalDx: 0, totalDy: 0, pinched: false,
        startDist: 0, lastCx: 0, lastCy: 0, beginPending: false,
      };
    }
    const g = this.g;
    if (g.anyUp || ev.t - g.startT > TAP_MS) g.tapOk = false;
    this.touches.set(ev.id, { x: ev.x, y: ev.y, sx: ev.x, sy: ev.y });
    g.maxCount = Math.max(g.maxCount, this.touches.size);

    if (this.touches.size === 1) {
      if (this.fingerDraw) {
        this.touchStrokeId = ev.id;
        out.push({ kind: 'stroke-start', x: ev.x, y: ev.y });
      }
    } else {
      if (this.touchStrokeId !== null) {
        out.push({ kind: 'stroke-cancel', x: ev.x, y: ev.y });
        this.touchStrokeId = null;
      }
      if (this.touches.size === 2) this._startPinch();
    }
    return out;
  }

  _pair() {
    const [a, b] = [...this.touches.values()];
    return { dist: Math.hypot(b.x - a.x, b.y - a.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
  }

  _startPinch() {
    const p = this._pair();
    const g = this.g;
    g.startDist = p.dist || 1;
    g.lastCx = p.cx;
    g.lastCy = p.cy;
    g.beginPending = true;
  }

  _touchMove(ev, tc, out) {
    const g = this.g;
    const prevX = tc.x;
    const prevY = tc.y;
    tc.x = ev.x;
    tc.y = ev.y;
    if (Math.hypot(ev.x - tc.sx, ev.y - tc.sy) > TAP_SLOP) g.tapOk = false;

    const n = this.touches.size;
    if (n === 1) {
      if (this.touchStrokeId === ev.id) {
        out.push({ kind: 'stroke-move', x: ev.x, y: ev.y });
      } else if (!this.fingerDraw) {
        const dx = ev.x - prevX;
        const dy = ev.y - prevY;
        g.totalDx += dx;
        g.totalDy += dy;
        out.push({ kind: 'pan', dx, dy });
      }
    } else if (n === 2) {
      const p = this._pair();
      const dx = p.cx - g.lastCx;
      const dy = p.cy - g.lastCy;
      g.lastCx = p.cx;
      g.lastCy = p.cy;
      g.totalDx += dx;
      g.totalDy += dy;
      g.pinched = true;
      const a = { kind: 'pinch', scale: p.dist / g.startDist, cx: p.cx, cy: p.cy, dx, dy };
      if (g.beginPending) {
        a.begin = true;
        g.beginPending = false;
      }
      out.push(a);
    }
    return out;
  }

  _touchEnd(ev, out) {
    const g = this.g;
    const tc = this.touches.get(ev.id);
    const wasCount = this.touches.size;
    this.touches.delete(ev.id);
    g.anyUp = true;

    if (this.touchStrokeId === ev.id) {
      this.touchStrokeId = null;
      out.push({ kind: ev.type === 'up' ? 'stroke-end' : 'stroke-cancel', x: ev.x, y: ev.y });
    }
    if (ev.type === 'cancel') g.tapOk = false;
    if (ev.t - g.startT > TAP_MS) g.tapOk = false;
    if (tc && wasCount === 2 && this.touches.size === 1) g.beginPending = false;
    // 3 -> 2 fingers: the pair is a different pair now, so start a new pinch baseline
    if (tc && wasCount === 3 && this.touches.size === 2) this._startPinch();

    if (this.touches.size === 0) {
      if (g.tapOk && (g.maxCount === 2 || g.maxCount === 3)) {
        if (g.totalDx || g.totalDy) out.push({ kind: 'pan', dx: -g.totalDx, dy: -g.totalDy });
        if (g.pinched) {
          out.push({ kind: 'pinch', scale: 1, cx: g.lastCx, cy: g.lastCy, dx: 0, dy: 0, reset: true });
        }
        // fingers right after the pen are palm, not an undo/redo tap
        if (ev.t - this.lastPenT >= TAP_MS) out.push({ kind: g.maxCount === 2 ? 'undo' : 'redo' });
      }
      this.g = null;
    }
    return out;
  }
}
