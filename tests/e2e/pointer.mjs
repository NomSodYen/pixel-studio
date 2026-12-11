// Synthetic pointer input for the e2e suite. Events are dispatched on #workspace with the given
// pointerType, exactly like a pen / finger would produce them (the app listens for PointerEvents).

// One pointer event. `at` is either {px,py} (canvas pixel centre) or {cx,cy} (offset in CSS px from
// the workspace centre). type: pointerdown | pointermove | pointerup | pointercancel.
export function fire(page, { type, pointerType, id, px, py, cx = 0, cy = 0 }) {
  return page.evaluate(([type, pointerType, id, px, py, cx, cy]) => {
    const ws = document.getElementById('workspace');
    const r = ws.getBoundingClientRect();
    const v = window.__ps.view.view;
    const clientX = px === undefined ? r.left + r.width / 2 + cx : r.left + v.panX + (px + 0.5) * v.zoom;
    const clientY = py === undefined ? r.top + r.height / 2 + cy : r.top + v.panY + (py + 0.5) * v.zoom;
    const up = type === 'pointerup' || type === 'pointercancel';
    ws.dispatchEvent(new PointerEvent(type, {
      pointerId: id, pointerType, isPrimary: true, bubbles: true, cancelable: true,
      buttons: up ? 0 : 1, button: type === 'pointermove' ? -1 : 0, pressure: pointerType === 'pen' ? 0.5 : 0, clientX, clientY,
    }));
  }, [type, pointerType, id, px, py, cx, cy]);
}

// A whole pen stroke through canvas pixel coordinates [[x,y],...].
export async function pen(page, points, id = 7) {
  await fire(page, { type: 'pointerdown', pointerType: 'pen', id, px: points[0][0], py: points[0][1] });
  for (const [x, y] of points.slice(1)) await fire(page, { type: 'pointermove', pointerType: 'pen', id, px: x, py: y });
  const [lx, ly] = points[points.length - 1];
  await fire(page, { type: 'pointerup', pointerType: 'pen', id, px: lx, py: ly });
}

// Touch fingers: [{id, path:[[cx,cy],...]}] (offsets from the workspace centre). All fingers go down
// together, move step by step in lockstep, then lift together. A one-point path is a tap.
export async function touch(page, fingers) {
  for (const f of fingers) await fire(page, { type: 'pointerdown', pointerType: 'touch', id: f.id, cx: f.path[0][0], cy: f.path[0][1] });
  const steps = Math.max(...fingers.map((f) => f.path.length));
  for (let i = 1; i < steps; i++) {
    for (const f of fingers) {
      const p = f.path[Math.min(i, f.path.length - 1)];
      await fire(page, { type: 'pointermove', pointerType: 'touch', id: f.id, cx: p[0], cy: p[1] });
    }
  }
  for (const f of fingers) {
    const p = f.path[f.path.length - 1];
    await fire(page, { type: 'pointerup', pointerType: 'touch', id: f.id, cx: p[0], cy: p[1] });
  }
}
