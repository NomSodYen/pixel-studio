// Tiny generated UI sounds (Web Audio, no files). The AudioContext is created lazily on the
// first user gesture because iOS refuses to start audio before one. Master gain 0.15, every
// sound shorter than 80 ms, and the menu "เสียง" switch (settings.sound) mutes them all.
export function createSound(settings) {
  let ctx = null;
  let master = null;
  let noise = null;
  const played = []; // names of sounds requested while enabled (used by tests)

  // Only the unlock handler (a real gesture) may create the context.
  function create() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.15;
      master.connect(ctx.destination);
    } catch { ctx = null; }
    return ctx;
  }

  const running = () => !!ctx && ctx.state === 'running';
  // 'interrupted' (iOS, after a call or app switch) is treated like 'suspended'.
  function unlock() {
    const c = create();
    if (c && c.state !== 'running') {
      try { Promise.resolve(c.resume()).catch(() => {}); } catch { /* ignore */ }
    }
    return c;
  }

  function env(g, t, dur, peak = 1) {
    g.gain.setValueAtTime(peak, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  }

  function osc(type, f0, f1, dur) {
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    env(g, t, dur);
    o.connect(g).connect(master);
    o.start(t);
    o.stop(t + dur + 0.005);
  }

  const SOUNDS = {
    tick: () => osc('square', 880, 880, 0.04), // tool change
    pop: () => osc('sine', 520, 320, 0.06), // undo / redo
    click: () => { // colour pick: filtered noise burst
      const t = ctx.currentTime;
      if (!noise) {
        noise = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.03), ctx.sampleRate);
        const d = noise.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      }
      const s = ctx.createBufferSource();
      s.buffer = noise;
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 1800;
      const g = ctx.createGain();
      env(g, t, 0.03, 0.8);
      s.connect(f).connect(g).connect(master);
      s.start(t);
    },
  };

  function play(name) {
    if (!settings.sound || !SOUNDS[name]) return;
    played.push(name);
    if (!running()) return; // not unlocked yet: stay silent rather than queue
    try { SOUNDS[name](); } catch { /* audio failure must never break drawing */ }
  }

  function attach() {
    // iPad: pointerdown is not a user activation for audio, click/touchend/keydown are. Keep trying
    // on every gesture until the context really is 'running' (cannot be verified headless).
    const EVENTS = ['pointerdown', 'click', 'touchend', 'keydown'];
    const handler = () => {
      unlock();
      if (running()) { for (const t of EVENTS) document.removeEventListener(t, handler, true); return; }
      if (ctx) ctx.onstatechange = () => { if (running()) for (const t of EVENTS) document.removeEventListener(t, handler, true); };
    };
    for (const t of EVENTS) document.addEventListener(t, handler, true);
    document.addEventListener('ps-action', (e) => {
      const a = e.detail;
      if (typeof a !== 'string') return;
      if (a.startsWith('tool:')) play('tick');
      else if (a === 'undo' || a === 'redo') play('pop');
      else if (a === 'color') play('click');
    });
  }

  return { play, unlock, attach, played };
}
