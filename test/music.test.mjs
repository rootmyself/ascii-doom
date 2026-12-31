import test from 'node:test'
import assert from 'node:assert/strict'
import {
  GS_DEMOSCREEN,
  GS_LEVEL,
  KEY_ENTER,
  KEY_ESCAPE,
  KEY_F4,
  KEY_LEFTARROW,
  KEY_MENU_DOWN,
  STATUS,
  launchEngine,
  wadBytes,
} from './helpers.mjs'

// Doom key codes not exported by helpers.mjs.
const KEY_RIGHTARROW = 0xae
const KEY_PAUSE = 0xff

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

function removeLump(wad, name) {
  const out = Buffer.from(wad)
  const count = out.readInt32LE(4)
  const dir = out.readInt32LE(8)
  let found = false
  for (let i = 0; i < count; i++) {
    const entry = dir + i * 16
    const lumpName = out.toString('latin1', entry + 8, entry + 16).replace(/\0.*$/, '')
    if (lumpName !== name) continue
    out.fill(0, entry + 8, entry + 16)
    out.write('NOMUSIC', entry + 8, 'latin1')
    found = true
  }
  assert.ok(found, `missing lump ${name}`)
  return out
}

function lumpBytes(wad, name) {
  const count = wad.readInt32LE(4)
  const dir = wad.readInt32LE(8)
  let found
  for (let i = 0; i < count; i++) {
    const entry = dir + i * 16
    const lumpName = wad.toString('latin1', entry + 8, entry + 16).replace(/\0.*$/, '')
    if (lumpName === name) found = wad.subarray(wad.readInt32LE(entry), wad.readInt32LE(entry) + wad.readInt32LE(entry + 4))
  }
  assert.ok(found, `missing lump ${name}`)
  return found
}

function vlq(value) {
  const bytes = [value & 0x7f]
  for (let n = value >> 7; n > 0; n >>= 7) bytes.unshift((n & 0x7f) | 0x80)
  return bytes
}

// Minimal type-0 single-track MIDI file with 70 ticks per quarter note.
function midi(track, { division = 70, tracks = 1 } = {}) {
  return Buffer.from([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0,
    (tracks >> 8) & 255, tracks & 255,
    (division >> 8) & 255, division & 255,
    0x4d, 0x54, 0x72, 0x6b,
    (track.length >>> 24) & 255, (track.length >>> 16) & 255,
    (track.length >>> 8) & 255, track.length & 255,
    ...track,
  ])
}

const SILENT_MIDI = midi([0x00, 0xff, 0x2f, 0x00])
const NOTE_MIDI = midi([
  0x00, 0xc0, 0x00,
  0x00, 0x90, 0x3c, 0x64,
  ...vlq(140), 0x80, 0x3c, 0x00,
  ...vlq(140), 0xff, 0x2f, 0x00,
])

function peak(pcm) {
  let max = 0
  for (const sample of pcm) {
    const value = Math.abs(sample)
    if (value > max) max = value
  }
  return max
}

function renderPeaks(eng, blocks, frames = 1024) {
  const peaks = []
  for (let b = 0; b < blocks; b++) peaks.push(peak(eng.audio(frames)))
  return peaks
}

function maxPeak(eng, blocks) {
  return Math.max(...renderPeaks(eng, blocks))
}

async function startLevel(args, wad) {
  const eng = await launchEngine(args, wad ? { wad } : {})
  while (eng.state().wipe) eng.tickExpectOk()
  assert.equal(eng.state().gamestate, GS_LEVEL)
  eng.audioReset()
  return eng
}

test('title music renders non-zero stereo PCM with doom1.wad and no SFX', async () => {
  const eng = await launchEngine(['-iwad', '/doom1.wad'])
  eng.tickExpectOk(5)
  assert.equal(eng.state().gamestate, GS_DEMOSCREEN)
  eng.audioReset()
  let left = 0
  let right = 0
  for (let b = 0; b < 16; b++) {
    const pcm = eng.audio(1024)
    for (let i = 0; i < pcm.length; i += 2) {
      left = Math.max(left, Math.abs(pcm[i]))
      right = Math.max(right, Math.abs(pcm[i + 1]))
    }
  }
  assert.ok(left > 200 && right > 200, `expected stereo OPL music, got left ${left}, right ${right}`)
  assert.equal(eng.M._ad_status(), STATUS.RUNNING)
})

