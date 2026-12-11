// Sprite-sheet spec for character docs. Numbers only, no art.
// Copied from 06_Games/zombie-survival/zombies/zombies.json on 2026-12-11.

function deepFreeze(o) {
  for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v);
  return Object.freeze(o);
}

const human = {
  idle: { frames: 4, fps: 5, loop: true },
  walk: { frames: 4, fps: 8, loop: true },
  attack: { frames: 6, fps: 12, loop: false, hit: 3 },
  hurt: { frames: 3, fps: 12, loop: false },
  death: { frames: 6, fps: 9, loop: false },
};
// zombies.json frames_animals: today only walk differs.
const animal = { ...human, walk: { frames: 6, fps: 8, loop: true } };

export const SHEET = deepFreeze({
  frame: 32,
  cols: 6,
  origin: [16, 29],
  dirs: ['down', 'down_right', 'right', 'up_right', 'up', 'up_left', 'left', 'down_left'],
  anims: ['idle', 'walk', 'attack', 'hurt', 'death'],
  templates: { human, animal },
  mirror: { left: 'right', up_left: 'up_right', down_left: 'down_right' },
});
