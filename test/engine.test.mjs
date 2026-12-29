import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUILD_MJS = join(ROOT, 'build', 'engine', 'doom.mjs');
const WAD_PATH = join(ROOT, 'wad', 'doom1.wad');

if (!existsSync(BUILD_MJS)) {
  throw new Error(`missing engine build: ${BUILD_MJS} (run "npm run build:engine" first)`);
}
if (!existsSync(WAD_PATH)) {
  throw new Error(`missing WAD: ${WAD_PATH} (run "npm run fetch-wad" first)`);
}

const wadBytes = readFileSync(WAD_PATH);
const { default: createEngineModule } = await import(pathToFileURL(BUILD_MJS).href);

const FRAMEBUFFER_WIDTH = 320;
const FRAMEBUFFER_HEIGHT = 200;
const FRAMEBUFFER_BYTES = FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT;

// Keys from vendor/doomgeneric/doomkeys.h
const KEY_ESCAPE = 27;
const KEY_ENTER = 13;
const KEY_UPARROW = 0xad;
const KEY_FIRE = 0xa3;

// ad_state() field indices (see engine/platform_web.c)
const ST_GAMESTATE = 0;
const ST_EPISODE = 1;
const ST_MAP = 2;
const ST_SKILL = 3;
const ST_LEVELTIME = 4;
const ST_MENUACTIVE = 5;
const ST_DEMOPLAYBACK = 6;
const ST_WIPE = 7;
const ST_HEALTH = 8;
const ST_WEAPON = 9;
const ST_BULLETS = 10;
const ST_X = 11;
const ST_Y = 12;
const ST_ANGLE = 13;
const STATE_FIELDS = 14;

const GS_LEVEL = 0;
const GS_DEMOSCREEN = 3;

class Engine {
  constructor(module) {
    this.M = module;
    this.freed = false;
  }

  static async launch(args) {
    const M = await createEngineModule({ print: () => {}, printErr: () => {} });
    M.FS.writeFile('/doom1.wad', wadBytes);
    const mod = new Engine(M);
    mod.start(args);
    return mod;
  }

  start(args) {
    const M = this.M;
    const fullArgs = args.length > 0 && args[0] === 'doom' ? args : ['doom', ...args];
    const ptrs = fullArgs.map((s) => {
      const len = M.lengthBytesUTF8(s) + 1;
      const p = M._malloc(len);
      M.stringToUTF8(s, p, len);
      return p;
    });
    const argv = M._malloc(ptrs.length * 4);
    ptrs.forEach((p, i) => {
      M.HEAPU32[(argv >> 2) + i] = p;
    });
    this.status = M._ad_start(fullArgs.length, argv);
    // ad_start copies argv; free the temporary WASM allocations.
    ptrs.forEach((p) => M._free(p));
    M._free(argv);
    if (this.status !== 0) {
      throw new Error(`ad_start failed (status ${this.status}): ${this.message()}`);
    }
  }

  static async launchRaw(args) {
    const M = await createEngineModule({ print: () => {}, printErr: () => {} });
    return new Engine(M);
  }

  message() {
    const ptr = this.M._ad_message();
    return ptr ? this.M.UTF8ToString(ptr) : '';
  }

  tick() {
    this.status = this.M._ad_tick();
    return this.status;
  }

  tickExpectOk(count = 1) {
    for (let i = 0; i < count; i++) {
      const status = this.tick();
      assert.equal(status, 0, `engine status ${status} after tick: ${this.message()}`);
    }
  }

  state() {
    const M = this.M;
    const ptr = M._ad_state();
    const base = ptr >> 2;
    const out = {};
    const names = [
      'gamestate', 'episode', 'map', 'skill', 'leveltime', 'menuactive',
      'demoplayback', 'wipe', 'health', 'weapon', 'bullets', 'x', 'y', 'angle',
    ];
    for (let i = 0; i < STATE_FIELDS; i++) {
      out[names[i]] = M.HEAP32[base + i];
    }
    out.angle = out.angle >>> 0;
    return out;
  }