test('music volume 0 yields exact silence and raising it restores sound', async () => {
  const eng = await launchEngine(['-iwad', '/doom1.wad'])
  eng.tickExpectOk(5)
  eng.tap(KEY_F4)
  eng.tap(KEY_MENU_DOWN)
  for (let i = 0; i < 8; i++) eng.tap(KEY_LEFTARROW)
  eng.audioReset()
  assert.equal(maxPeak(eng, 24), 0, 'music volume 0 should be completely silent')
  assert.equal(eng.M._ad_status(), STATUS.RUNNING)

  for (let i = 0; i < 8; i++) eng.tap(KEY_RIGHTARROW)
  eng.audioReset()
  assert.ok(maxPeak(eng, 16) > 500, 'raising music volume should restore audible PCM')
})

test('paused level music is silent and resumes after unpause', async () => {
  const eng = await startLevel(['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3'])
  assert.ok(maxPeak(eng, 8) > 500, 'level music should start audible')

  eng.tap(KEY_PAUSE)
  eng.audioReset()
  assert.equal(maxPeak(eng, 16), 0, 'paused music should be silent')
  eng.tickExpectOk(2)
  assert.equal(eng.M._ad_status(), STATUS.RUNNING)

  eng.tap(KEY_PAUSE)
  eng.audioReset()
  assert.ok(maxPeak(eng, 80) > 200, 'music should resume after unpausing')
})

test('looping continues past song end while non-looping title music ends', async () => {
  const introa = lumpBytes(wadBytes, 'D_INTROA')
  const wad = replaceLump(wadBytes, 'D_E1M1', introa)
  const looped = await startLevel(['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3'], wad)
  const loopPeaks = renderPeaks(looped, 400)
  const loopLate = Math.max(...loopPeaks.slice(330, 400))
  assert.ok(loopLate > 1000, `looping song should restart after its end, late peak ${loopLate}`)

  // The title uses S_StartMusic (looping = false) with the same D_INTROA song.
  const title = await launchEngine(['-iwad', '/doom1.wad'])
  title.tickExpectOk(5)
  title.audioReset()
  const titlePeaks = renderPeaks(title, 400)
  const titleLate = Math.max(...titlePeaks.slice(330, 400))
  assert.ok(titleLate < 300, `non-looping song should decay after its end, late peak ${titleLate}`)
  assert.ok(loopLate > titleLate * 4, `loop tail ${loopLate} should exceed non-loop tail ${titleLate}`)
})

test('song change works from title to level and across level music lumps', async () => {
  // Title song is silent; starting a new game must switch to E1M1 music.
  const silentTitleWad = replaceLump(wadBytes, 'D_INTROA', SILENT_MIDI)
  const eng = await launchEngine(['-iwad', '/doom1.wad'], { wad: silentTitleWad })
  eng.tickExpectOk(5)
  eng.audioReset()
  assert.equal(maxPeak(eng, 8), 0, 'silent title song should produce silence')
  eng.tap(KEY_ESCAPE)
  for (let i = 0; i < 4 && eng.state().gamestate !== GS_LEVEL; i++) eng.tap(KEY_ENTER)
  assert.equal(eng.state().gamestate, GS_LEVEL, 'menu navigation did not start a game')
  while (eng.state().wipe) eng.tickExpectOk()
  eng.audioReset()
  assert.ok(maxPeak(eng, 16) > 500, 'starting E1M1 should play its music')

  // IDMUS12 switches E1M1 to the malformed D_E1M2, which must stay silent safely.
  const badNext = replaceLump(wadBytes, 'D_E1M2', Buffer.from('not a valid song'))
  const level = await startLevel(['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3'], badNext)
  assert.ok(maxPeak(level, 8) > 500, 'E1M1 music should play before the switch')
  for (const ch of 'idmus12') level.tap(ch.charCodeAt(0))
  level.audioReset()
  assert.equal(maxPeak(level, 16), 0, 'switching to a malformed song should stop the old music')
  assert.equal(level.M._ad_status(), STATUS.RUNNING)
})

test('missing or malformed GENMIDI disables music safely', async () => {
  const fullSize = 8 + 175 * 36 + 175 * 32
  const cases = [
    ['missing GENMIDI', removeLump(wadBytes, 'GENMIDI')],
    ['empty GENMIDI', replaceLump(wadBytes, 'GENMIDI', Buffer.alloc(0))],
    ['short GENMIDI', replaceLump(wadBytes, 'GENMIDI', Buffer.alloc(10))],
    ['bad GENMIDI header', replaceLump(wadBytes, 'GENMIDI', Buffer.concat([Buffer.from('BADHDR!!'), Buffer.alloc(fullSize - 8)]))],
  ]
  for (const [name, wad] of cases) {
    const eng = await startLevel(['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3'], wad)
    assert.equal(maxPeak(eng, 16), 0, `${name}: music should be disabled`)
    assert.equal(eng.M._ad_status(), STATUS.RUNNING, `${name}: engine should keep running`)
    eng.tap(KEY_ESCAPE)
    assert.equal(eng.state().menuactive, 1, `${name}: menu should still work`)
  }
})

