import { grids } from '../web/session.ts'
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { renderer } from '../web/render.ts'
import { mark, tiles } from '../web/ascii.ts'
import { fakeWebGL2 } from './webgl-mock.mjs'

const glyphCount = tiles.filter(tile => tile.style !== 'letter').length
const letterStart = tiles.findIndex(tile => tile.style === 'letter')
const letterCount = tiles.length - glyphCount

const oldDocument = globalThis.document
const oldDpr = globalThis.devicePixelRatio
globalThis.devicePixelRatio = 1
let created = []
globalThis.document = {
  createElement(tag) {
    assert.equal(tag, 'canvas')
    const canvas = stripCanvas()
    created.push(canvas)
    return canvas
  },
}
after(() => {
  if (oldDocument === undefined) delete globalThis.document
  else globalThis.document = oldDocument
  if (oldDpr === undefined) delete globalThis.devicePixelRatio
  else globalThis.devicePixelRatio = oldDpr
})

function stripCanvas() {
  const calls = [], stack = []
  const ctx = {
    fillStyle: '#000', globalAlpha: 1, font: '', textAlign: 'start', textBaseline: 'alphabetic',
    imageSmoothingEnabled: true, globalCompositeOperation: 'source-over',
    save() { stack.push({ fillStyle: this.fillStyle, globalAlpha: this.globalAlpha, font: this.font }) },
    restore() { Object.assign(this, stack.pop() ?? {}) },
    beginPath() {}, rect() {}, clip() {},
    fillRect(x, y, w, h) { calls.push({ op: 'fillRect', x, y, w, h, fillStyle: this.fillStyle }) },
    fillText(text, x, y, max) { calls.push({ op: 'fillText', text, x, y, max, fillStyle: this.fillStyle }) },
    drawImage(...args) { calls.push({ op: 'drawImage', image: args[0], args }) },
  }
  return {
    width: 0, height: 0, calls,
    getContext(type) { assert.equal(type, '2d'); return ctx },
  }
}

function screenCanvas(view = { width: 0, height: 0 }, gl) {
  return {
    width: 0, height: 0, style: {}, view,
    parentElement: { getBoundingClientRect: () => ({ left: 0, top: 0, ...view }) },
    getContext(type) { assert.equal(type, 'webgl2'); return gl },
  }
}

const blank = () => ({
  frame: new Uint8Array(64000), palette: new Uint8Array(1024), marks: new Uint8Array(64000),
})

function fillCell(frame, value, col, row, columns = 80, rows = 25) {
  const x0 = Math.floor(col * 320 / columns), x1 = Math.floor((col + 1) * 320 / columns)
  const y0 = Math.floor(row * 200 / rows), y1 = Math.floor((row + 1) * 200 / rows)
  for (let y = y0; y < y1; y++) frame.fill(value, y * 320 + x0, y * 320 + x1)
}

test('original tile atlas uses fixed R/B/Y backgrounds and white B glyph', () => {
  created = []
  const { gl, record } = fakeWebGL2()
  const canvas = screenCanvas({ width: 320, height: 250 }, gl)
  const draw = renderer(canvas, 80, 25, '#f3f3f3', true)
  const { frame, palette, marks } = blank()
  frame.fill(1)
  palette.set([255, 255, 255], 4)
  draw(frame, palette, marks)

  const mask = created.find(strip => strip.width === 4 * glyphCount)
  const letterStrip = created.find(strip => strip.width === 4 * letterCount)
  const atlas = record.atlases[0]
  assert.ok(mask)
  assert.ok(letterStrip)
  assert.equal(atlas.width, 4 * tiles.length)
  assert.equal(record.uniforms.uOriginal, 1)
  assert.ok(atlas.calls.some(call => call.op === 'drawImage' && call.image === mask && call.args[1] === 0))
  assert.ok(atlas.calls.some(call => call.op === 'drawImage' && call.image === letterStrip &&
    call.args[1] === 4 * letterStart))

  const fills = letterStrip.calls.filter(call => call.op === 'fillRect')
  for (const colour of ['#ff0000', '#0000ff', '#ffff00'])
    assert.ok(fills.some(call => call.fillStyle === colour), colour)

  const texts = letterStrip.calls.filter(call => call.op === 'fillText')
  for (const [glyph, ink] of [['R', '#000'], ['B', '#fff'], ['Y', '#000']]) {
    const hits = texts.filter(call => call.text === glyph)
    assert.ok(hits.length > 0, glyph)
    assert.ok(hits.every(call => call.fillStyle === ink), glyph)
  }
})