  rawState() {
    const M = this.M;
    const ptr = M._ad_state();
    return Array.from(M.HEAP32.subarray(ptr >> 2, (ptr >> 2) + STATE_FIELDS));
  }

  framebuffer() {
    const M = this.M;
    const ptr = M._ad_framebuffer();
    return M.HEAPU8.subarray(ptr, ptr + FRAMEBUFFER_BYTES);
  }

  framebufferHash() {
    return createHash('sha256').update(this.framebuffer()).digest('hex');
  }

  palette() {
    const M = this.M;
    const ptr = M._ad_palette();
    return M.HEAPU8.subarray(ptr, ptr + 256 * 4);
  }

  key(pressed, doomkey) {
    const rc = this.M._ad_key(pressed ? 1 : 0, doomkey);
    assert.equal(rc, 0, 'ad_key failed');
  }

  mouse(buttons, dx, dy) {
    this.M._ad_mouse(buttons, dx, dy);
  }

  tap(doomkey) {
    this.key(true, doomkey);
    this.tickExpectOk();
    this.key(false, doomkey);
    this.tickExpectOk();
  }
}

function distinctValues(buffer) {
  const seen = new Uint8Array(256);
  let count = 0;
  for (let i = 0; i < buffer.length; i++) {
    const v = buffer[i];
    if (!seen[v]) {
      seen[v] = 1;
      count++;
    }
  }
  return count;
}

function isUniform(buffer) {
  const first = buffer[0];
  for (let i = 1; i < buffer.length; i++) {
    if (buffer[i] !== first) return false;
  }
  return true;
}

test('title boots without -warp and draws a non-uniform frame within 200 tics', async () => {
  const eng = await Engine.launch(['-iwad', '/doom1.wad']);
  let nonUniform = !isUniform(eng.framebuffer());
  for (let i = 0; i < 200 && !nonUniform; i++) {
    eng.tickExpectOk();
    nonUniform = !isUniform(eng.framebuffer());
  }
  assert.equal(nonUniform, true, 'framebuffer remained uniform for 200 tics after title boot');
});

