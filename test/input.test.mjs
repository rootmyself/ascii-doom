import assert from 'node:assert/strict';
import test from 'node:test';

import {
  GS_DEMOSCREEN,
  KEY_ENTER,
  KEY_ESCAPE,
  KEY_FIRE,
  KEY_LEFTARROW,
  KEY_UPARROW,
  STATUS,
  launchEngine,
} from './helpers.mjs';

const E1M1_ARGS = ['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3'];

// High Doom key codes that are unbound in the default controls (no F-keys,
// arrows, menu/cheat keys). Safe for synthetic backlog tests.
const SAFE_KEYS = [
  ...Array.from({ length: 16 }, (_, i) => 0x90 + i),
  ...Array.from({ length: 11 }, (_, i) => 0xb0 + i),
  ...Array.from({ length: 18 }, (_, i) => 0xc5 + i),
  ...Array.from({ length: 34 }, (_, i) => 0xd9 + i),
];

async function enterEndGameWipe(eng) {
  // In a level: Esc -> Options ('o') -> Enter -> End Game ('e') -> Enter ->
  // confirm ('y'). End Game returns to the title screen via D_StartTitle(),
  // which starts a wipe without loading a level or clearing gamekeydown.
  eng.tap(KEY_ESCAPE);
  eng.tap(0x6f); // 'o'
  eng.tap(KEY_ENTER);
  eng.tap(0x65); // 'e'
  eng.tap(KEY_ENTER);
  eng.tap(0x79); // 'y'
  const s = eng.state();
  assert.equal(s.gamestate, GS_DEMOSCREEN, 'End Game should return to the title screen');
  assert.equal(s.wipe, 1, 'End Game should start a wipe');
  return s;
}

test('same-gap fire tap uses ammo', async () => {
  const eng = await launchEngine(E1M1_ARGS);
  eng.tickUntilNoWipe();
  eng.tickExpectOk(30);
  const before = eng.state().bullets;
  assert.equal(before, 50);
  eng.keyOk(true, KEY_FIRE);
  eng.keyOk(false, KEY_FIRE);
  eng.tickExpectOk(12);
  assert.ok(
    eng.state().bullets < before,
    `same-gap fire tap did not spend ammo (still ${eng.state().bullets})`,
  );
});

test('same-gap mouse button press+release fires one shot', async () => {
  const eng = await launchEngine(E1M1_ARGS);
  eng.tickUntilNoWipe();
  eng.tickExpectOk(30);
  const before = eng.state().bullets;
  eng.mouse(1, 0, 0);
  eng.mouse(0, 0, 0);
  eng.tickExpectOk(12);
  assert.ok(
    eng.state().bullets < before,
    `same-gap mouse click did not spend ammo (still ${eng.state().bullets})`,
  );
});

test('same-gap movement tap moves the player', async () => {
  const eng = await launchEngine(E1M1_ARGS);
  eng.tickUntilNoWipe();
  eng.tickExpectOk(5);
  const before = eng.state();
  eng.keyOk(true, KEY_UPARROW);
  eng.keyOk(false, KEY_UPARROW);
  eng.tickExpectOk(10);
  const after = eng.state();
  assert.ok(
    after.x !== before.x || after.y !== before.y,
    'same-gap movement key tap did not move the player',
  );
});

test('mouse: dx>0 turns right (decreases angle), dx<0 increases it, dy<0 moves forward', async () => {
  const eng = await launchEngine(E1M1_ARGS);
  eng.tickUntilNoWipe();
  eng.tickExpectOk(5);

  const a0 = eng.state().angle;
  eng.mouse(0, 30, 0);
  eng.tickExpectOk();
  const a1 = eng.state().angle;
  const turnRight = (a1 - a0) | 0;
  assert.ok(turnRight < 0, `dx>0 should decrease angle (delta ${turnRight})`);

  eng.mouse(0, -60, 0);
  eng.tickExpectOk();
  const a2 = eng.state().angle;
  const turnLeft = (a2 - a1) | 0;
  assert.ok(turnLeft > 0, `dx<0 should increase angle (delta ${turnLeft})`);

  // dy<0 (mouse up) moves forward along the facing angle.
  const before = eng.state();
  eng.mouse(0, 0, -30);
  eng.tickExpectOk();
  const after = eng.state();
  const ddx = after.x - before.x;
  const ddy = after.y - before.y;
  assert.ok(ddx !== 0 || ddy !== 0, 'dy<0 did not move the player');
  const theta = (before.angle / 0x100000000) * 2 * Math.PI;
  const forwardDot = ddx * Math.cos(theta) + ddy * Math.sin(theta);
  assert.ok(forwardDot > 0, `dy<0 did not move along facing angle (dot ${forwardDot})`);
});

