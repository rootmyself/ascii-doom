import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  Engine,
  GS_DEMOSCREEN,
  GS_LEVEL,
  KEY_DOWNARROW,
  KEY_ENTER,
  KEY_ESCAPE,
  KEY_FIRE,
  KEY_UPARROW,
  ROOT,
  STATUS,
  WAD_PATH,
  distinctValues,
  isUniform,
  launchEngine,
  makeTempDir,
  newModule,
  wadBytes,
} from './helpers.mjs';

test('title boots without -warp and draws a non-uniform frame within 200 tics', async () => {
  const eng = await launchEngine(['-iwad', '/doom1.wad']);
  let nonUniform = !isUniform(eng.framebuffer());
  for (let i = 0; i < 200 && !nonUniform; i++) {
    eng.tickExpectOk();
    nonUniform = !isUniform(eng.framebuffer());
  }
  assert.equal(nonUniform, true, 'framebuffer remained uniform for 200 tics after title boot');
  assert.equal(eng.state().gamestate, GS_DEMOSCREEN);
});

test('E1M1 reaches episode 1 map 1 skill 3 with 100 health, 50 bullets, and >20 palette indices', async () => {
  const eng = await launchEngine(['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3']);
  let s = eng.state();
  assert.equal(s.gamestate, GS_LEVEL);
  assert.equal(s.episode, 1);
  assert.equal(s.map, 1);
  assert.equal(s.skill, 2); // internal skill index for -skill 3 (sk_medium)
  assert.equal(s.health, 100);
  assert.equal(s.bullets, 50);

  let distinct = 0;
  for (let i = 0; i < 200 && distinct <= 20; i++) {
    eng.tickExpectOk();
    s = eng.state();
    distinct = distinctValues(eng.framebuffer());
  }
  assert.ok(distinct > 20, `expected more than 20 palette indices, got ${distinct}`);

  const palette = eng.palette();
  assert.equal(palette.length, 1024);
  const colors = new Set();
  for (let i = 0; i < 256; i++) {
    assert.equal(palette[i * 4 + 3], 255, `palette alpha at ${i}`);
    colors.add((palette[i * 4] << 16) | (palette[i * 4 + 1] << 8) | palette[i * 4 + 2]);
  }
  assert.ok(colors.size > 16, `expected a varied palette, got ${colors.size} colors`);
  assert.deepEqual(eng.state().map, 1);
});

async function runDeterministicScript() {
  const eng = await launchEngine(['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3']);
  const hashes = [];
  for (let tic = 0; tic < 350; tic++) {
    if (tic === 40) eng.keyOk(true, KEY_UPARROW);
    if (tic === 75) eng.keyOk(false, KEY_UPARROW);
    if (tic === 90) eng.keyOk(true, KEY_FIRE);
    if (tic === 105) eng.keyOk(false, KEY_FIRE);
    if (tic > 60 && tic % 10 === 0) eng.mouse(0, 7, 0);
    if (tic === 200) eng.keyOk(true, KEY_DOWNARROW);
    if (tic === 230) eng.keyOk(false, KEY_DOWNARROW);
    eng.tickExpectOk();
    if ((tic + 1) % 50 === 0) hashes.push(eng.framebufferHash());
  }
  return { hashes, state: eng.rawState() };
}

test('determinism: two fresh instances produce identical frame hashes and state after 350 tics', async () => {
  const first = await runDeterministicScript();
  const second = await runDeterministicScript();
  assert.deepEqual(first.hashes, second.hashes);
  assert.deepEqual(first.state, second.state);
  assert.equal(first.hashes.length, 7);
});

test('wipe: starting a game from title takes multiple ticks, freezes leveltime, and finishes', async () => {
  const eng = await launchEngine(['-iwad', '/doom1.wad']);
  for (let i = 0; i < 5; i++) eng.tickExpectOk();
  assert.equal(eng.state().gamestate, GS_DEMOSCREEN);

  eng.tap(KEY_ESCAPE);
  for (let i = 0; i < 4 && eng.state().gamestate !== GS_LEVEL; i++) {
    eng.tap(KEY_ENTER);
  }
  let s = eng.state();
  assert.equal(s.gamestate, GS_LEVEL, 'menu navigation did not start a game');
  assert.equal(s.wipe, 1, 'starting a game did not begin a wipe');

  const leveltimeDuringWipe = s.leveltime;
  let wipeTicks = 0;
  while (eng.state().wipe && wipeTicks < 200) {
    eng.tickExpectOk();
    wipeTicks++;
    s = eng.state();
    assert.equal(s.leveltime, leveltimeDuringWipe, 'leveltime advanced while wipe was in progress');
  }
  assert.equal(s.wipe, 0, 'wipe did not finish');
  assert.ok(wipeTicks >= 5, `wipe should span multiple ad_tick calls, got ${wipeTicks}`);
  assert.equal(s.gamestate, GS_LEVEL);

  eng.tickExpectOk();
  assert.ok(eng.state().leveltime > leveltimeDuringWipe, 'leveltime did not resume after wipe');
});