test('size change rebuilds the atlas and uploads every cell even when unchanged', () => {
  created = []
  const { gl, record } = fakeWebGL2()
  const view = { width: 320, height: 250 }
  const canvas = screenCanvas(view, gl)
  const draw = renderer(canvas, 80, 25, '#f3f3f3', true)
  const { frame, palette, marks } = blank()
  frame.fill(1)
  palette.set([255, 255, 255], 4)
  draw(frame, palette, marks)
  const total = 80 * 25
  assert.deepEqual([canvas.width, canvas.height], [320, 250])
  assert.equal(record.draws.length, 1)
  assert.equal(record.draws[0].instances, total)
  assert.equal(record.atlases.length, 1)
  assert.equal(record.uploads.length, 1)

  record.draws.length = 0
  draw(frame, palette, marks)
  assert.equal(record.uploads.length, 1)
  assert.equal(record.draws.length, 1)
  assert.equal(record.atlases.length, 1)

  const before = created.length
  view.width = 640
  view.height = 475
  record.draws.length = 0
  draw(frame, palette, marks)
  assert.deepEqual([canvas.width, canvas.height], [640, 475])
  assert.deepEqual(record.viewports.at(-1), [0, 0, 640, 475])
  assert.equal(record.atlases.length, 2)
  assert.equal(record.atlases[1].width, 8 * tiles.length)
  assert.equal(record.atlases[1].height, 19)
  assert.equal(record.draws.length, 1)
  assert.equal(record.draws[0].instances, total)
  assert.equal(record.uploads.length, 2)
  const rebuilt = created.slice(before)
  assert.ok(rebuilt.some(strip => strip.width === 8 * letterCount))
  assert.ok(rebuilt.some(strip => strip.width === 8 * glyphCount))
  assert.ok(rebuilt.some(strip => strip.width === 8 * tiles.length))
})

test('monochrome path builds one hue atlas and uploads only changed cells', () => {
  created = []
  const { gl, record } = fakeWebGL2()
  const canvas = screenCanvas({ width: 320, height: 250 }, gl)
  const hue = '#73ff91'
  const draw = renderer(canvas, 80, 25, hue, false)
  const { frame, palette, marks } = blank()
  frame.fill(1)
  palette.set([255, 0, 0], 4)
  draw(frame, palette, marks)
  assert.equal(created.length, 1)
  const strip = created[0]
  assert.equal(strip.width, 4 * tiles.length)
  assert.equal(record.atlases.length, 1)
  assert.equal(record.atlases[0], strip)
  assert.equal(record.uniforms.uOriginal, 0)
  const texts = strip.calls.filter(call => call.op === 'fillText')
  assert.ok(texts.some(call => call.fillStyle === hue))
  assert.equal(record.draws.length, 1)
  assert.equal(record.draws[0].instances, 80 * 25)
  const cells = record.uploads[0]
  for (let i = 0; i < 80 * 25; i++) {
    assert.ok(cells[i * 2] < tiles.length)
    assert.equal(cells[i * 2 + 1], 0)
  }
  record.draws.length = 0
  draw(frame, palette, marks)
  assert.equal(record.uploads.length, 1)
  assert.equal(record.draws.length, 1)
})

test('repeated renderer creation keeps one live set of GPU objects', () => {
  const { gl, live } = fakeWebGL2()
  const canvas = screenCanvas({ width: 320, height: 250 }, gl)
  for (const [columns, rows, hue, original] of [
    [80, 25, '#73ff91', false],
    [240, 75, '#f3f3f3', true],
    [320, 200, '#ffbe53', false],
    [160, 50, '#f3f3f3', true],
  ]) {
    renderer(canvas, columns, rows, hue, original)
    assert.deepEqual(gl.liveCounts(), { program: 1, buffer: 1, vao: 1, texture: 1 })
    assert.equal(live.shader.size, 0)
  }
})

test('failed renderer creation releases partially created GPU objects', () => {
  const { gl, live } = fakeWebGL2()
  const canvas = screenCanvas({ width: 320, height: 250 }, gl)
  renderer(canvas, 80, 25, '#fff')
  assert.deepEqual(gl.liveCounts(), { program: 1, buffer: 1, vao: 1, texture: 1 })

  gl.failTextureOnce = true
  assert.throws(() => renderer(canvas, 80, 25, '#fff'), /WebGL2/)
  assert.deepEqual(gl.liveCounts(), { program: 0, buffer: 0, vao: 0, texture: 0 })
  assert.equal(live.shader.size, 0)

  gl.failLinkOnce = true
  assert.throws(() => renderer(canvas, 80, 25, '#fff'), /WebGL2/)
  assert.deepEqual(gl.liveCounts(), { program: 0, buffer: 0, vao: 0, texture: 0 })
  assert.equal(live.shader.size, 0)
})

