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
export const KEY_F4 = 0xbe;
export const KEY_MENU_DOWN = 0xaf;

export const AUDIO_RATE = 44100;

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

  marks() {
    const M = this.M;
    const ptr = M._ad_marks();
    assert.ok(ptr, 'ad_marks returned NULL');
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

  audio(frames) {
    const M = this.M;
    const ptr = M._ad_audio_render(frames);
    assert.ok(ptr, 'ad_audio_render returned NULL');
    return new Int16Array(M.HEAPU8.buffer, ptr, frames * 2).slice();
  }

  audioReset() {
    this.M._ad_audio_reset();
  }
}

// E1M1 has neither keys nor locked doors. Return a copy of the WAD, in memory
// only, whose E1M1 lumps were edited through the given callback.
export function patchE1M1(edit) {
  const wad = Buffer.from(wadBytes);
  const count = wad.readInt32LE(4);
  const directory = wad.readInt32LE(8);
  const lumps = {};
  for (let i = 0, inside = false; i < count; i++) {
    const at = directory + i * 16;
    const name = wad.toString('latin1', at + 8, at + 16).replace(/\0.*$/, '');
    if (name === 'E1M2') break;
    if (inside) lumps[name] = wad.subarray(wad.readInt32LE(at), wad.readInt32LE(at) + wad.readInt32LE(at + 4));
    if (name === 'E1M1') inside = true;
  }
  const texture = (side, offset, name) => {
    lumps.SIDEDEFS.fill(0, side * 30 + offset, side * 30 + offset + 8);
    lumps.SIDEDEFS.write(name, side * 30 + offset, 'latin1');
  };
  edit({
    thing(index, { x, y, angle, type }) {
      const at = index * 10;
      if (x !== undefined) lumps.THINGS.writeInt16LE(x, at);
      if (y !== undefined) lumps.THINGS.writeInt16LE(y, at + 2);
      if (angle !== undefined) lumps.THINGS.writeInt16LE(angle, at + 4);
      if (type !== undefined) lumps.THINGS.writeInt16LE(type, at + 6);
    },
    special(line, value) {
      lumps.LINEDEFS.writeInt16LE(value, line * 14 + 6);
    },
    // Lower the ceiling behind a two-sided line to its floor, as a closed door.
    closeDoor(line, name) {
      const front = lumps.LINEDEFS.readUInt16LE(line * 14 + 10);
      const back = lumps.LINEDEFS.readUInt16LE(line * 14 + 12);
      const sector = lumps.SIDEDEFS.readUInt16LE(back * 30 + 28) * 26;
      lumps.SECTORS.writeInt16LE(lumps.SECTORS.readInt16LE(sector), sector + 2);
      texture(front, 4, name);
    },
    middle(line, name) {
      texture(lumps.LINEDEFS.readUInt16LE(line * 14 + 10), 20, name);
    },
  });
  return wad;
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
