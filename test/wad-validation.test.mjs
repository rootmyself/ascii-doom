import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  KEY_ENTER,
  KEY_ESCAPE,
  STATUS,
  launchEngine,
  makeTempDir,
  wadBytes,
} from './helpers.mjs';

function makeTinyWad() {
  const wad = Buffer.alloc(12 + 16 + 4);
  wad.write('IWAD', 0, 'ascii');
  wad.writeInt32LE(1, 4); // numlumps
  wad.writeInt32LE(12, 8); // directory offset
  wad.writeInt32LE(28, 12); // lump filepos
  wad.writeInt32LE(4, 16); // lump size
  wad.write('TEST\0\0\0\0', 20, 'ascii');
  wad.writeUInt32LE(0x01020304, 28);
  return wad;
}

function withHeader(wad, { numlumps, infotableofs } = {}) {
  const out = Buffer.from(wad);
  if (numlumps !== undefined) out.writeInt32LE(numlumps, 4);
  if (infotableofs !== undefined) out.writeInt32LE(infotableofs, 8);
  return out;
}

function withLump(wad, { filepos, size, index = 0 } = {}) {
  const out = Buffer.from(wad);
  const dir = out.readInt32LE(8) + index * 16;
  if (filepos !== undefined) out.writeInt32LE(filepos, dir);
  if (size !== undefined) out.writeInt32LE(size, dir + 4);
  return out;
}

function writeTempWad(tmp, name, bytes) {
  const file = join(tmp.dir, name);
  writeFileSync(file, bytes);
  return readFileSync(file);
}

async function expectInvalidWad(tmp, name, bytes, expectedMessage, { wadPath = '/bad.wad' } = {}) {
  const wad = writeTempWad(tmp, name, bytes);
  const eng = await launchEngine(['-iwad', wadPath], { rawStart: true, wad, wadPath });
  assert.equal(eng.status, STATUS.ERROR, `${name}: expected status 2, got ${eng.status} (${eng.message()})`);
  const message = eng.message();
  assert.match(message, expectedMessage, `${name}: message was ${JSON.stringify(message)}`);
  assert.match(message, /Wad file \/bad\.wad/, `${name}: message should identify the WAD file`);
  assert.equal(eng.M._ad_status(), STATUS.ERROR);
  assert.equal(eng.tick(), STATUS.ERROR, `${name}: error status should persist`);
}

test('malformed WADs are rejected with status 2 and specific validation messages', async () => {
  const tmp = makeTempDir('ad-wad-invalid-');
  try {
    const tiny = makeTinyWad();
    const cases = [
      ['bad-magic.wad', Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), /doesn't have IWAD or PWAD id/],
      ['tiny-trunc-3.wad', tiny.subarray(0, 3), /truncated: header needs 12 bytes, file has 3/],
      ['tiny-trunc-6.wad', tiny.subarray(0, 6), /truncated: header needs 12 bytes, file has 6/],
      ['tiny-trunc-11.wad', tiny.subarray(0, 11), /truncated: header needs 12 bytes, file has 11/],
      ['tiny-trunc-12.wad', tiny.subarray(0, 12), /directory \(16 bytes\) exceeds file size \(12\)/],
      ['tiny-trunc-dir.wad', tiny.subarray(0, 20), /directory at 12 \(16 bytes\) exceeds file size \(20\)/],
      ['tiny-trunc-lump.wad', tiny.subarray(0, 30), /lump 0 \(offset 28, size 4\) exceeds file size \(30\)/],
      ['dir-past-eof.wad', withHeader(tiny, { infotableofs: 4096 }), /directory at 4096 \(16 bytes\) exceeds file size \(32\)/],
      ['dir-negative.wad', withHeader(tiny, { infotableofs: -16 }), /negative directory offset -16/],
      ['huge-lump-count.wad', withHeader(tiny, { numlumps: 0x7fffffff }), /directory too large \(2147483647 lumps\)/],
      ['negative-lump-count.wad', withHeader(tiny, { numlumps: -1 }), /negative lump count -1/],
      ['lump-past-eof.wad', withLump(tiny, { filepos: 28, size: 1000 }), /lump 0 \(offset 28, size 1000\) exceeds file size \(32\)/],
      ['lump-negative-size.wad', withLump(tiny, { size: -4 }), /lump 0 has negative size -4/],
      ['lump-negative-offset.wad', withLump(tiny, { filepos: -1, size: 4 }), /lump 0 has negative offset -1/],
      ['lump-overflow.wad', withLump(tiny, { filepos: 0x7ffffff0, size: 0x100 }), /lump 0 \(offset 2147483632, size 256\) exceeds file size \(32\)/],
    ];
    // Valid IWAD magic but truncated at several points of the real WAD.
    const doomCases = [
      [4, /truncated: header needs 12 bytes, file has 4/],
      [11, /truncated: header needs 12 bytes, file has 11/],
      [12, /directory \(20224 bytes\) exceeds file size \(12\)/],
      [100, /directory \(20224 bytes\) exceeds file size \(100\)/],
      [2000000, /directory at 4175796 \(20224 bytes\) exceeds file size \(2000000\)/],
      [4190000, /directory at 4175796 \(20224 bytes\) exceeds file size \(4190000\)/],
    ];
    for (const [len, expected] of doomCases) {
      cases.push([`doom1-trunc-${len}.wad`, wadBytes.subarray(0, len), expected]);
    }
    for (const [name, bytes, expected] of cases) {
      await expectInvalidWad(tmp, name, bytes, expected);
    }
  } finally {
    tmp.cleanup();
  }
});

