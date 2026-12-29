import test from 'node:test'
import assert from 'node:assert/strict'
import { sampler, tone, ramp } from '../web/ascii.ts'

test('fractional cells share pixels in both axes and use the live palette', () => {
  const frame = new Uint8Array(64000)
  const palette = new Uint8Array(1024)
  frame[641] = 1
  palette.fill(240, 4, 7)
  const sample = sampler(240, 75)
  const cells = sample(frame, palette)
  assert.deepEqual([cells[0], cells[1], cells[240], cells[241]], [15, 30, 7.5, 15])
  assert.equal(sampler(160, 50)(frame, palette)[0], 30)
  palette.fill(0)
  assert.equal(sample(frame, palette)[0], 0)
})

test('black stays blank, faint details survive, white reaches the densest glyph', () => {
  assert.equal(ramp[tone(0)], ' ')
  assert.ok(tone(2) > 0)
  assert.equal(ramp[tone(255)], '@')
})