test('E1M1 starts at episode 1 map 1 skill 3 with 100 health, 50 bullets, and >20 palette indices', async () => {
  const eng = await Engine.launch(['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3']);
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

  // Palette sanity: 256 opaque RGBA entries, not all identical.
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

test('input: up-arrow moves, fire spends bullets, mouse dx turns the player', async () => {
  const eng = await Engine.launch(['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3']);
  for (let i = 0; i < 200 && eng.state().wipe; i++) eng.tickExpectOk();
  assert.equal(eng.state().wipe, 0);

  // Hold up-arrow for 35 tics.
  const beforeMove = eng.state();
  eng.key(true, KEY_UPARROW);
  for (let i = 0; i < 35; i++) eng.tickExpectOk();
  const afterMove = eng.state();
  assert.ok(
    afterMove.x !== beforeMove.x || afterMove.y !== beforeMove.y,
    'player did not move while up-arrow was held for 35 tics',
  );
  eng.key(false, KEY_UPARROW);
  eng.tickExpectOk();

  // Press fire; the pistol windup spends a bullet after a few tics.
  const bulletsBefore = eng.state().bullets;
  eng.key(true, KEY_FIRE);
  let fired = false;
  for (let i = 0; i < 30 && !fired; i++) {
    eng.tickExpectOk();
    fired = eng.state().bullets < bulletsBefore;
  }
  assert.ok(fired, `bullets did not decrease from ${bulletsBefore} while fire was held`);
  eng.key(false, KEY_FIRE);
  eng.tickExpectOk();
  // Give the shot cycle time to finish; a lost key-up would keep refiring.
  for (let i = 0; i < 25; i++) eng.tickExpectOk();
  const bulletsAfterRelease = eng.state().bullets;
  for (let i = 0; i < 25; i++) eng.tickExpectOk();
  assert.equal(
    eng.state().bullets,
    bulletsAfterRelease,
    'bullets kept decreasing after fire key was released (key-up lost?)',
  );

  // Mouse dx changes the view angle.
  const angleBefore = eng.state().angle;
  eng.mouse(0, 30, 0);
  eng.tickExpectOk();
  const angleAfter = eng.state().angle;
  assert.notEqual(angleAfter, angleBefore, 'mouse dx did not change player angle');
});

async function runDeterministicScript() {
  const eng = await Engine.launch(['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3']);
  const hashes = [];
  for (let tic = 0; tic < 350; tic++) {
    if (tic === 40) eng.key(true, KEY_UPARROW);
    if (tic === 75) eng.key(false, KEY_UPARROW);
    if (tic === 90) eng.key(true, KEY_FIRE);
    if (tic === 105) eng.key(false, KEY_FIRE);
    if (tic > 60 && tic % 10 === 0) eng.mouse(0, 7, 0);
    if (tic === 200) eng.key(true, 0xae); // KEY_DOWNARROW
    if (tic === 230) eng.key(false, 0xae);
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

test('attract demo loop runs 8000 tics with demoplayback and no trap or error', async () => {
  const eng = await Engine.launch(['-iwad', '/doom1.wad']);
  let demoSeen = 0;
  const TICS = 8000;
  for (let tic = 0; tic < TICS; tic++) {
    const status = eng.tick();
    assert.equal(status, 0, `engine failed at tic ${tic} (status ${status}): ${eng.message()}`);
    if (eng.state().demoplayback) demoSeen++;
  }
  assert.ok(demoSeen > 0, `demoplayback was never observed in ${TICS} tics`);
  assert.equal(eng.status, 0);
});

test('wipe: starting a game from title takes multiple ticks, freezes leveltime, and finishes', async () => {
  const eng = await Engine.launch(['-iwad', '/doom1.wad']);
  for (let i = 0; i < 5; i++) eng.tickExpectOk();
  assert.equal(eng.state().gamestate, GS_DEMOSCREEN);

  // Open menu, New Game, episode 1, skill 2.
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

  // After the wipe ends, game tics resume normally.
  eng.tickExpectOk();
  assert.ok(eng.state().leveltime > leveltimeDuringWipe, 'leveltime did not resume after wipe');
});

test('quit from the menu reports a distinct readable quit event', async () => {
  const eng = await Engine.launch(['-iwad', '/doom1.wad']);
  for (let i = 0; i < 5; i++) eng.tickExpectOk();
  eng.tap(KEY_ESCAPE); // open menu
  eng.tap(0x71); // jump to Quit DOOM ('q')
  eng.tap(KEY_ENTER); // open confirmation
  eng.key(true, 0x79); // 'y' confirms quit
  const status = eng.tick();
  assert.equal(status, 1, 'quit should report status 1');
  assert.match(eng.message(), /quit/i);
  assert.equal(eng.M._ad_status(), 1);
  assert.equal(eng.tick(), 1, 'quit status should persist');
});

test('negative: --check rejects a WAD with one flipped byte', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ad-wad-check-'));
  try {
    const copyPath = join(dir, 'doom1.wad');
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
    rmSync(dir, { recursive: true, force: true });
  }
});

test('negative: invalid WAD produces a readable error event instead of a trap', async () => {
  const eng = await Engine.launchRaw(['doom', '-iwad', '/bad.wad']);
  const M = eng.M;
  const bad = new Uint8Array(12);
  bad.set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  M.FS.writeFile('/bad.wad', bad);

  const arg = (s) => {
    const len = M.lengthBytesUTF8(s) + 1;
    const p = M._malloc(len);
    M.stringToUTF8(s, p, len);
    return p;
  };
  const args = ['doom', '-iwad', '/bad.wad'];
  const ptrs = args.map(arg);
  const argv = M._malloc(ptrs.length * 4);
  ptrs.forEach((p, i) => {
    M.HEAPU32[(argv >> 2) + i] = p;
  });
  const status = M._ad_start(args.length, argv);
  assert.equal(status, 2, 'invalid WAD should report an error status');
  const messagePtr = M._ad_message();
  const message = M.UTF8ToString(messagePtr);
  assert.ok(message.length > 0, 'error message is empty');
  assert.match(message, /Wad file|IWAD|PWAD/i);
  assert.equal(M._ad_tick(), 2, 'error status should persist');
  assert.equal(M._ad_status(), 2);
});
