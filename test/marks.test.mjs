import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import {
  GS_LEVEL,
  KEY_DOWNARROW,
  KEY_ENTER,
  KEY_ESCAPE,
  KEY_FIRE,
  KEY_UPARROW,
  STATUS,
  launchEngine,
  newModule,
  patchE1M1,
} from './helpers.mjs';

const ARGS = ['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3'];
const WIDTH = 320;
const VIEW_BOTTOM = 168; // the status bar starts here at the default view size
const KEY_F5 = 0xbf; // toggles low detail
const KEY_MINUS = 0x2d; // shrinks the view
const KEY_TAB = 9;
const KEY_PAUSE = 0xff;

const ENEMY = 1;
const ITEM = 2;
const RED_KEY = 3;
const BLUE_KEY = 4;
const YELLOW_KEY = 5;
const RED_DOOR = 6;
const BLUE_DOOR = 7;
const YELLOW_DOOR = 8;
const FLAT = 1;
const RISING = 2;
const FALLING = 3;
const VERTICAL = 4;
const BOTTOM = 5;

// THING 0 is the player start (1056,-3616, facing north). 114 and 115 are
// repurposed; HIDDEN is an alcove behind the player that no scene looks into.
const HIDDEN = { x: 1056, y: -3660 };

const kind = (mark) => mark & 15;
const edge = (mark) => mark >> 4;

async function play(edit = () => {}, setup = () => {}) {
  const eng = await launchEngine(ARGS, { wad: patchE1M1(edit) });
  eng.tickUntilNoWipe();
  setup(eng);
  eng.tickExpectOk(30);
  return eng;
}

const snapshot = (eng) => ({
  frame: Uint8Array.from(eng.framebuffer()),
  marks: Uint8Array.from(eng.marks()),
});

function region(marks, wanted) {
  const found = { count: 0, left: WIDTH, right: -1, top: 200, bottom: -1 };
  marks.forEach((mark, i) => {
    if (!wanted(mark)) return;
    const x = i % WIDTH;
    const y = (i - x) / WIDTH;
    found.count++;
    found.left = Math.min(found.left, x);
    found.right = Math.max(found.right, x);
    found.top = Math.min(found.top, y);
    found.bottom = Math.max(found.bottom, y);
  });
  return found;
}

function assertInside(found, left, right, top, bottom, label) {
  assert.ok(found.count > 0, `${label}: nothing marked`);
  assert.ok(
    found.left >= left && found.right <= right && found.top >= top && found.bottom <= bottom,
    `${label}: ${JSON.stringify(found)} is outside x ${left}-${right}, y ${top}-${bottom}`,
  );
}

// Oracle for occlusion: the same scene is run with the thing in view and with
// it hidden. Exactly the pixels it changed are the ones where it is visible.
async function visiblePixels({ thing, occluder, player = {}, setup }) {
  const scene = (place) => play((e1m1) => {
    e1m1.thing(0, player);
    e1m1.thing(114, { ...thing, ...place });
    if (occluder) e1m1.thing(115, occluder);
  }, setup);
  const shown = snapshot(await scene({}));
  const without = snapshot(await scene(HIDDEN));
  const pixels = [];
  shown.frame.forEach((value, i) => {
    if (value !== without.frame[i]) pixels.push(i);
  });
  return { shown, without, pixels };
}

