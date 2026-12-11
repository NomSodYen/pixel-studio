// View math. View = { zoom: int 1..64, panX, panY } where pan is the screen
// position (px) of canvas pixel (0,0). Pure functions, no DOM.

const MIN_ZOOM = 1;
const MAX_ZOOM = 64;

function clampZoom(z) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z)));
}

export function screenToPixel(view, sx, sy) {
  return [
    Math.floor((sx - view.panX) / view.zoom),
    Math.floor((sy - view.panY) / view.zoom),
  ];
}

// Change zoom keeping the canvas point under screen (cx, cy) fixed.
// Pan is rounded to whole screen pixels so the canvas stays crisp.
export function zoomAt(view, newZoom, cx, cy) {
  const zoom = clampZoom(newZoom);
  const k = zoom / view.zoom;
  return {
    zoom,
    panX: Math.round(cx - (cx - view.panX) * k),
    panY: Math.round(cy - (cy - view.panY) * k),
  };
}

// Largest integer zoom (>= 1) that fits the document in the area, centered.
export function fitView(docW, docH, areaW, areaH, margin = 24) {
  const fit = Math.floor(Math.min((areaW - 2 * margin) / docW, (areaH - 2 * margin) / docH));
  const zoom = clampZoom(fit);
  return {
    zoom,
    panX: Math.floor((areaW - docW * zoom) / 2),
    panY: Math.floor((areaH - docH * zoom) / 2),
  };
}