test('wipe: movement key held before wipe releases within 4 tics despite 120 unrelated taps', async () => {
  const eng = await launchEngine(E1M1_ARGS);
  eng.tickUntilNoWipe();
  eng.tickExpectOk(5);
  eng.keyOk(true, KEY_UPARROW);
  eng.tickExpectOk();
  assert.equal(eng.state().up_held, 1);

  const atWipeStart = await enterEndGameWipe(eng);
  assert.equal(atWipeStart.up_held, 1, 'movement key should still be held at wipe start');

  // 120 taps spread over 12 unrelated keys, then release the movement key.
  const unrelated = SAFE_KEYS.slice(0, 12);
  for (let round = 0; round < 10; round++) {
    for (const key of unrelated) {
      eng.keyOk(true, key);
      eng.keyOk(false, key);
    }
  }
  eng.keyOk(false, KEY_UPARROW);

  let guard = 0;
  while (eng.state().wipe) {
    eng.tickExpectOk();
    guard++;
    assert.ok(guard < 300, 'wipe did not finish');
  }
  assert.equal(eng.state().up_input, 1, 'key-up must wait for the next game tic');
  // At the title screen G_Responder ignores key-up events, so observe the
  // platform's delivered transition (up_input) for the release bound.
  let tics = 0;
  while (tics < 4 && eng.state().up_input !== 0) {
    eng.tickExpectOk();
    tics++;
  }
  assert.equal(
    eng.state().up_input,
    0,
    `movement key release took ${tics} tics after the wipe (limit 4)`,
  );
});

test('wipe: 100 taps of one key collapse, drain within 4 tics, and end up', async () => {
  const eng = await launchEngine(E1M1_ARGS);
  assert.equal(eng.state().wipe, 1, 'warp start should be wiping');
  for (let i = 0; i < 100; i++) {
    eng.keyOk(true, KEY_UPARROW);
    eng.keyOk(false, KEY_UPARROW);
  }

  let guard = 0;
  while (eng.state().wipe) {
    eng.tickExpectOk();
    guard++;
    assert.ok(guard < 300, 'wipe did not finish');
  }
  let sawTapDown = false;
  for (let i = 0; i < 4; i++) {
    eng.tickExpectOk();
    if (eng.state().up_held) sawTapDown = true;
  }
  assert.ok(sawTapDown, 'one collapsed tap was not delivered');
  assert.equal(eng.state().up_held, 0, 'final state after collapsed taps must be up');
  for (let i = 0; i < 10; i++) {
    eng.tickExpectOk();
    assert.equal(eng.state().up_held, 0, 'collapsed backlog replayed after the 4-tic bound');
  }
});

test('three keys released in the same gap all release on the next tic', async () => {
  const eng = await launchEngine(E1M1_ARGS);
  eng.tickUntilNoWipe();
  eng.tickExpectOk(5);
  eng.keyOk(true, KEY_UPARROW);
  eng.keyOk(true, KEY_LEFTARROW);
  eng.keyOk(true, KEY_FIRE);
  eng.tickExpectOk();
  let s = eng.state();
  assert.deepEqual([s.up_held, s.left_held, s.fire_held], [1, 1, 1]);

  eng.keyOk(false, KEY_UPARROW);
  eng.keyOk(false, KEY_LEFTARROW);
  eng.keyOk(false, KEY_FIRE);
  eng.tickExpectOk();
  s = eng.state();
  assert.deepEqual(
    [s.up_held, s.left_held, s.fire_held],
    [0, 0, 0],
    'all three keys must release on the same tic',
  );
});

