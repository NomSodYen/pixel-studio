// Tiny DOM helpers shared by the chrome modules.
export function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null) node.append(kid);
  return node;
}

// Close `pop` when the user presses outside it (or Escape). Returns a remover.
// The press that closes it is consumed: it must not also start a stroke on the canvas underneath.
export function dismissOnOutside(pop, close, ignore = []) {
  const down = (e) => {
    if (pop.contains(e.target) || ignore.some((n) => n && n.contains(e.target))) return;
    e.stopPropagation(); // capture phase on document: the workspace never sees this pointerdown
    close();
  };
  const key = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('pointerdown', down, true);
  document.addEventListener('keydown', key);
  return () => {
    document.removeEventListener('pointerdown', down, true);
    document.removeEventListener('keydown', key);
  };
}
