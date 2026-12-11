// Feedback: toasts (2.4 s), the persistent storage banner, in-app modals (never window.confirm),
// the project-open pixel dissolve and the button press feedback.
import { el } from './dom.js';

const reducedMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- toasts ----------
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
  const node = document.createElement('div');
  node.className = `toast ${kind === 'warn' ? 'warn' : 'info'}`;
  node.textContent = text;
  host.appendChild(node);
  current = node;
  timer = setTimeout(() => {
    node.remove();
    if (current === node) current = null;
  }, 2400);
  return node;
}

// ---------- banner (stays until the cause is gone) ----------
let bannerEl = null;

// action: optional { label, onClick } shown as a button at the right of the banner.
export function showBanner(text, action) {
  if (!bannerEl) {
    bannerEl = el('div', { id: 'banner', role: 'alert' });
    document.body.appendChild(bannerEl);
  }
  bannerEl.replaceChildren(el('span', { class: 'banner-text', text }));
  if (action) {
    const b = el('button', { class: 'banner-btn', type: 'button', text: action.label });
    b.addEventListener('click', action.onClick);
    bannerEl.append(b);
  }
  bannerEl.hidden = false;
  document.dispatchEvent(new CustomEvent('ps-action', { detail: 'banner' }));
}
export function hideBanner() {
  if (!bannerEl || bannerEl.hidden) return;
  bannerEl.hidden = true;
  document.dispatchEvent(new CustomEvent('ps-action', { detail: 'banner' }));
}
export const bannerVisible = () => !!bannerEl && !bannerEl.hidden;

// ---------- calm "new version" row (tap to reload) ----------
export function showUpdateRow(text, onClick) {
  let b = document.getElementById('update-row');
  if (!b) {
    b = el('button', { id: 'update-row', class: 'update-row', type: 'button' });
    document.body.appendChild(b);
  }
  b.textContent = text;
  b.onclick = onClick;
  return b;
}

// ---------- modal ----------
let modal = null;

// actions: [{ label, kind: 'primary'|'danger'|'plain', onClick() }] - onClick returning false keeps it open.
export function openModal({ title, body, actions, onClose, focus }) {
  closeModal();
  const overlay = document.getElementById('overlay');
  const titleEl = el('h2', { class: 'modal-title', id: 'modal-title', text: title });
  const bodyEl = el('div', { class: 'modal-body' }, typeof body === 'string' ? el('p', { text: body }) : body);
  const bar = el('div', { class: 'modal-actions' });
  const box = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' }, titleEl, bodyEl, bar);
  const handle = { close: () => closeModal(), box };
  for (const a of actions) {
    const b = el('button', { class: `mbtn ${a.kind || 'plain'}`, type: 'button', text: a.label });
    b.addEventListener('click', () => { if (a.onClick && a.onClick() === false) return; closeModal(); });
    bar.append(b);
  }
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeModal(); }
    else if (e.key === 'Tab') {
      const f = [...box.querySelectorAll('button:not(:disabled), input')];
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      const n = e.shiftKey ? (i <= 0 ? f.length - 1 : i - 1) : (i === f.length - 1 ? 0 : i + 1);
      f[n].focus();
      e.preventDefault();
    }
  };
  document.addEventListener('keydown', onKey, true);
  const opener = document.activeElement;
  overlay.replaceChildren(box);
  overlay.hidden = false;
  modal = { overlay, onKey, onClose, opener };
  const target = (focus && box.querySelector(focus)) || bar.lastElementChild;
  if (target) target.focus();
  return handle;
}

export function closeModal() {
  if (!modal) return;
  const m = modal;
  modal = null;
  document.removeEventListener('keydown', m.onKey, true);
  m.overlay.hidden = true;
  m.overlay.replaceChildren();
  if (m.opener && m.opener.isConnected && m.opener.focus) m.opener.focus();
  if (m.onClose) m.onClose();
}
export const modalOpen = () => !!modal;

// ---------- project-open dissolve: random 8x8 blocks of the workspace colour reveal the canvas (240 ms) ----------
export function pixelDissolve(workspace, ms = 240) {
  if (reducedMotion()) return Promise.resolve();
  const w = workspace.clientWidth, h = workspace.clientHeight;
  if (!w || !h) return Promise.resolve();
  const c = document.createElement('canvas');
  c.className = 'dissolve';
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = '#5a5a5a';
  g.fillRect(0, 0, w, h);
  workspace.appendChild(c);
  const cols = Math.ceil(w / 8), rows = Math.ceil(h / 8);
  const order = Array.from({ length: cols * rows }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) { // Fisher-Yates
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return new Promise((resolve) => {
    let done = 0;
    const t0 = performance.now();
    const step = (now) => {
      const upto = Math.min(order.length, Math.ceil(((now - t0) / ms) * order.length));
      for (; done < upto; done++) {
        const k = order[done];
        g.clearRect((k % cols) * 8, Math.floor(k / cols) * 8, 8, 8);
      }
      if (done >= order.length) { c.remove(); resolve(); } else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

// ---------- press feedback: .pressed for >= 90 ms on pointer devices (iPad has no reliable :active) ----------
export function installPressFeedback() {
  const held = new Map(); // button -> time pressed
  document.addEventListener('pointerdown', (e) => {
    const b = e.target.closest && e.target.closest('button');
    if (!b || b.disabled) return;
    b.classList.add('pressed');
    held.set(b, performance.now());
  }, true);
  const release = () => {
    for (const [b, t0] of held) {
      held.delete(b);
      setTimeout(() => b.classList.remove('pressed'), Math.max(0, 90 - (performance.now() - t0)));
    }
  };
  document.addEventListener('pointerup', release, true);
  document.addEventListener('pointercancel', release, true);
}
