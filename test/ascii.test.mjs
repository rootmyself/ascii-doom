import test from 'node:test'
import assert from 'node:assert/strict'
import { colourSampler, composer, lift, mark, quantise, sampler, tiles, tone, ramp } from '../web/ascii.ts'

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

const pixels = 64000
const grey = new Uint8Array(1024).map((_, i) => i >> 2)
const blank = () => ({ frame: new Uint8Array(pixels), marks: new Uint8Array(pixels) })
// Fill the pixels of a cell range; at 160×50 a cell is 2×4 pixels.
function fill(buffer, value, column, row, columns = 1, rows = 1) {
  for (let y = row * 4; y < (row + rows) * 4; y++) {
    buffer.fill(value, y * 320 + column * 2, y * 320 + (column + columns) * 2)
  }
}
const compose = ({ frame, marks }, columns = 160, rows = 50) =>
  [...composer(columns, rows)(frame, grey, marks)].map(index => tiles[index])

test('unmarked cells use the plain ramp', () => {
  const scene = blank()
  scene.frame.fill(200)
  for (const tile of compose(scene)) {
    assert.deepEqual([tile.style, tile.glyph], ['scene', ramp[tone(200)]])
  }
})

test('enemies and items are denser than the scene and keep their shading', () => {
  for (const kind of [mark.enemy, mark.item]) {
    const scene = blank()
    const lights = [0, 20, 60, 120, 255]
    lights.forEach((light, i) => {
      fill(scene.frame, light, 10 + i, 10)
      fill(scene.marks, kind, 10 + i, 10)
    })
    const row = compose(scene).slice(10 * 160 + 10, 10 * 160 + 15)
    assert.ok(row.every(tile => tile.style === 'thing'))
    row.slice(0, -1).forEach((tile, i) => assert.ok(tile.level > tone(lights[i])))
    assert.ok(new Set(row.map(tile => tile.level)).size >= 4)
  }
})

test('a sliver of an enemy does not highlight the whole cell', () => {
  const scene = blank()
  scene.marks[10 * 4 * 320 + 20] = mark.enemy
  assert.equal(compose(scene)[10 * 160 + 10].style, 'scene')
})

test('keys and doors carry the letter of their colour, and nothing else does', () => {
  for (const [name, glyph] of [['red', 'R'], ['blue', 'B'], ['yellow', 'Y']]) {
    for (const kind of [mark[`${name}Key`], mark[`${name}Door`]]) {
      for (const [columns, rows] of [[80, 25], [160, 50], [320, 100]]) {
        const scene = blank()
        fill(scene.marks, kind, 40, 20, 8, 8)
        const drawn = compose(scene, columns, rows)
        const cells = drawn.flatMap((tile, i) => tile.style === 'letter' ? [i] : [])
        assert.ok(cells.length > 0, `${name} at ${columns}`)
        for (const i of cells) {
          assert.equal(drawn[i].glyph, glyph)
          const x = i % columns * 160 / columns, y = Math.floor(i / columns) * 50 / rows
          assert.ok(x >= 40 && x < 48 && y >= 20 && y < 28, `letter outside at ${x},${y}`)
        }
      }
    }
  }
  const scene = blank()
  fill(scene.marks, mark.enemy, 10, 10, 8, 8)
  fill(scene.marks, mark.item, 30, 10, 8, 8)
  fill(scene.marks, mark.vertical, 60, 10, 1, 8)
  assert.ok(compose(scene).every(tile => tile.style !== 'letter'))
})

test('a letter spanning several cells is complete', () => {
  const scene = blank()
  fill(scene.marks, mark.redKey, 40, 20, 8, 8)
  const drawn = compose(scene)
  const start = drawn.findIndex(tile => tile.style === 'letter')
  assert.equal(drawn[start].scale, 2)
  assert.deepEqual([0, 1, 160, 161].map(n => [drawn[start + n].x, drawn[start + n].y]),
    [[0, 0], [1, 0], [0, 1], [1, 1]])
})

test('letters stay sparse on a large door', () => {
  const scene = blank()
  fill(scene.marks, mark.blueDoor, 40, 10, 60, 30)
  const count = compose(scene).filter(tile => tile.style === 'letter').length
  assert.ok(count >= 16 && count < 60 * 30 / 8, `${count} letter cells`)
})

test('each outline direction has its line character', () => {
  const scene = blank()
  for (let y = 0; y < 200; y++) scene.marks[y * 320 + 100] = mark.vertical
  const upright = compose(scene)
  assert.ok(upright.every((tile, i) => i % 160 === 50 ? tile.glyph === '|' && tile.style === 'line' : tile.style === 'scene'))
  // A one pixel line across pixel row `at` of the tenth cell row (rows 40-43).
  for (const [edge, at, glyph] of [
    [mark.flat, 40, '-'], [mark.bottom, 43, '_'], [mark.rising, 41, '/'], [mark.falling, 41, '\\'],
  ]) {
    const scene = blank()
    scene.marks.fill(edge, at * 320, (at + 1) * 320)
    assert.ok(compose(scene).slice(1600, 1760).every(tile => tile.style === 'line' && tile.glyph === glyph), glyph)
  }
})

test('a thing in front of an outline wins', () => {
  const scene = blank()
  fill(scene.marks, mark.flat, 0, 10, 160, 1)
  fill(scene.marks, mark.enemy, 50, 10, 4, 1)
  const drawn = compose(scene)
  assert.equal(drawn[10 * 160 + 51].style, 'thing')
  assert.equal(drawn[10 * 160 + 60].style, 'line')
})