test('zero-size lumps may carry arbitrary offsets without being rejected', async () => {
  const tmp = makeTempDir('ad-wad-zero-');
  try {
    const copy = Buffer.from(wadBytes);
    const numlumps = copy.readInt32LE(4);
    const dir = copy.readInt32LE(8);
    let patched = false;
    for (let i = 0; i < numlumps; i++) {
      if (copy.readInt32LE(dir + i * 16 + 4) === 0) {
        copy.writeInt32LE(0x70000000, dir + i * 16);
        patched = true;
        break;
      }
    }
    assert.ok(patched, 'DOOM1.WAD should contain a zero-size marker lump');
    const wad = writeTempWad(tmp, 'zero-offset.wad', copy);
    const eng = await launchEngine(['-iwad', '/zero-offset.wad'], { wad, wadPath: '/zero-offset.wad' });
    assert.equal(eng.status, STATUS.RUNNING);
    eng.tickExpectOk(5);
  } finally {
    tmp.cleanup();
  }
});

test('IWAD without an ENDOOM lump still quits with status 1', async () => {
  const tmp = makeTempDir('ad-wad-noendoom-');
  try {
    const copy = Buffer.from(wadBytes);
    const numlumps = copy.readInt32LE(4);
    const dir = copy.readInt32LE(8);
    let renamed = false;
    for (let i = 0; i < numlumps; i++) {
      const off = dir + i * 16 + 8;
      const name = copy.subarray(off, off + 8).toString('ascii').replace(/\0.*$/s, '').toUpperCase();
      if (name === 'ENDOOM') {
        copy.write('NOENDOO\0', off, 'ascii');
        renamed = true;
        break;
      }
    }
    assert.ok(renamed, 'DOOM1.WAD should contain ENDOOM');
    const wad = writeTempWad(tmp, 'no-endoom.wad', copy);
    const eng = await launchEngine(['-iwad', '/no-endoom.wad'], { wad, wadPath: '/no-endoom.wad' });
    eng.tickExpectOk(5);
    eng.tap(KEY_ESCAPE); // open menu
    eng.tap(0x71); // 'q' jumps to Quit DOOM
    eng.tap(KEY_ENTER); // confirmation message
    eng.keyOk(true, 0x79); // 'y' confirms
    const status = eng.tick();
    assert.equal(status, STATUS.QUIT, `expected quit status 1, got ${status}: ${eng.message()}`);
    assert.match(eng.message(), /quit/i);
    assert.equal(eng.M._ad_status(), STATUS.QUIT);
  } finally {
    tmp.cleanup();
  }
});