function assertExact({ shown, without, pixels }, wanted, label) {
  const missing = pixels.filter((i) => kind(shown.marks[i]) !== wanted);
  assert.equal(missing.length, 0, `${label}: ${missing.length} of ${pixels.length} visible pixels unmarked`);
  // A sprite pixel may happen to equal the colour behind it, so a few marked
  // pixels do not differ. Those can only lie within the visible outline.
  const box = region([], () => false);
  for (const i of pixels) {
    const x = i % WIDTH;
    const y = (i - x) / WIDTH;
    box.left = Math.min(box.left, x);
    box.right = Math.max(box.right, x);
    box.top = Math.min(box.top, y);
    box.bottom = Math.max(box.bottom, y);
  }
  const stray = [];
  let hiddenButMarked = 0;
  shown.marks.forEach((mark, i) => {
    if (kind(mark) !== wanted || kind(without.marks[i]) === wanted) return;
    if (shown.frame[i] !== without.frame[i]) return;
    hiddenButMarked++;
    const x = i % WIDTH;
    const y = (i - x) / WIDTH;
    if (x < box.left - 1 || x > box.right + 1 || y < box.top - 1 || y > box.bottom + 1) stray.push([x, y]);
  });
  assert.deepEqual(stray, [], `${label}: marks outside the visible part`);
  assert.ok(hiddenButMarked <= 20 + pixels.length * 0.1,
    `${label}: ${hiddenButMarked} marked pixels look like the thing is absent`);
}

const NEAR = { player: { y: -3560 }, thing: { x: 1010, y: -3450, angle: 270 } };
const nearThing = (type) => visiblePixels({ ...NEAR, thing: { ...NEAR.thing, type } });

test('ad_marks is NULL before the engine starts', async () => {
  assert.equal((await newModule())._ad_marks(), 0);
});

for (const [name, type, wanted] of [
  ['zombie', 3004, ENEMY],
  ['imp', 3001, ENEMY],
  ['barrel', 2035, ENEMY],
  ['armor', 2018, ITEM],
  ['red key card', 13, RED_KEY],
  ['blue key card', 5, BLUE_KEY],
  ['yellow key card', 6, YELLOW_KEY],
]) {
  // The shareware WAD has no skull key sprites, so only cards can be run.
  test(`${name} is marked exactly where it is drawn`, async () => {
    const result = await nearThing(type);
    assert.ok(result.pixels.length > 300, `only ${result.pixels.length} pixels drawn`);
    assertExact(result, wanted, name);
  });
}

for (const [name, type] of [
  ['spectre', 58],
  ['tech column', 48],
  ['lamp', 2028],
  ['corpse', 15],
  ['candelabra', 35],
]) {
  test(`${name} is not highlighted`, async () => {
    const { shown, pixels } = await nearThing(type);
    assert.ok(pixels.length > 100, `only ${pixels.length} pixels drawn`);
    assert.equal(pixels.filter((i) => kind(shown.marks[i])).length, 0);
  });
}

test('an enemy projectile is highlighted', async () => {
  const eng = await play((e1m1) => e1m1.thing(114, { x: 1056, y: -3300, angle: 270, type: 3001 }));
  // The fireball fills much of the view just before it hits and bursts, no
  // longer a missile, when it does. The imp itself cannot shrink that fast.
  const area = () => region(eng.marks(), (m) => kind(m) === ENEMY).count;
  const health = eng.state().health;
  let before = 0;
  for (let i = 0; i < 200 && eng.state().health === health; i++) {
    before = area();
    eng.tickExpectOk();
  }
  assert.ok(eng.state().health < health, 'nothing was fired at the player');
  eng.tickExpectOk(2);
  assert.ok(before > 2 * area(), `enemy area ${before} before the hit, ${area()} after`);
});

test('occlusion: a thing behind a wall yields no mark', async () => {
  const { shown, without, pixels } = await visiblePixels({ thing: { x: 869, y: -3304, type: 2035 } });
  assert.equal(pixels.length, 0, 'the pillar should hide the barrel');
  assert.equal(
    region(shown.marks, (m) => kind(m) === ENEMY).count,
    region(without.marks, (m) => kind(m) === ENEMY).count,
  );
});

test('occlusion: a thing half behind a pillar is marked only where visible', async () => {
  const result = await visiblePixels({ thing: { x: 905, y: -3304, type: 2035 } });
  assert.ok(result.pixels.length > 50 && result.pixels.length < 160, `${result.pixels.length} pixels visible`);
  assertExact(result, ENEMY, 'half hidden barrel');
});