test('renderer throws without WebGL2 and ignores frames after context loss', () => {
  const unavailable = screenCanvas({ width: 320, height: 250 }, null)
  assert.throws(() => renderer(unavailable, 80, 25, '#fff'), error => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /WebGL2/)
    assert.match(error.message, /사용할 수 없습니다/)
    return true
  })

  const { gl, record } = fakeWebGL2()
  const draw = renderer(screenCanvas({ width: 320, height: 250 }, gl), 80, 25, '#fff')
  const { frame, palette, marks } = blank()
  record.lost = true
  draw(frame, palette, marks)
  assert.equal(record.draws.length, 0)
  assert.equal(record.uploads.length, 0)
  assert.equal(record.atlases.length, 0)
})

test('original colours follow lift and quantise per cell and letter cells skip tint', () => {
  created = []
  const { gl, record } = fakeWebGL2()
  const canvas = screenCanvas({ width: 320, height: 250 }, gl)
  const draw = renderer(canvas, 80, 25, '#f3f3f3', true)
  const { frame, palette, marks } = blank()
  palette.set([255, 0, 0], 4)
  palette.set([0, 255, 0], 8)
  palette.set([0, 0, 255], 12)
  palette.set([100, 0, 0], 16)
  frame.fill(1)
  fillCell(frame, 2, 0, 0)
  fillCell(frame, 3, 1, 0)
  fillCell(frame, 4, 3, 0)
  fillBlock(marks, mark.redKey, 5, 4, 6, 6)
  fillBlock(marks, mark.blueKey, 30, 4, 6, 6)
  fillBlock(marks, mark.yellowKey, 55, 4, 6, 6)
  draw(frame, palette, marks)

  const cells = record.uploads.at(-1)
  const cell = (col, row) => (row * 80 + col) * 2
  assert.equal(cells[cell(0, 0) + 1], 0x00ff00)
  assert.equal(cells[cell(1, 0) + 1], 0x0000ff)
  assert.equal(cells[cell(2, 0) + 1], 0xff0000)
  assert.equal(cells[cell(3, 0) + 1], 0xa00000)
  assert.ok(cells[cell(0, 0)] > 0 && cells[cell(0, 0)] < letterStart)

  const glyphs = new Set()
  for (let i = 0; i < 80 * 25; i++) {
    const tile = cells[i * 2]
    if (tile < letterStart) continue
    assert.equal(cells[i * 2 + 1], 0)
    glyphs.add(tiles[tile].glyph)
  }
  assert.deepEqual([...glyphs].sort(), ['B', 'R', 'Y'])
})

function fillBlock(buffer, value, col, row, width, height, columns = 80, rows = 25) {
  for (let r = row; r < row + height; r++)
    for (let c = col; c < col + width; c++) fillCell(buffer, value, c, r, columns, rows)
}

function letterScene() {
  const { frame, palette, marks } = blank()
  frame.fill(1)
  palette.set([255, 255, 255], 4)
  fillBlock(marks, mark.redKey, 5, 4, 6, 6)
  fillBlock(marks, mark.blueKey, 30, 4, 6, 6)
  fillBlock(marks, mark.yellowKey, 55, 4, 6, 6)
  return { frame, palette, marks }
}

test('cell letter tile indices match the slots painted by each atlas layout', () => {
  const w = 4
  for (const original of [false, true]) {
    created = []
    const { gl, record } = fakeWebGL2()
    const canvas = screenCanvas({ width: 320, height: 250 }, gl)
    const hue = '#73ff91'
    const draw = renderer(canvas, 80, 25, hue, original)
    const { frame, palette, marks } = letterScene()
    draw(frame, palette, marks)

    const strip = original ? created.find(canvas => canvas.width === w * letterCount) : created[0]
    assert.ok(strip, original ? 'letter strip' : 'mono strip')
    if (!original) assert.equal(created.length, 1)

    const cells = record.uploads.at(-1)
    const seen = new Set()
    for (let i = 0; i < 80 * 25; i++) {
      const tile = cells[i * 2]
      if (tile < letterStart) continue
      assert.ok(tile < tiles.length)
      const slot = original ? tile - letterStart : tile
      const glyph = tiles[tile].glyph
      assert.ok(glyph === 'R' || glyph === 'B' || glyph === 'Y', `slot ${slot} painted ${glyph}`)
      seen.add(glyph)
      const texts = strip.calls.filter(c => c.op === 'fillText' && c.x >= slot * w && c.x < (slot + 1) * w)
      assert.equal(texts.length, 1, `one glyph at slot ${slot}`)
      assert.equal(texts[0].text, glyph)
      const background = original ? { R: '#ff0000', B: '#0000ff', Y: '#ffff00' }[glyph] : hue
      assert.ok(strip.calls.some(c => c.op === 'fillRect' && c.x === slot * w && c.fillStyle === background))
    }
    assert.deepEqual([...seen].sort(), ['B', 'R', 'Y'])
  }
})