test('leveltime increases by exactly 1 per ad_tick in play, including right after a wipe', async () => {
  const eng = await launchEngine(['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3']);
  let s = eng.state();
  assert.equal(s.wipe, 1);
  const duringWipe = s.leveltime;
  while (eng.state().wipe) {
    eng.tickExpectOk();
    s = eng.state();
    assert.equal(s.leveltime, duringWipe, 'leveltime changed during wipe');
  }
  // The tick that finished the wipe did not advance leveltime; the next
  // game tic must advance it by exactly one.
  eng.tickExpectOk();
  s = eng.state();
  assert.equal(s.leveltime, duringWipe + 1, 'first tick after wipe did not advance leveltime by 1');
  for (let i = 0; i < 50; i++) {
    const previous = s.leveltime;
    eng.tickExpectOk();
    s = eng.state();
    assert.equal(s.leveltime, previous + 1, `leveltime did not increase by 1 at play tick ${i}`);
  }
});

test('quit from the menu reports a distinct readable quit event', async () => {
  const eng = await launchEngine(['-iwad', '/doom1.wad']);
  for (let i = 0; i < 5; i++) eng.tickExpectOk();
  eng.tap(KEY_ESCAPE);
  eng.tap(0x71);
  eng.tap(KEY_ENTER);
  eng.keyOk(true, 0x79);
  const status = eng.tick();
  assert.equal(status, STATUS.QUIT, 'quit should report status 1');
  assert.match(eng.message(), /quit/i);
  assert.equal(eng.M._ad_status(), STATUS.QUIT);
  assert.equal(eng.tick(), STATUS.QUIT, 'quit status should persist');
});

test('lifecycle: tick before start and a refused second ad_start do not corrupt state', async () => {
  const M = await newModule();
  const eng = new Engine(M);
  assert.equal(M._ad_status(), STATUS.NOT_STARTED);
  assert.equal(M._ad_tick(), STATUS.NOT_STARTED, 'tick before ad_start must return NOT_STARTED');
  assert.equal(M._ad_framebuffer(), 0, 'framebuffer before start should be NULL');
  assert.equal(M._ad_key(1, KEY_UPARROW), -1, 'ad_key before start should be refused');

  M.FS.writeFile('/doom1.wad', wadBytes);
  const args = ['doom', '-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3'];
  assert.equal(eng.start(args), STATUS.RUNNING);
  eng.tickUntilNoWipe();
  eng.tickExpectOk(10);
  const before = eng.state();
  const statusBefore = M._ad_status();

  // A second start on the same module instance is refused without touching
  // the running engine.
  assert.equal(eng.start(args), STATUS.ALREADY_STARTED);
  assert.equal(M._ad_status(), statusBefore, 'second ad_start changed engine status');
  const after = eng.state();
  assert.equal(after.leveltime, before.leveltime);
  assert.equal(after.map, before.map);
  eng.tickExpectOk();
  assert.equal(eng.state().leveltime, before.leveltime + 1, 'engine did not keep running after refused start');
});

test('forced memory growth: framebuffer and palette re-read from the current heap stay correct', async () => {
  const eng = await launchEngine(['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3']);
  eng.tickUntilNoWipe();
  eng.tickExpectOk(10);
  const M = eng.M;
  const fbPtrBefore = M._ad_framebuffer();
  const palPtrBefore = M._ad_palette();
  const fbBefore = Buffer.from(M.HEAPU8.subarray(fbPtrBefore, fbPtrBefore + 64000));
  const palBefore = Buffer.from(M.HEAPU8.subarray(palPtrBefore, palPtrBefore + 1024));
  assert.ok(distinctValues(fbBefore) > 20);
  const oldBuffer = M.HEAPU8.buffer;
  const oldSize = M.HEAPU8.byteLength;

  let allocation = 0;
  for (const mb of [32, 64, 128, 256]) {
    allocation = M._malloc(mb * 1024 * 1024);
    assert.notEqual(allocation, 0, `malloc ${mb} MiB failed`);
    if (M.HEAPU8.buffer !== oldBuffer) break;
    M._free(allocation);
    allocation = 0;
  }
  assert.ok(M.HEAPU8.buffer !== oldBuffer, 'memory growth was not forced');
  assert.ok(M.HEAPU8.byteLength > oldSize, 'heap did not grow');

  // Re-read pointers and views from the current heap.
  const fbPtr = M._ad_framebuffer();
  const palPtr = M._ad_palette();
  assert.equal(fbPtr, fbPtrBefore);
  assert.equal(palPtr, palPtrBefore);
  const fbAfter = Buffer.from(M.HEAPU8.subarray(fbPtr, fbPtr + 64000));
  const palAfter = Buffer.from(M.HEAPU8.subarray(palPtr, palPtr + 1024));
  assert.deepEqual(fbAfter, fbBefore, 'framebuffer changed after memory growth');
  assert.deepEqual(palAfter, palBefore, 'palette changed after memory growth');
  assert.equal(eng.state().gamestate, GS_LEVEL, 'state unreadable after memory growth');
  M._free(allocation);
});

test('negative: --check rejects a WAD with one flipped byte', () => {
  const tmp = makeTempDir('ad-wad-check-');
  try {
    const copyPath = join(tmp.dir, 'doom1.wad');
    copyFileSync(WAD_PATH, copyPath);
    const bytes = readFileSync(copyPath);
    const offset = Math.floor(bytes.length / 2);
    bytes[offset] ^= 0x01;
    writeFileSync(copyPath, bytes);

    const result = spawnSync(process.execPath, [join(ROOT, 'scripts', 'fetch-wad.mjs'), '--check', copyPath], {
      encoding: 'utf8',
    });
    assert.notEqual(result.status, 0, '--check accepted corrupted WAD');
    const output = `${result.stdout}\n${result.stderr}`;
    assert.match(output, /verification failed/i);
    assert.match(output, /MD5|SHA-256/);
  } finally {
    tmp.cleanup();
  }
});