const UNDER_WEAPON = { x: 1056, y: -3546, type: 2035 };

test('occlusion: the weapon clears the marks it covers', async () => {
  const result = await visiblePixels({ thing: UNDER_WEAPON });
  assertExact(result, ENEMY, 'barrel under the weapon');
  const { marks, frame } = result.shown;
  // The pistol occupies the bottom centre of the view.
  const covered = [];
  for (let y = 150; y < VIEW_BOTTOM; y++) {
    const i = y * WIDTH + 160;
    if (frame[i] === result.without.frame[i]) covered.push(marks[i]);
  }
  assert.ok(covered.length > 5, 'the weapon should cover the lower centre');
  assert.ok(covered.every((mark) => kind(mark) === 0), 'the weapon is marked');
});

test('occlusion: an unmarked sprite in front clears the marks it covers', async () => {
  const result = await visiblePixels({
    thing: { x: 1056, y: -3510, type: 2035 },
    occluder: { x: 1056, y: -3535, type: 15 },
  });
  assertExact(result, ENEMY, 'barrel behind a corpse');
});

for (const [name, keys] of [
  ['reduced view', [KEY_MINUS, KEY_MINUS, KEY_MINUS]],
  ['low detail', [KEY_F5]],
  ['reduced view in low detail', [KEY_MINUS, KEY_MINUS, KEY_MINUS, KEY_F5]],
]) {
  test(`${name}: marks stay aligned with the picture`, async () => {
    const result = await visiblePixels({
      thing: UNDER_WEAPON,
      setup: (eng) => keys.forEach((key) => eng.tap(key)),
    });
    assertExact(result, ENEMY, name);
    if (keys.includes(KEY_MINUS)) {
      const all = region(result.shown.marks, Boolean);
      assert.ok(all.left >= 48 && all.right < 272 && all.top > 0 && all.bottom < VIEW_BOTTOM - 1,
        `border is marked: ${JSON.stringify(all)}`);
    }
    if (keys.includes(KEY_F5)) {
      const { marks } = result.shown;
      for (let i = 0; i < marks.length; i += 2) {
        assert.equal(kind(marks[i]), kind(marks[i + 1]), 'low detail draws pixel pairs');
      }
    }
  });
}

const doorScene = (special, texture = 'BIGDOOR2') => play((e1m1) => {
  e1m1.thing(0, { y: -3400, angle: 270 });
  e1m1.closeDoor(49, texture);
  e1m1.special(49, special);
});

test('every locked line special marks the door face in its colour', async () => {
  for (const [wanted, specials] of [
    [BLUE_DOOR, [26, 32, 99, 133]],
    [YELLOW_DOOR, [27, 34, 136, 137]],
    [RED_DOOR, [28, 33, 134, 135]],
  ]) {
    for (const special of specials) {
      const marks = (await doorScene(special)).marks();
      const door = region(marks, (m) => kind(m) === wanted);
      assertInside(door, 130, 190, 58, 120, `special ${special}`);
      assert.ok(door.count > 1000, `special ${special}: only ${door.count} pixels`);
      assert.equal(region(marks, (m) => kind(m) >= RED_KEY && kind(m) !== wanted).count, 0);
    }
  }
  const plain = (await doorScene(1)).marks();
  assert.equal(region(plain, (m) => kind(m) >= RED_KEY).count, 0, 'an ordinary door has no letter');
});

test('coloured trim textures are marked, and unknown textures are harmless', async () => {
  for (const [texture, wanted] of [
    ['DOORBLU', BLUE_DOOR],
    ['DOORRED', RED_DOOR],
    ['DOORYEL', YELLOW_DOOR],
  ]) {
    const marks = (await doorScene(0, texture)).marks();
    assertInside(region(marks, (m) => kind(m) === wanted), 130, 190, 58, 120, texture);
  }
});

