import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const BUILD_MJS = join(ROOT, 'build', 'engine', 'doom.mjs');
export const WAD_PATH = join(ROOT, 'wad', 'doom1.wad');

if (!existsSync(BUILD_MJS)) {
  throw new Error(`missing engine build: ${BUILD_MJS} (run "npm run build:engine" first)`);
}
if (!existsSync(WAD_PATH)) {
  throw new Error(`missing WAD: ${WAD_PATH} (run "npm run fetch-wad" first)`);
}

export const wadBytes = readFileSync(WAD_PATH);
export const { default: createEngineModule } = await import(pathToFileURL(BUILD_MJS).href);

export const FRAMEBUFFER_WIDTH = 320;
export const FRAMEBUFFER_HEIGHT = 200;
export const FRAMEBUFFER_BYTES = FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT;

// ad_status()/ad_tick() return codes (see engine/platform_web.c)
export const STATUS = {
  RUNNING: 0,
  QUIT: 1,
  ERROR: 2,
  NOT_STARTED: 3,
  ALREADY_STARTED: 4,
};

// Keys from vendor/doomgeneric/doomkeys.h
export const KEY_ESCAPE = 27;
export const KEY_ENTER = 13;
export const KEY_FIRE = 0xa3;
export const KEY_LEFTARROW = 0xac;
export const KEY_UPARROW = 0xad;
export const KEY_DOWNARROW = 0xae;

export const GS_LEVEL = 0;
export const GS_DEMOSCREEN = 3;

// ad_state() field indices
export const STATE_FIELDS = 22;
export const STATE_NAMES = [
  'gamestate', 'episode', 'map', 'skill', 'leveltime', 'menuactive',
  'demoplayback', 'wipe', 'health', 'weapon', 'bullets', 'x', 'y', 'angle',
  'up_held', 'left_held', 'fire_held', 'key_down_count', 'key_down_checksum',
  'up_input', 'left_input', 'fire_input',
];

export function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return {
    dir,
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export class Engine {
  constructor(M) {
    this.M = M;
    this.status = STATUS.NOT_STARTED;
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
    return this.status;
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
      assert.equal(status, STATUS.RUNNING, `engine status ${status} after tick: ${this.message()}`);
    }
  }

  tickUntilNoWipe(limit = 300) {
    let n = 0;
    while (this.state().wipe && n < limit) {
      this.tickExpectOk();
      n++;
    }
    assert.equal(this.state().wipe, 0, 'wipe did not finish');
    return n;
  }

  state() {
    const M = this.M;
    const ptr = M._ad_state();
    const base = ptr >> 2;
    const out = {};
    for (let i = 0; i < STATE_FIELDS; i++) {
      out[STATE_NAMES[i]] = M.HEAP32[base + i];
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
    assert.ok(ptr, 'ad_framebuffer returned NULL');
    return M.HEAPU8.subarray(ptr, ptr + FRAMEBUFFER_BYTES);
  }

  framebufferHash() {
    return createHash('sha256').update(this.framebuffer()).digest('hex');
  }

  palette() {
    const M = this.M;
    const ptr = M._ad_palette();
    assert.ok(ptr, 'ad_palette returned NULL');
    return M.HEAPU8.subarray(ptr, ptr + 256 * 4);
  }

  key(pressed, doomkey) {
    return this.M._ad_key(pressed ? 1 : 0, doomkey);
  }

  keyOk(pressed, doomkey) {
    const rc = this.key(pressed, doomkey);
    assert.equal(rc, 0, 'ad_key failed');
  }

  mouse(buttons, dx, dy) {
    this.M._ad_mouse(buttons, dx, dy);
  }

  tap(doomkey) {
    this.keyOk(true, doomkey);
    this.tickExpectOk();
    this.keyOk(false, doomkey);
    this.tickExpectOk();
  }
}

export async function newModule() {
  return createEngineModule({ print: () => {}, printErr: () => {} });
}

export async function launchEngine(args, options = {}) {
  const M = await newModule();
  if (options.wad !== null) {
    M.FS.writeFile(options.wadPath ?? '/doom1.wad', options.wad ?? wadBytes);
  }
  const eng = new Engine(M);
  const status = eng.start(args);
  if (!options.rawStart) {
    assert.equal(status, STATUS.RUNNING, `ad_start failed (status ${status}): ${eng.message()}`);
  }
  return eng;
}

export function distinctValues(buffer) {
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

export function isUniform(buffer) {
  const first = buffer[0];
  for (let i = 1; i < buffer.length; i++) {
    if (buffer[i] !== first) return false;
  }
  return true;
}