test('malformed and missing music lumps disable only that song safely', async () => {
  const mus = lumpBytes(wadBytes, 'D_INTROA')
  const badStart = Buffer.from(mus)
  badStart.writeUInt16LE(0xffff, 6)
  const zeroStart = Buffer.from(mus)
  zeroStart.writeUInt16LE(0, 6)
  const badMagic = Buffer.from(mus)
  badMagic.write('NUS\x1a', 0, 'latin1')
  const hugeTracks = Buffer.from(SILENT_MIDI)
  hugeTracks.writeUInt16BE(0xffff, 10)
  const zeroDivision = Buffer.from(SILENT_MIDI)
  zeroDivision.writeUInt16BE(0, 12)
  const badParam = midi([0x00, 0xc0, 0xff, 0x00, 0xff, 0x2f, 0x00])
  const hugeSysex = midi([0x00, 0xf0, 0x7f, 0x7f, 0x7f, 0xff, 0x2f, 0x00])
  const noEnd = midi([0x00, 0x90, 0x3c, 0x64])
  const badTrackSize = Buffer.from(SILENT_MIDI)
  badTrackSize.writeUInt32BE(0x1000, 18)
  const cases = [
    ['missing D_INTROA', removeLump(wadBytes, 'D_INTROA')],
    ['empty lump', replaceLump(wadBytes, 'D_INTROA', Buffer.alloc(0))],
    ['garbage lump', replaceLump(wadBytes, 'D_INTROA', Buffer.from('hello world garbage data'))],
    ['truncated MUS', replaceLump(wadBytes, 'D_INTROA', mus.subarray(0, 60))],
    ['MUS scorestart past end', replaceLump(wadBytes, 'D_INTROA', badStart)],
    ['MUS scorestart 0', replaceLump(wadBytes, 'D_INTROA', zeroStart)],
    ['MUS bad magic', replaceLump(wadBytes, 'D_INTROA', badMagic)],
    ['truncated MIDI header', replaceLump(wadBytes, 'D_INTROA', Buffer.from('MThd\x00\x00\x00\x06\x00\x00\x00\x01\x00\x46'))],
    ['MIDI division 0', replaceLump(wadBytes, 'D_INTROA', zeroDivision)],
    ['MIDI huge track count', replaceLump(wadBytes, 'D_INTROA', hugeTracks)],
    ['MIDI truncated track', replaceLump(wadBytes, 'D_INTROA', SILENT_MIDI.subarray(0, 20))],
    ['MIDI track past end', replaceLump(wadBytes, 'D_INTROA', badTrackSize)],
    ['MIDI bad parameter', replaceLump(wadBytes, 'D_INTROA', badParam)],
    ['MIDI huge sysex', replaceLump(wadBytes, 'D_INTROA', hugeSysex)],
    ['MIDI without end-of-track', replaceLump(wadBytes, 'D_INTROA', noEnd)],
  ]
  for (const [name, wad] of cases) {
    const eng = await launchEngine(['-iwad', '/doom1.wad'], { wad })
    eng.tickExpectOk(5)
    eng.audioReset()
    assert.equal(maxPeak(eng, 16), 0, `${name}: title music should stay silent`)
    assert.equal(eng.M._ad_status(), STATUS.RUNNING, `${name}: engine should keep running`)
    eng.tap(KEY_ESCAPE)
    assert.equal(eng.state().menuactive, 1, `${name}: menu should still work`)
  }

  // A missing level music lump must not abort map load.
  const noLevelMusic = await startLevel(['-iwad', '/doom1.wad', '-warp', '1', '1', '-skill', '3'], removeLump(wadBytes, 'D_E1M1'))
  assert.equal(maxPeak(noLevelMusic, 16), 0, 'missing D_E1M1 should stay silent')
  assert.equal(noLevelMusic.M._ad_status(), STATUS.RUNNING)
})

test('valid MIDI music lumps play through the OPL player', async () => {
  const wad = replaceLump(wadBytes, 'D_INTROA', NOTE_MIDI)
  const eng = await launchEngine(['-iwad', '/doom1.wad'], { wad })
  eng.tickExpectOk(5)
  eng.audioReset()
  assert.ok(maxPeak(eng, 16) > 200, 'valid MIDI note should render non-zero PCM')
  assert.equal(eng.M._ad_status(), STATUS.RUNNING)
})