const outlines = async (x, y, angle) =>
  Uint8Array.from((await play((e1m1) => e1m1.thing(0, { x, y, angle }))).marks());
const columnsOf = (marks, wanted) => {
  const columns = new Set();
  marks.forEach((mark, i) => {
    if (edge(mark) === wanted) columns.add(i % WIDTH);
  });
  return [...columns].sort((a, b) => a - b);
};

test('outlines: tops and bottoms run flat, corners upright, side walls slope', async () => {
  const front = await outlines(1056, -3616, 90);
  for (const direction of [FLAT, VERTICAL, BOTTOM]) {
    assert.ok(region(front, (m) => edge(m) === direction).count > 100, `edge ${direction}`);
  }
  const slopes = await outlines(200, -3430, 0);
  // The floor line of the left wall climbs towards the centre, the right one falls away from it.
  assertInside(region(slopes, (m) => edge(m) === RISING), 0, 159, 100, VIEW_BOTTOM - 1, 'left floor line');
  assertInside(region(slopes, (m) => edge(m) === FALLING), 160, 319, 100, VIEW_BOTTOM - 1, 'right floor line');
});

test('outlines: no upright line where the BSP splits one linedef', async () => {
  // Line 69 is split at x=160 and x=256, near columns 221 and 99 from here.
  // Real corners: the room's end at x=128 (261) and a pillar (36).
  assert.deepEqual(columnsOf(await outlines(208, -3330, 270), VERTICAL), [36, 261]);
});

test('outlines: no upright line between collinear walls of equal height', async () => {
  // Lines 133 and 134 meet at (-88,-3136) in one straight wall.
  const columns = columnsOf(await outlines(-88, -3230, 90), VERTICAL);
  assert.ok(!columns.some((x) => x > 150 && x < 170), `upright at ${columns}`);
});

test('marks are zero on the title screen and during a wipe', async () => {
  const eng = await launchEngine(['-iwad', '/doom1.wad']);
  for (let i = 0; i < 5; i++) {
    eng.tickExpectOk();
    assert.ok(!eng.marks().some(Boolean), 'title');
  }
  eng.tap(KEY_ESCAPE);
  for (let i = 0; i < 4 && eng.state().gamestate !== GS_LEVEL; i++) eng.tap(KEY_ENTER);
  assert.equal(eng.state().gamestate, GS_LEVEL);
  let wiped = 0;
  while (eng.state().wipe) {
    assert.ok(!eng.marks().some(Boolean), `wipe tic ${wiped}`);
    eng.tickExpectOk();
    wiped++;
  }
  assert.ok(wiped > 5);
  eng.tickExpectOk();
  assert.ok(eng.marks().some(Boolean), 'the level view should be marked again');
});

test('marks are zero under the menu and the pause patch', async () => {
  for (const key of [KEY_ESCAPE, KEY_PAUSE]) {
    const eng = await play();
    const before = snapshot(eng);
    eng.keyOk(true, key);
    eng.tickExpectOk();
    eng.keyOk(false, key);
    eng.tickExpectOk();
    const { frame, marks } = snapshot(eng);
    const drawn = [];
    frame.forEach((value, i) => {
      if (value !== before.frame[i] && i < VIEW_BOTTOM * WIDTH) drawn.push(i);
    });
    assert.ok(drawn.length > 500, `key ${key}: patch not drawn`);
    assert.equal(drawn.filter((i) => marks[i]).length, 0, `key ${key}`);
    assert.ok(marks.some(Boolean), 'the view around the patch keeps its marks');
  }
});

test('marks are zero under a HUD message and the status bar', async () => {
  const eng = await play((e1m1) => e1m1.thing(114, { x: 1056, y: -3570, type: 2018 }), (e) => {
    e.keyOk(true, KEY_UPARROW); // walk over the armor
    e.tickExpectOk(10);
    e.keyOk(false, KEY_UPARROW);
  });
  const { frame, marks } = snapshot(eng);
  // Message glyphs are drawn in the red range 176-191 at the top left.
  const text = [];
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 160; x++) {
      const i = y * WIDTH + x;
      if (frame[i] >= 176 && frame[i] <= 191) text.push(i);
    }
  }
  assert.ok(text.length > 100, 'the pickup message is not on screen');
  assert.equal(text.filter((i) => marks[i]).length, 0);
  assert.ok(!marks.subarray(VIEW_BOTTOM * WIDTH).some(Boolean), 'status bar');
});

