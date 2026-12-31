import test from 'node:test'
import assert from 'node:assert/strict'
import {
  KEY_ESCAPE,
  KEY_F4,
  KEY_LEFTARROW,
  KEY_MENU_DOWN,
  STATUS,
  launchEngine,
  wadBytes,
} from './helpers.mjs'

function replaceLump(wad, name, bytes) {
  const out = Buffer.from(wad)
  const count = out.readInt32LE(4)
  const dir = out.readInt32LE(8)
  let at = -1
  for (let i = 0; i < count; i++) {
    const entry = dir + i * 16
    const lumpName = out.toString('latin1', entry + 8, entry + 16).replace(/\0.*$/, '')
    if (lumpName === name) at = entry
  }
  assert.ok(at >= 0, `missing lump ${name}`)
  const pos = out.length
  out.writeInt32LE(pos, at)
  out.writeInt32LE(bytes.length, at + 4)
  return Buffer.concat([out, bytes])
}

function dmx(format, rate, count, samples) {
  const header = Buffer.alloc(8)
  header.writeUInt16LE(format, 0)
  header.writeUInt16LE(rate, 2)
  header.writeUInt32LE(count, 4)
  return Buffer.concat([header, samples])
}

function renderPeak(eng, blocks = 8, frames = 1024) {
  let peak = 0
  for (let b = 0; b < blocks; b++) {
    for (const sample of eng.audio(frames)) {
      const value = Math.abs(sample)
      if (value > peak) peak = value
    }
  }
  return peak
}

test('menu key produces non-silent stereo PCM from the built engine', async () => {
  // -nomusic isolates SFX; music playback is covered by music.test.mjs.
  const eng = await launchEngine(['-iwad', '/doom1.wad', '-nomusic'])
  eng.tickExpectOk(5)
  assert.equal(renderPeak(eng, 2), 0, 'title is silent before any sound')
  eng.tap(KEY_ESCAPE)
  const peak = renderPeak(eng, 8)
  assert.ok(peak > 0, 'opening the menu should mix non-zero PCM')
})

async function pstopPeak(leftPresses) {
  const eng = await launchEngine(['-iwad', '/doom1.wad', '-nomusic'])
  eng.tickExpectOk(5)
  eng.tap(KEY_F4)
  for (let i = 0; i < leftPresses; i++) eng.tap(KEY_LEFTARROW)
  eng.audioReset()
  eng.tap(KEY_MENU_DOWN)
  return renderPeak(eng, 12)
}

test('in-game SFX volume setting changes PCM level and can silence it', async () => {
  const full = await pstopPeak(0)
  const half = await pstopPeak(4)
  const zero = await pstopPeak(8)
  assert.ok(full > 500, `expected audible menu sound, got ${full}`)
  assert.ok(half > 0 && half < full * 0.75, `half volume ${half} should be quieter than full ${full}`)
  assert.ok(half > full * 0.3, `half volume ${half} should remain audible next to full ${full}`)
  assert.equal(zero, 0, 'zero SFX volume should produce silence')
})

test('malformed DMX sound lumps are rejected safely', async () => {
  const valid = dmx(3, 11025, 8, Buffer.alloc(8, 255))
  const good = await launchEngine(['-iwad', '/doom1.wad', '-nomusic'], {
    wad: replaceLump(wadBytes, 'DSSWTCHN', valid),
  })
  good.tickExpectOk(5)
  good.tap(KEY_ESCAPE)
  assert.ok(renderPeak(good, 2) > 0, 'patched valid lump should play')

  const cases = [
    ['short header', Buffer.from([3, 0, 0x11])],
    ['empty lump', Buffer.alloc(0)],
    ['zero header', Buffer.alloc(8)],
    ['zero count', dmx(3, 11025, 0, Buffer.alloc(0))],
    ['non-PCM format', dmx(0, 11025, 4, Buffer.alloc(4, 255))],
    ['zero rate', dmx(3, 0, 4, Buffer.alloc(4, 255))],
    ['too slow rate', dmx(3, 999, 4, Buffer.alloc(4, 255))],
    ['too fast rate', dmx(3, 48001, 4, Buffer.alloc(4, 255))],
    ['count past lump', dmx(3, 11025, 5, Buffer.alloc(4, 255))],
    ['truncated samples', dmx(3, 11025, 100, Buffer.alloc(10, 255))],
    ['huge count', dmx(3, 11025, 0xffffffff, Buffer.alloc(4, 255))],
  ]

  for (const [name, lump] of cases) {
    const eng = await launchEngine(['-iwad', '/doom1.wad', '-nomusic'], {
      wad: replaceLump(wadBytes, 'DSSWTCHN', lump),
    })
    eng.tickExpectOk(5)
    eng.tap(KEY_ESCAPE)
    assert.equal(eng.M._ad_status(), STATUS.RUNNING, `${name}: engine should keep running`)
    assert.equal(renderPeak(eng, 8), 0, `${name}: rejected lump should stay silent`)
  }
})
