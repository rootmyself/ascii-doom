import assert from 'node:assert/strict';
import test from 'node:test';

import {
  Engine,
  GS_LEVEL,
  KEY_ENTER,
  KEY_ESCAPE,
  KEY_FIRE,
  KEY_UPARROW,
  STATUS,
  launchEngine,
} from './helpers.mjs';

test('same-gap fire tap uses ammo', async () => {
  const eng = await launchEngine(['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3']);
  eng.tickUntilNoWipe();
  eng.tickExpectOk(30); // finish raising the pistol
  const before = eng.state().bullets;
  assert.equal(before, 50);
  // Press and release between two ticks without running a tic in between.
  eng.keyOk(true, KEY_FIRE);
  eng.keyOk(false, KEY_FIRE);
  eng.tickExpectOk(12);
  assert.ok(
    eng.state().bullets < before,
    `same-gap fire tap did not spend ammo (still ${eng.state().bullets})`,
  );
});

test('same-gap mouse button press+release fires one shot', async () => {
  const eng = await launchEngine(['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3']);
  eng.tickUntilNoWipe();
  eng.tickExpectOk(30);
  const before = eng.state().bullets;
  // Left mouse button down and up before the next tick.
  eng.mouse(1, 0, 0);
  eng.mouse(0, 0, 0);
  eng.tickExpectOk(12);
  assert.ok(
    eng.state().bullets < before,
    `same-gap mouse click did not spend ammo (still ${eng.state().bullets})`,
  );
});

test('same-gap movement tap moves the player', async () => {
  const eng = await launchEngine(['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3']);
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
  const eng = await launchEngine(['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3']);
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

test('input flood during wipe keeps events in order; fire release and last key still work', async () => {
  const eng = await launchEngine(['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3']);
  eng.tickUntilNoWipe();
  eng.tickExpectOk(30);

  // Hold fire in the level, then open the menu and start a new game,
  // which triggers a screen wipe.
  eng.keyOk(true, KEY_FIRE);
  eng.tickExpectOk(3);
  eng.tap(KEY_ESCAPE);
  assert.equal(eng.state().menuactive, 1);
  for (let i = 0; i < 4 && !(eng.state().gamestate === GS_LEVEL && eng.state().wipe === 1); i++) {
    eng.tap(KEY_ENTER);
  }
  let s = eng.state();
  assert.equal(s.gamestate, GS_LEVEL);
  assert.equal(s.wipe, 1, 'starting a new game should be wiping');
  assert.equal(s.bullets, 50);

  // During the wipe: release fire, queue 240 key events plus many mouse
  // events, then a final key-down that must still take effect afterwards.
  eng.keyOk(false, KEY_FIRE);
  for (let i = 0; i < 120; i++) {
    eng.keyOk(true, 0x7a); // unused 'z' key
    eng.keyOk(false, 0x7a);
  }
  for (let i = 0; i < 150; i++) {
    eng.mouse(0, i % 2 ? 1 : -1, i % 2 ? -1 : 1); // net zero movement
  }
  eng.keyOk(true, KEY_UPARROW);

  const wipeTicks = eng.tickUntilNoWipe();
  assert.ok(wipeTicks >= 1);
  s = eng.state();
  const startX = s.x;
  const startY = s.y;

  // Wait for the last posted key to be delivered. Along the way fire must
  // stay released (bullets remain at the fresh-game 50).
  let moved = false;
  let ticks = 0;
  for (; ticks < 400 && !moved; ) {
    eng.tickExpectOk();
    ticks++;
    s = eng.state();
    assert.equal(s.bullets, 50, `fire release lost: bullets dropped to ${s.bullets} at tick ${ticks}`);
    if (s.x !== startX || s.y !== startY) moved = true;
  }
  assert.ok(moved, 'last posted key (up-arrow) never took effect after the wipe');
  assert.ok(ticks >= 200, `queued events were not drained in order over multiple tics (ticks=${ticks})`);
  eng.keyOk(false, KEY_UPARROW);
  assert.equal(eng.status, STATUS.RUNNING);
});