test('marks are zero in the automap and come back with the view', async () => {
  const eng = await play();
  assert.ok(eng.marks().some(Boolean));
  eng.tap(KEY_TAB);
  assert.ok(!eng.marks().some(Boolean));
  eng.tap(KEY_TAB);
  assert.ok(eng.marks().some(Boolean));
});

test('marks are zero in the intermission', async () => {
  const eng = await launchEngine(ARGS, {
    wad: patchE1M1((e1m1) => {
      e1m1.thing(0, { angle: 270 });
      e1m1.special(49, 52); // walk-over exit just behind the start
    }),
  });
  eng.tickUntilNoWipe();
  eng.keyOk(true, KEY_UPARROW);
  for (let i = 0; i < 100 && eng.state().gamestate === GS_LEVEL; i++) eng.tickExpectOk();
  assert.equal(eng.state().gamestate, 1, 'the exit was not reached');
  assert.ok(!eng.marks().some(Boolean), 'wipe into the intermission');
  eng.tickUntilNoWipe();
  eng.tickExpectOk(5);
  assert.ok(!eng.marks().some(Boolean));
});

test('no mark is left behind when a thing leaves the view', async () => {
  const eng = await play((e1m1) => {
    e1m1.thing(0, { y: -3560 });
    e1m1.thing(114, { ...NEAR.thing, type: 13 });
  });
  const isKey = (mark) => kind(mark) === RED_KEY;
  assert.ok(region(eng.marks(), isKey).count > 300);
  for (let i = 0; i < 60; i++) {
    eng.mouse(0, 40, 0);
    eng.tickExpectOk();
    if (region(eng.marks(), isKey).count === 0) return;
  }
  assert.fail('the key never left the view');
});

test('marking changes neither game state nor picture', async () => {
  // Captured by running this very script on the engine built from b8f4fa9, the
  // commit before marks existed. Wipe frames are left out of the picture hash:
  // there that engine shows a few uninitialised heap bytes, which depend on
  // memory layout and so change with any added buffer. State is always hashed.
  const expected = [
    '70f00ee161c7c4e4', 'f3b6525a7e65369c', '1e59beadfb43c9c9', 'fc3cb20898233c07',
    '7e1ab9f3b4e9b1d5', 'af6d4069210a2b23', 'bcbdb2960117db92',
  ];
  const inputs = {
    40: [true, KEY_UPARROW], 75: [false, KEY_UPARROW],
    90: [true, KEY_FIRE], 105: [false, KEY_FIRE],
    200: [true, KEY_DOWNARROW], 230: [false, KEY_DOWNARROW],
    300: [true, KEY_UPARROW], 500: [false, KEY_UPARROW],
    600: [true, KEY_ESCAPE], 601: [false, KEY_ESCAPE],
  };
  const eng = await launchEngine(ARGS);
  const hash = createHash('sha256');
  const actual = [];
  for (let t = 0; t < 700; t++) {
    if (inputs[t]) eng.keyOk(...inputs[t]);
    if (t > 60 && t % 10 === 0) eng.mouse(0, 7, 0);
    assert.equal(eng.tick(), STATUS.RUNNING);
    if (!eng.state().wipe) hash.update(eng.framebuffer());
    const at = eng.M._ad_state();
    hash.update(eng.M.HEAPU8.subarray(at, at + 88));
    if (t % 100 === 99) actual.push(hash.copy().digest('hex').slice(0, 16));
  }
  assert.deepEqual(actual, expected);
});