test('ring capacity: more than 63 distinct events in one tic are delivered without loss', async () => {
  const eng = await launchEngine(E1M1_ARGS);
  eng.tickUntilNoWipe();
  eng.tickExpectOk(5);
  const keys = SAFE_KEYS.slice(0, 70);
  assert.equal(keys.length, 70);

  for (const key of keys) eng.keyOk(true, key);
  eng.tickExpectOk();
  let s = eng.state();
  assert.equal(s.key_down_count, 63, 'first tic should fill the 63-slot event ring');
  eng.tickExpectOk();
  s = eng.state();
  const sum = (list) => list.reduce((a, k) => a + k + 1, 0);
  assert.equal(s.key_down_count, 70, 'all 70 key-downs should arrive by the second tic');
  assert.equal(s.key_down_checksum, sum(keys));

  for (const key of keys) eng.keyOk(false, key);
  eng.tickExpectOk();
  s = eng.state();
  assert.equal(s.key_down_count, 7, 'first release tic should drain the ring capacity');
  assert.equal(s.key_down_checksum, sum(keys.slice(63)));
  eng.tickExpectOk();
  s = eng.state();
  assert.equal(s.key_down_count, 0);
  assert.equal(s.key_down_checksum, 0);
});

test('fire held before End Game wipe and released during it stops being held within 4 tics', async () => {
  const eng = await launchEngine(E1M1_ARGS);
  eng.tickUntilNoWipe();
  eng.tickExpectOk(30);
  eng.keyOk(true, KEY_FIRE);
  eng.tickExpectOk(12);
  let s = eng.state();
  assert.ok(s.bullets < 50, 'fire should have fired before the wipe');
  assert.equal(s.fire_held, 1);

  // End Game wipe does not load a level, so G_DoLoadLevel does not clear the
  // held fire key; the release below is a real held-key release.
  s = await enterEndGameWipe(eng);
  assert.equal(s.gamestate, GS_DEMOSCREEN);
  assert.equal(s.fire_held, 1, 'fire should remain held at wipe start');

  const unrelated = SAFE_KEYS.slice(0, 12);
  for (let round = 0; round < 5; round++) {
    for (const key of unrelated) {
      eng.keyOk(true, key);
      eng.keyOk(false, key);
    }
  }
  eng.keyOk(false, KEY_FIRE);
  let guard = 0;
  while (eng.state().wipe) {
    eng.tickExpectOk();
    guard++;
    assert.ok(guard < 300, 'wipe did not finish');
  }
  assert.equal(eng.state().fire_input, 1, 'events must not be processed during the wipe');
  let tics = 0;
  while (tics < 4 && eng.state().fire_input !== 0) {
    eng.tickExpectOk();
    tics++;
  }
  assert.equal(
    eng.state().fire_input,
    0,
    `fire release took ${tics} tics after the wipe (limit 4)`,
  );
});

test('held mouse button released and re-pressed in one gap yields release then press edges', async () => {
  const eng = await launchEngine(E1M1_ARGS);
  eng.tickUntilNoWipe();
  eng.tickExpectOk(5);

  // Right mouse button (bit 1) is bound to strafe by default.
  eng.mouse(2, 0, 0);
  eng.tickExpectOk();
  const start = eng.state();

  // Release, motion, then re-press all between two ticks.
  eng.mouse(0, 30, 0);
  eng.mouse(2, 0, 0);
  eng.tickExpectOk();
  const afterRelease = eng.state();
  const releaseAngleDelta = (afterRelease.angle - start.angle) | 0;
  assert.ok(
    releaseAngleDelta < 0,
    `release edge was not observed (angle delta ${releaseAngleDelta}; expected a turn)`,
  );

  // Next tic: the press edge re-enables strafing for the accumulated motion.
  eng.mouse(2, 30, 0);
  eng.tickExpectOk();
  const afterPress = eng.state();
  assert.equal(
    (afterPress.angle - afterRelease.angle) | 0,
    0,
    'press edge was not observed: motion should strafe instead of turning',
  );
  assert.ok(
    afterPress.x !== afterRelease.x || afterPress.y !== afterRelease.y,
    'strafe movement did not occur after the press edge',
  );
  assert.equal(eng.status, STATUS.RUNNING);
});