test('every grid uses uniform integer tiles at the largest acceptable aspect fit', () => {
  const { frame, palette, marks } = blank()
  frame.fill(1)
  palette.set([255, 255, 255], 4)
  try {
    for (const [width, height] of [[1906, 1430], [1440, 1080], [366, 292]]) {
      const { gl, record } = fakeWebGL2()
      const canvas = screenCanvas({ width, height }, gl)
      for (const dpr of [1, 2]) {
        globalThis.devicePixelRatio = dpr
        for (const [columns, rows] of grids) {
          record.draws.length = 0
          record.atlases.length = 0
          renderer(canvas, columns, rows, '#fff')(frame, palette, marks)
          assert.equal(record.draws.length, 1)
          assert.equal(record.draws[0].instances, columns * rows)
          const w = canvas.width / columns, h = canvas.height / rows
          assert.ok(Number.isInteger(w) && Number.isInteger(h))
          const atlas = record.atlases.at(-1)
          assert.equal(record.atlases.length, 1)
          assert.equal(atlas.width, tiles.length * w)
          assert.equal(atlas.height, h)
          assert.ok(canvas.width <= width * dpr && canvas.height <= height * dpr)
          assert.equal(parseFloat(canvas.style.width) * dpr, canvas.width)
          assert.equal(parseFloat(canvas.style.height) * dpr, canvas.height)
          const error = (x, y) => Math.abs(3 * columns * x - 4 * rows * y) / (4 * rows * y)
          for (let x = 1; x * columns <= width * dpr; x++) {
            for (let y = 1; y * rows <= height * dpr; y++) {
              if (error(x, y) <= .05) assert.ok(error(w, h) <= .05 && w * h >= x * y)
              else if (error(w, h) > .05) assert.ok(error(w, h) < error(x, y) ||
                (error(w, h) === error(x, y) && w * h >= x * y))
            }
          }
        }
      }
    }
  } finally {
    globalThis.devicePixelRatio = 1
  }
})

test('shrinking below one pixel per cell keeps a scaled fit and growing restores integer cells', () => {
  const view = { width: 1600, height: 1200 }
  const { gl } = fakeWebGL2()
  const canvas = screenCanvas(view, gl)
  const draw = renderer(canvas, 320, 200, '#fff')
  const { frame, palette, marks } = blank()
  for (const [width, height, expectedW, expectedH] of [
    [1600, 1200, 1600, 1200], [240, 300, 240, 180], [400, 150, 200, 150],
    [960, 800, 960, 800], [1600, 1200, 1600, 1200],
  ]) {
    Object.assign(view, { width, height })
    draw(frame, palette, marks)
    assert.deepEqual([canvas.width, canvas.height], [expectedW, expectedH])
    assert.ok(parseFloat(canvas.style.width) <= width && parseFloat(canvas.style.height) <= height)
  }
})

test('fractional parent edges leave only whole device pixels for centring', () => {
  const { gl } = fakeWebGL2()
  const canvas = screenCanvas({ left: .25, top: 50.5, width: 1601, height: 1200 }, gl)
  const { frame, palette, marks } = blank()
  renderer(canvas, 320, 200, '#fff')(frame, palette, marks)
  assert.deepEqual([canvas.width, canvas.height], [1280, 1000])
  assert.equal(canvas.style.left, '0.25px')
  assert.equal(canvas.style.top, '0.5px')
})

test('scaled fallback fits fractional bounds with matching CSS and backing dimensions', () => {
  const { gl } = fakeWebGL2()
  const canvas = screenCanvas({ width: 239.8, height: 300 }, gl)
  const { frame, palette, marks } = blank()
  renderer(canvas, 320, 200, '#fff')(frame, palette, marks)
  assert.deepEqual([canvas.width, canvas.height], [239, 179])
  assert.equal(canvas.style.width, '239px')
  assert.equal(canvas.style.height, '179px')
})

test('DPR alone updates CSS and backing sizes on the same renderer', () => {
  const { gl, record } = fakeWebGL2()
  const canvas = screenCanvas({ width: 960, height: 800 }, gl)
  const draw = renderer(canvas, 320, 200, '#fff')
  const { frame, palette, marks } = blank()
  try {
    for (const [dpr, width, height] of [[1, 960, 800], [1.5, 1280, 1000], [1.25, 960, 800], [1, 960, 800]]) {
      globalThis.devicePixelRatio = dpr
      draw(frame, palette, marks)
      assert.deepEqual([canvas.width, canvas.height], [width, height])
      assert.equal(canvas.style.width, `${width / dpr}px`)
      assert.equal(canvas.style.height, `${height / dpr}px`)
      assert.deepEqual(record.viewports.at(-1), [0, 0, width, height])
    }
  } finally {
    globalThis.devicePixelRatio = 1
  }
})