test('dense grids keep letters, things and outlines inside source pixels', () => {
  for (const [columns, rows] of [[320, 150], [320, 200]]) {
    const scene = blank()
    // An 8×8 pixel key silhouette.
    for (let y = 20; y < 28; y++) scene.marks.fill(mark.redKey, y * 320 + 40, y * 320 + 48)
    const drawn = compose(scene, columns, rows)
    const letters = drawn.flatMap((tile, i) => tile.style === 'letter' ? [i] : [])
    assert.ok(letters.length > 0, `letter at ${columns}×${rows}`)
    for (const i of letters) {
      const x = i % columns * 320 / columns, y = Math.floor(i / columns) * 200 / rows
      assert.equal(drawn[i].glyph, 'R')
      assert.equal(drawn[i].scale, 4)
      assert.ok(x >= 40 && x < 48 && y >= 20 && y < 28, `letter outside at ${x},${y}`)
    }

    const thing = blank()
    thing.marks[100 * 320 + 200] = mark.enemy
    const cell = Math.floor(100 * rows / 200) * columns + 200
    assert.equal(compose(thing, columns, rows)[cell].style, 'thing')

    const upright = blank()
    for (let y = 0; y < 200; y++) upright.marks[y * 320 + 100] = mark.vertical
    const vertical = compose(upright, columns, rows)
    assert.ok(vertical.every((tile, i) => i % columns === 100 ?
      tile.style === 'line' && tile.glyph === '|' : tile.style === 'scene'))

    const flat = blank()
    flat.marks.fill(mark.flat, 100 * 320, 101 * 320)
    const across = compose(flat, columns, rows)
    const row = Math.floor(100 * rows / 200)
    assert.ok(across.slice(row * columns, (row + 1) * columns).every(tile =>
      tile.style === 'line' && tile.glyph === '-'))
  }
})

test('dense grids keep items, other colour letters, doors and sloped/bottom outlines', () => {
  for (const [columns, rows] of [[320, 150], [320, 200]]) {
    for (const kind of [mark.enemy, mark.item]) {
      const thing = blank()
      thing.marks[100 * 320 + 200] = kind
      const cell = Math.floor(100 * rows / 200) * columns + 200
      assert.equal(compose(thing, columns, rows)[cell].style, 'thing')
    }

    for (const [name, glyph] of [['blue', 'B'], ['yellow', 'Y']]) {
      for (const kind of [mark[`${name}Key`], mark[`${name}Door`]]) {
        const scene = blank()
        for (let y = 20; y < 28; y++) scene.marks.fill(kind, y * 320 + 40, y * 320 + 48)
        const drawn = compose(scene, columns, rows)
        const letters = drawn.flatMap((tile, i) => tile.style === 'letter' ? [i] : [])
        assert.ok(letters.length > 0, `${name} at ${columns}×${rows}`)
        for (const i of letters) {
          assert.equal(drawn[i].glyph, glyph)
          assert.equal(drawn[i].scale, 4)
          const x = i % columns * 320 / columns, y = Math.floor(i / columns) * 200 / rows
          assert.ok(x >= 40 && x < 48 && y >= 20 && y < 28, `letter outside at ${x},${y}`)
        }
      }
    }

    for (const [edge, at, glyph] of [
      [mark.rising, 100, '/'],
      [mark.falling, 100, '\\'],
      [mark.bottom, 199, rows === 200 ? '-' : '_'],
    ]) {
      const scene = blank()
      scene.marks.fill(edge, at * 320, (at + 1) * 320)
      const row = Math.floor(at * rows / 200)
      const drawn = compose(scene, columns, rows)
      assert.ok(drawn.slice(row * columns, (row + 1) * columns).every(tile =>
        tile.style === 'line' && tile.glyph === glyph), `${glyph} at row ${row} of ${columns}×${rows}`)
    }
  }
})

test('dark colours are lifted while keeping hue, saturation and grey', () => {
  const [r, g, b] = lift(64, 0, 0)
  assert.ok(r > 64)
  assert.equal(Math.max(r, g, b), r)
  assert.deepEqual([g, b], [0, 0])
  const grey = lift(40, 40, 40)
  assert.ok(grey[0] > 40)
  assert.equal(new Set(grey).size, 1)
  assert.deepEqual(lift(200, 100, 50), [200, 100, 50])
  assert.deepEqual(lift(0, 0, 0), [0, 0, 0])
})

test('cells take the area-weighted palette colour from the live frame', () => {
  const frame = new Uint8Array(64000)
  const palette = new Uint8Array(1024)
  palette.set([255, 0, 0], 4)
  palette.set([0, 0, 255], 8)
  // At 160×50 a cell is 2×4 pixels; make its left half red and right half blue.
  for (let y = 0; y < 4; y++) {
    frame.fill(1, y * 320, y * 320 + 1)
    frame.fill(2, y * 320 + 1, y * 320 + 2)
  }
  const cells = colourSampler(160, 50)(frame, palette)
  assert.deepEqual([...cells.slice(0, 3)], lift(127.5, 0, 127.5))
  assert.ok(cells[0] > 100 && cells[2] > 100 && cells[1] === 0)
  palette.set([0, 255, 0], 4)
  const changed = colourSampler(160, 50)(frame, palette)
  assert.ok(changed[1] > 100 && changed[0] === 0)
  assert.deepEqual([...changed.slice(3, 6)], [0, 0, 0])
})

test('colour quantisation limits cached strips', () => {
  assert.deepEqual([0, 7, 8, 17, 240, 255].map(quantise), [0, 0, 16, 16, 240, 255])
  assert.ok(new Set(Array.from({ length: 256 }, (_, i) => quantise(i))).size <= 17)
})
