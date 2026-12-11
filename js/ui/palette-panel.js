// Bottom bar: the paint pot (current colour + 5-step ramp), the game palette strip, "+" custom colour.
import { el } from './dom.js';
import { icon } from './icons.js';
import { TH } from './strings-th.js';
import { hexToColor, colorToHex, makeRamp } from '../core/palette.js';
import { unpack } from '../core/image.js';

const CUSTOM_KEY = 'ps.customColors';
const CUSTOM_MAX = 16;

export const css = (c) => {
  const [r, g, b, a] = unpack(c);
  return a === 255 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${(a / 255).toFixed(3)})`;
};

function loadCustom() {
  try {
    const arr = JSON.parse(localStorage.getItem(CUSTOM_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter((h) => /^#[0-9a-f]{6}$/i.test(h)).slice(-CUSTOM_MAX) : [];
  } catch { return []; }
}

export function mountPalette(root, api, gamePalette) {
  const { state } = api;
  let custom = loadCustom();
  let ramp = null; // current 5-step ramp; kept while a pick comes from inside it
  const same = (a, b) => (a >>> 0) === (b >>> 0);

  const swatch = el('div', { class: 'pot-swatch', 'aria-label': TH.palette.current, role: 'img' });
  const steps = el('div', { class: 'pot-ramp', role: 'group', 'aria-label': TH.palette.shade });
  const pot = el('div', { class: 'pot' }, swatch, steps);
  const strip = el('div', { class: 'strip', role: 'listbox', 'aria-label': TH.palette.label });
  const fileIn = el('input', { type: 'color', class: 'color-input', tabindex: '-1', 'aria-hidden': 'true' });
  const add = el('button', { class: 'plus', type: 'button', 'aria-label': TH.palette.add }, icon('plus'));
  root.append(pot, strip, add, fileIn);

  const swatchBtn = (hex) => {
    const c = hexToColor(hex);
    const b = el('button', { class: 'sw', type: 'button', 'data-hex': hex, 'aria-label': hex, role: 'option' }, el('i', { style: `background:${hex}` }));
    b._c = c;
    return b;
  };

  function renderStrip() {
    strip.replaceChildren();
    const groups = gamePalette.ramps && gamePalette.ramps.length ? gamePalette.ramps : [gamePalette.colors];
    for (const g of groups) strip.append(el('div', { class: 'grp' }, g.map(swatchBtn)));
    // skin tones come as their own ramps, after a small label
    const skin = gamePalette.skin || [];
    if (skin.length) {
      strip.append(el('span', { class: 'strip-label', role: 'separator', text: TH.palette.skin }));
      for (const g of skin) strip.append(el('div', { class: 'grp skin' }, g.map(swatchBtn)));
    }
    if (custom.length) strip.append(el('div', { class: 'grp mine', title: TH.palette.mine }, custom.map(swatchBtn)));
    markCurrent();
  }

  function markCurrent() {
    for (const b of strip.querySelectorAll('.sw')) {
      const on = same(b._c, state.color);
      b.classList.toggle('current', on);
      b.setAttribute('aria-selected', String(on));
    }
  }

  function renderRamp(animate) {
    steps.replaceChildren();
    ramp.forEach((c, i) => {
      const b = el('button', { class: 'step', type: 'button', 'data-i': i, 'aria-label': `${TH.palette.shade} ${i + 1}` },
        el('i', { style: `background:${css(c)};height:${22 + i * 8}px` }));
      if (animate) {
        b.classList.add('stack');
        b.style.animationDelay = `${i * 20}ms`;
      }
      b._c = c;
      steps.append(b);
    });
    markRamp();
  }
  function markRamp() {
    for (const b of steps.children) b.classList.toggle('current', same(b._c, state.color));
  }

  function sync() {
    swatch.style.background = css(state.color);
    swatch.classList.toggle('clear', ((state.color >>> 24) & 255) === 0);
    if (ramp && ramp.some((c) => same(c, state.color))) {
      markRamp();
    } else {
      ramp = makeRamp(state.color);
      renderRamp(true);
    }
    markCurrent();
  }

  strip.addEventListener('click', (e) => {
    const b = e.target.closest('.sw');
    if (b) api.setColor(b._c);
  });
  steps.addEventListener('click', (e) => {
    const b = e.target.closest('.step');
    if (b) api.setColor(b._c);
  });
  // Mouse wheel scrolls the strip sideways (touch/pen use native scrolling).
  strip.addEventListener('wheel', (e) => {
    if (e.deltaX) return;
    strip.scrollLeft += e.deltaY;
    e.preventDefault();
  }, { passive: false });

  add.addEventListener('click', () => { fileIn.value = colorToHex(state.color).slice(0, 7); fileIn.click(); });
  fileIn.addEventListener('change', () => {
    const hex = fileIn.value.toLowerCase();
    custom = custom.filter((h) => h !== hex);
    custom.push(hex);
    custom = custom.slice(-CUSTOM_MAX);
    try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(custom)); } catch { /* storage full or blocked */ }
    renderStrip();
    api.setColor(hexToColor(hex));
    const mine = strip.querySelector('.mine');
    if (mine) strip.scrollLeft = strip.scrollWidth;
  });

  document.addEventListener('ps-action', (e) => { if (e.detail === 'color') sync(); });
  renderStrip();
  sync();
  return { sync };
}
