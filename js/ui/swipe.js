// A short, mostly vertical swipe on an element (finger, pen or mouse): at least MIN_DIST px in the given
// direction, at most MAX_MS ms, and clearly more vertical than sideways. Calls fn() on release.
// The click that follows a swipe is swallowed once, so a swipe that starts on a button never also taps it.
// The element must let the browser keep sideways panning only (CSS touch-action), or the browser would claim
// the vertical gesture and send pointercancel.
const MIN_DIST = 40;
const MAX_MS = 500;

export function onSwipe(node, dir, fn) {
  const sign = dir === 'up' ? -1 : 1;
  let t = null; // { id, x, y, at }
  const end = (e) => {
    if (!t || e.pointerId !== t.id) return;
    const d = t;
    t = null;
    window.removeEventListener('pointerup', end, true);
    window.removeEventListener('pointercancel', cancel, true);
    if (e.type !== 'pointerup') return;
    const dy = (e.clientY - d.y) * sign;
    const dx = e.clientX - d.x;
    if (dy < MIN_DIST || Math.abs(dx) > dy / 2 || e.timeStamp - d.at > MAX_MS) return;
    // the click that ends this gesture is swallowed; a new press (or 350 ms) ends the swallowing
    const swallow = (c) => { c.stopPropagation(); c.preventDefault(); };
    const stop = () => { window.removeEventListener('click', swallow, true); window.removeEventListener('pointerdown', stop, true); };
    window.addEventListener('click', swallow, true);
    window.addEventListener('pointerdown', stop, true);
    setTimeout(stop, 350);
    fn();
  };
  const drop = () => { t = null; window.removeEventListener('pointerup', end, true); window.removeEventListener('pointercancel', cancel, true); };
  const cancel = (e) => { if (t && e.pointerId === t.id) drop(); };
  node.addEventListener('pointerdown', (e) => {
    if (t && e.timeStamp - t.at > MAX_MS) drop(); // a release that never arrived must not disable swipes for good
    if (t || (e.pointerType === 'mouse' && e.button !== 0)) return;
    t = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp };
    window.addEventListener('pointerup', end, true);
    window.addEventListener('pointercancel', cancel, true);
  });
}
