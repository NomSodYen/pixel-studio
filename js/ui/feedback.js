// Toasts (sounds arrive in 7c). Slides up above the bottom bar, leaves after 2.4 s.
let host = null;
let current = null;
let timer = 0;

export function toast(text, kind = 'info') {
  if (!host) {
    host = document.createElement('div');
    host.id = 'toasts';
    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');
    document.body.appendChild(host);
  }
  if (current) current.remove();
  clearTimeout(timer);
  const el = document.createElement('div');
  el.className = `toast ${kind === 'warn' ? 'warn' : 'info'}`;
  el.textContent = text;
  host.appendChild(el);
  current = el;
  timer = setTimeout(() => {
    el.remove();
    if (current === el) current = null;
  }, 2400);
  return el;
}
