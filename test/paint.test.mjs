import { grids } from '../web/session.ts'
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import * as rendererModule from '../web/render.ts'
const { renderer } = rendererModule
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
  let rect = null, clip = null
  const ctx = {
    fillStyle: '#000', globalAlpha: 1, font: '', textAlign: 'start', textBaseline: 'alphabetic',
    imageSmoothingEnabled: true, globalCompositeOperation: 'source-over',
    save() { stack.push({ fillStyle: this.fillStyle, globalAlpha: this.globalAlpha, font: this.font, clip }) },
    restore() {
      const state = stack.pop() ?? {}
      this.fillStyle = state.fillStyle ?? '#000'
      this.globalAlpha = state.globalAlpha ?? 1
      this.font = state.font ?? ''
      clip = state.clip ?? null
    },
    beginPath() {},
    rect(x, y, w, h) { rect = { x, y, w, h } },
    clip() { clip = rect },
    fillRect(x, y, w, h) { calls.push({ op: 'fillRect', x, y, w, h, fillStyle: this.fillStyle, clip }) },
    fillText(text, x, y, max) { calls.push({ op: 'fillText', text, x, y, max, fillStyle: this.fillStyle, globalAlpha: this.globalAlpha, clip }) },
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

function slotOf(slot, columns, tileW, tileH) {
  const col = slot % columns, row = (slot - col) / columns
  return { x: col * tileW, y: row * tileH, w: tileW, h: tileH }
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

  assert.equal(created.length, 1)
  const atlas = created[0]
  assert.equal(atlas, record.atlases[0])
  assert.equal(atlas.width, 4 * tiles.length)
  assert.equal(atlas.height, 10)
  assert.equal(record.uniforms.uOriginal, 1)
  assert.equal(record.uniforms.uAtlasColumns, tiles.length)

  for (const [glyph, background, ink] of [
    ['R', '#ff0000', '#000'],
    ['B', '#0000ff', '#fff'],
    ['Y', '#ffff00', '#000'],
  ]) {
    const slot = tiles.findIndex(tile => tile.style === 'letter' && tile.glyph === glyph && tile.scale === 1)
    const box = slotOf(slot, tiles.length, 4, 10)
    const fills = atlas.calls.filter(call => call.op === 'fillRect' && call.clip &&
      call.clip.x === box.x && call.clip.y === box.y && call.fillStyle === background)
    assert.ok(fills.length > 0, glyph)
    const texts = atlas.calls.filter(call => call.op === 'fillText' && call.clip &&
      call.clip.x === box.x && call.clip.y === box.y && call.text === glyph)
    assert.equal(texts.length, 1, glyph)
    assert.equal(texts[0].fillStyle, ink, glyph)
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
  assert.equal(rebuilt.length, 1)
  assert.equal(rebuilt[0].width, 8 * tiles.length)
  assert.equal(rebuilt[0].height, 19)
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
  assert.equal(record.uniforms.uAtlasColumns, tiles.length)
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

test('atlas layout wraps tiles within MAX_TEXTURE_SIZE and rejects impossible layouts', () => {
  created = []
  const { gl, record } = fakeWebGL2()
  const canvas = screenCanvas({ width: 6000, height: 4500 }, gl)
  const draw = renderer(canvas, 80, 25, '#fff')
  const { frame, palette, marks } = blank()
  draw(frame, palette, marks)
  const columns = record.uniforms.uAtlasColumns
  const tileW = record.uniforms.uTileW, tileH = record.uniforms.uTileH
  const atlas = record.atlases.at(-1)
  assert.equal(tileW, 75)
  assert.equal(tileH, 180)
  assert.ok(atlas.width <= 8192 && atlas.height <= 8192)
  assert.equal(columns, Math.min(tiles.length, Math.floor(8192 / tileW)))
  assert.ok(columns < tiles.length)
  assert.equal(atlas.width, columns * tileW)
  assert.equal(atlas.height, Math.ceil(tiles.length / columns) * tileH)
  const paintedSlots = new Set()
  for (const call of atlas.calls.filter(call => call.op === 'fillText')) {
    assert.ok(call.clip)
    assert.ok(call.clip.x >= 0 && call.clip.x + call.clip.w <= atlas.width)
    assert.ok(call.clip.y >= 0 && call.clip.y + call.clip.h <= atlas.height)
    assert.equal(call.clip.x % tileW, 0)
    assert.equal(call.clip.y % tileH, 0)
    paintedSlots.add((call.clip.y / tileH) * columns + call.clip.x / tileW)
  }
  assert.equal(paintedSlots.size, tiles.length)
  assert.ok(atlas.calls.some(call => call.op === 'fillText' && call.clip.y > 0))

  for (const maxTextureSize of [16, 4]) {
    created = []
    const small = fakeWebGL2({ maxTextureSize })
    const smallCanvas = screenCanvas({ width: 320, height: 250 }, small.gl)
    const smallDraw = renderer(smallCanvas, 80, 25, '#fff')
    assert.throws(() => smallDraw(frame, palette, marks), /WebGL2 atlas/)
    assert.equal(small.record.atlases.length, 0)
    assert.equal(created.length, 0)
  }
})

test('GPU setup and atlas upload errors throw and GPU checks are per upload', () => {
  const { gl, record, live } = fakeWebGL2()
  gl.nextError = gl.OUT_OF_MEMORY
  const canvas = screenCanvas({ width: 320, height: 250 }, gl)
  assert.throws(() => renderer(canvas, 80, 25, '#fff'), /WebGL2 GPU initialization failed/)
  assert.deepEqual(gl.liveCounts(), { program: 0, buffer: 0, vao: 0, texture: 0 })
  assert.equal(live.shader.size, 0)
  assert.equal(record.program, null)
  assert.equal(record.boundVao, null)
  assert.equal(record.boundBuffer, null)
  assert.equal(record.boundTexture, null)

  const upload = fakeWebGL2()
  const uploadCanvas = screenCanvas({ width: 320, height: 250 }, upload.gl)
  const draw = renderer(uploadCanvas, 80, 25, '#fff')
  const { frame, palette, marks } = blank()
  assert.equal(upload.record.getErrors.length, 1)
  upload.gl.nextError = upload.gl.OUT_OF_MEMORY
  assert.throws(() => draw(frame, palette, marks), /WebGL2 atlas upload failed/)
  assert.equal(upload.record.atlases.length, 1)

  const healthy = fakeWebGL2()
  const view = { width: 320, height: 250 }
  const healthyCanvas = screenCanvas(view, healthy.gl)
  const healthyDraw = renderer(healthyCanvas, 80, 25, '#fff')
  healthyDraw(frame, palette, marks)
  assert.equal(healthy.record.getErrors.length, 2)
  healthyDraw(frame, palette, marks)
  assert.equal(healthy.record.getErrors.length, 2)
  view.width = 640
  view.height = 475
  healthyDraw(frame, palette, marks)
  assert.equal(healthy.record.getErrors.length, 3)
})

test('repeated renderer creation keeps one live set of GPU objects', () => {
  const { gl, record, live } = fakeWebGL2()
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
    assert.equal(record.deferredProgramDeletes, 0)
  }
})

test('failed renderer creation releases partially created GPU objects', () => {
  const { gl, record, live } = fakeWebGL2()
  const canvas = screenCanvas({ width: 320, height: 250 }, gl)
  renderer(canvas, 80, 25, '#fff')
  assert.deepEqual(gl.liveCounts(), { program: 1, buffer: 1, vao: 1, texture: 1 })

  gl.failTextureOnce = true
  assert.throws(() => renderer(canvas, 80, 25, '#fff'), /WebGL2/)
  assert.deepEqual(gl.liveCounts(), { program: 0, buffer: 0, vao: 0, texture: 0 })
  assert.equal(live.shader.size, 0)
  assert.equal(record.deferredProgramDeletes, 0)
  assert.equal(record.program, null)
  assert.equal(record.boundVao, null)
  assert.equal(record.boundBuffer, null)
  assert.equal(record.boundTexture, null)

  gl.failLinkOnce = true
  assert.throws(() => renderer(canvas, 80, 25, '#fff'), /WebGL2/)
  assert.deepEqual(gl.liveCounts(), { program: 0, buffer: 0, vao: 0, texture: 0 })
  assert.equal(live.shader.size, 0)
  assert.equal(record.deferredProgramDeletes, 0)
  assert.equal(record.program, null)
  assert.equal(record.boundVao, null)
  assert.equal(record.boundBuffer, null)
  assert.equal(record.boundTexture, null)
})

test('renderer throws without WebGL2 and ignores frames after context loss', () => {
  const unavailable = screenCanvas({ width: 320, height: 250 }, null)
  assert.throws(() => renderer(unavailable, 80, 25, '#fff'), error => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /WebGL2/)
    assert.match(error.message, /is unavailable/)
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
  const canvas = screenCanvas({ width: 800, height: 575 }, gl)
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

    assert.equal(created.length, 1)
    const strip = created[0]
    const columns = record.uniforms.uAtlasColumns
    const cells = record.uploads.at(-1)
    const seen = new Set()
    for (let i = 0; i < 80 * 25; i++) {
      const tile = cells[i * 2]
      if (tile < letterStart) continue
      assert.ok(tile < tiles.length)
      const slot = tile
      const glyph = tiles[tile].glyph
      assert.ok(glyph === 'R' || glyph === 'B' || glyph === 'Y', `slot ${slot} painted ${glyph}`)
      seen.add(glyph)
      const box = slotOf(slot, columns, w, 10)
      const texts = strip.calls.filter(c => c.op === 'fillText' && c.clip &&
        c.clip.x === box.x && c.clip.y === box.y && c.clip.w === w && c.clip.h === 10)
      assert.equal(texts.length, 1, `one glyph at slot ${slot}`)
      assert.equal(texts[0].text, glyph)
      const background = original ? { R: '#ff0000', B: '#0000ff', Y: '#ffff00' }[glyph] : hue
      assert.ok(strip.calls.some(c => c.op === 'fillRect' && c.clip &&
        c.clip.x === box.x && c.clip.y === box.y && c.fillStyle === background))
    }
    assert.deepEqual([...seen].sort(), ['B', 'R', 'Y'])
  }
})

test('cell buffer row-major order and placement uniforms match known cells', () => {
  try {
    for (const [columns, rows, view, dpr] of [
      [80, 25, { width: 320, height: 250 }, 1],
      [160, 50, { width: 1440, height: 1080 }, 1],
      [320, 200, { width: 1600, height: 1200 }, 1],
      [320, 100, { width: 366, height: 292 }, 2],
    ]) {
      globalThis.devicePixelRatio = dpr
      const { gl, record } = fakeWebGL2()
      const canvas = screenCanvas(view, gl)
      const draw = renderer(canvas, columns, rows, '#fff', true)
      const { frame, palette, marks } = blank()
      palette.set([255, 0, 0], 4)
      palette.set([0, 255, 0], 8)
      palette.set([0, 0, 255], 12)
      palette.set([255, 255, 255], 16)
      frame.fill(1)
      const targets = [
        [1, 1, 2, 11, 0x00ff00],
        [columns - 1, rows - 1, 3, 3, 0x0000ff],
        [columns - 2, 1, 4, 13, 0xffffff],
      ]
      for (const [col, row, value] of targets) fillCell(frame, value, col, row, columns, rows)
      draw(frame, palette, marks)

      const cells = record.uploads.at(-1)
      const at = (col, row) => (row * columns + col) * 2
      for (const [col, row, , tile, colour] of targets) {
        assert.equal(cells[at(col, row)], tile, `${columns}x${rows} cell ${col},${row} tile`)
        assert.equal(cells[at(col, row) + 1], colour, `${columns}x${rows} cell ${col},${row} colour`)
      }
      assert.equal(cells[at(0, 0)], 6)
      assert.equal(cells[at(0, 0) + 1], 0xff0000)
      assert.equal(cells[at(columns - 1, 0)], 6)
      assert.equal(cells[at(columns - 1, 0) + 1], 0xff0000)

      const u = record.uniforms
      const tileW = Math.ceil(canvas.width / columns)
      const tileH = Math.ceil(canvas.height / rows)
      const layoutColumns = Math.min(tiles.length, Math.floor(gl.maxTextureSize / tileW))
      assert.equal(u.uColumns, columns)
      assert.equal(u.uRows, rows)
      assert.equal(u.uWidth, canvas.width)
      assert.equal(u.uHeight, canvas.height)
      assert.equal(u.uTileW, tileW)
      assert.equal(u.uTileH, tileH)
      assert.equal(u.uAtlasColumns, layoutColumns)
      assert.equal(u.uLetterStart, letterStart)
      assert.equal(u.uOriginal, 1)
      assert.equal(record.atlases.at(-1).width, layoutColumns * tileW)
      assert.equal(record.atlases.at(-1).height, Math.ceil(tiles.length / layoutColumns) * tileH)
      assert.equal(record.draws.at(-1).instances, columns * rows)
    }
  } finally {
    globalThis.devicePixelRatio = 1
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
          const layoutColumns = Math.min(tiles.length, Math.floor(gl.maxTextureSize / w))
          assert.equal(record.uniforms.uColumns, columns)
          assert.equal(record.uniforms.uRows, rows)
          assert.equal(record.uniforms.uWidth, canvas.width)
          assert.equal(record.uniforms.uHeight, canvas.height)
          assert.equal(record.uniforms.uTileW, w)
          assert.equal(record.uniforms.uTileH, h)
          assert.equal(record.uniforms.uAtlasColumns, layoutColumns)
          assert.equal(atlas.width, layoutColumns * w)
          assert.equal(atlas.height, Math.ceil(tiles.length / layoutColumns) * h)
          assert.ok(atlas.width <= gl.maxTextureSize && atlas.height <= gl.maxTextureSize)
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
  const { gl, record } = fakeWebGL2()
  const canvas = screenCanvas({ width: 239.8, height: 300 }, gl)
  const { frame, palette, marks } = blank()
  renderer(canvas, 320, 200, '#fff')(frame, palette, marks)
  assert.deepEqual([canvas.width, canvas.height], [239, 179])
  assert.equal(canvas.style.width, '239px')
  assert.equal(canvas.style.height, '179px')
  assert.equal(record.uniforms.uTileW, 1)
  assert.equal(record.uniforms.uTileH, 1)
  assert.equal(record.uniforms.uWidth, 239)
  assert.equal(record.uniforms.uHeight, 179)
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
      assert.equal(record.uniforms.uWidth, width)
      assert.equal(record.uniforms.uHeight, height)
      assert.equal(record.uniforms.uTileW, Math.ceil(width / 320))
      assert.equal(record.uniforms.uTileH, Math.ceil(height / 200))
    }
  } finally {
    globalThis.devicePixelRatio = 1
  }
})

test('touch fills the largest 4:3 area even when switching modes without a resize', () => {
  const view = { width: 844, height: 390 }
  const { gl } = fakeWebGL2()
  const canvas = screenCanvas(view, gl)
  let touch = false
  canvas.ownerDocument = { documentElement: { classList: { contains: name => touch && name === 'touch' } } }
  const draw = renderer(canvas, 240, 75, '#fff')
  const { frame, palette, marks } = blank()
  draw(frame, palette, marks)
  const desktop = [canvas.width, canvas.height]
  touch = true
  draw(frame, palette, marks)
  assert.deepEqual([canvas.width, canvas.height], [520, 390])
  touch = false
  draw(frame, palette, marks)
  assert.deepEqual([canvas.width, canvas.height], desktop)
  touch = true
  Object.assign(view, { width: 320, height: 640 })
  draw(frame, palette, marks)
  assert.deepEqual([canvas.width, canvas.height], [320, 240])
})

test('cell compensation scales with cell pixel size and leaves 10×23 and larger cells unchanged', () => {
  const cellCompensation = rendererModule.cellCompensation
  assert.equal(typeof cellCompensation, 'function')
  assert.equal(cellCompensation(10, 23), 0)
  assert.equal(cellCompensation(12, 30), 0)
  assert.equal(cellCompensation(31, 71), 0)
  assert.equal(cellCompensation(10, 20), 0)
  for (const [width, height] of [[1, 1], [4, 3], [5, 6], [7, 8], [7, 11], [9, 17]]) {
    const value = cellCompensation(width, height)
    assert.ok(value > 0 && value <= 1, `${width}×${height}`)
  }
  assert.ok(cellCompensation(4, 3) >= cellCompensation(5, 6))
  assert.ok(cellCompensation(5, 6) > cellCompensation(7, 8))
  assert.ok(cellCompensation(7, 8) > cellCompensation(7, 17))
  // Once the width caps the glyph, extra cell height no longer changes it.
  assert.equal(cellCompensation(5, 10), cellCompensation(5, 20))
})

test('small touch cells add a same-shape brightness pass while letters and large cells stay single-pass', () => {
  const { frame, palette, marks } = blank()
  frame.fill(1)
  palette.set([255, 255, 255], 4)
  const touchDocument = { documentElement: { classList: { contains: name => name === 'touch' } } }
  for (const original of [false, true]) {
    created = []
    const small = fakeWebGL2()
    const smallCanvas = screenCanvas({ width: 320, height: 250 }, small.gl)
    smallCanvas.ownerDocument = touchDocument
    renderer(smallCanvas, 80, 25, '#73ff91', original)(frame, palette, marks)
    assert.equal(created.length, 1)
    const strip = created[0]
    assert.deepEqual([small.record.uniforms.uTileW, small.record.uniforms.uTileH], [4, 10])
    const columns = small.record.uniforms.uAtlasColumns
    const bySlot = new Map()
    for (const call of strip.calls.filter(call => call.op === 'fillText')) {
      const key = `${call.clip.x},${call.clip.y}`
      if (!bySlot.has(key)) bySlot.set(key, [])
      bySlot.get(key).push(call)
    }
    assert.equal(bySlot.size, tiles.length)
    const sceneAlpha = []
    tiles.forEach((tile, slot) => {
      const col = slot % columns, row = (slot - col) / columns
      const calls = bySlot.get(`${col * 4},${row * 10}`)
      if (tile.style === 'letter') {
        assert.equal(calls.length, 1, `letter slot ${slot}`)
        return
      }
      assert.equal(calls.length, 2, `glyph slot ${slot}`)
      assert.equal(calls[1].text, calls[0].text)
      assert.equal(calls[1].x, calls[0].x)
      assert.equal(calls[1].y, calls[0].y)
      assert.equal(calls[1].max, calls[0].max)
      assert.ok(calls[1].globalAlpha > 0 && calls[1].globalAlpha <= calls[0].globalAlpha, `extra pass alpha ${slot}`)
      if (tile.style === 'scene') {
        sceneAlpha.push(1 - (1 - calls[0].globalAlpha) * (1 - calls[1].globalAlpha))
      }
    })
    assert.equal(sceneAlpha.length, 14)
    for (let level = 1; level < sceneAlpha.length; level++)
      assert.ok(sceneAlpha[level] > sceneAlpha[level - 1], `scene level ${level} ordering`)

    created = []
    const large = fakeWebGL2()
    const largeCanvas = screenCanvas({ width: 800, height: 575 }, large.gl)
    largeCanvas.ownerDocument = touchDocument
    renderer(largeCanvas, 80, 25, '#73ff91', original)(frame, palette, marks)
    assert.deepEqual([large.record.uniforms.uTileW, large.record.uniforms.uTileH], [10, 23])
    const largeTexts = created[0].calls.filter(call => call.op === 'fillText')
    assert.equal(largeTexts.length, tiles.length)
  }
})

test('non-touch small cells get no extra stroke pass and no original colour boost', () => {
  const { frame, palette, marks } = blank()
  frame.fill(1)
  palette.set([160, 80, 40], 4)
  for (const original of [false, true]) {
    created = []
    const { gl, record } = fakeWebGL2()
    const canvas = screenCanvas({ width: 320, height: 250 }, gl)
    renderer(canvas, 80, 25, '#73ff91', original)(frame, palette, marks)
    assert.deepEqual([record.uniforms.uTileW, record.uniforms.uTileH], [4, 10])
    const atlas = created[0]
    assert.equal(atlas.calls.filter(call => call.op === 'fillText').length, tiles.length)
    if (original) {
      const cells = record.uploads.at(-1)
      assert.ok(cells[0] > 0 && cells[0] < letterStart)
      assert.equal(cells[1], 0xa05030)
    }
  }
})

test('a touch toggle at the same canvas size repaints the atlas and re-uploads boosted cells', () => {
  created = []
  const view = { width: 1600, height: 1200 }
  const { gl, record } = fakeWebGL2()
  const canvas = screenCanvas(view, gl)
  let touch = false
  canvas.ownerDocument = { documentElement: { classList: { contains: name => touch && name === 'touch' } } }
  const draw = renderer(canvas, 320, 200, '#f3f3f3', true)
  const { frame, palette, marks } = blank()
  frame.fill(1)
  palette.set([160, 80, 40], 4)

  draw(frame, palette, marks)
  assert.deepEqual([canvas.width, canvas.height], [1600, 1200])
  assert.deepEqual([record.uniforms.uTileW, record.uniforms.uTileH], [5, 6])
  assert.equal(record.atlases.length, 1)
  assert.equal(record.uploads.length, 1)
  assert.equal(created[0].calls.filter(call => call.op === 'fillText').length, tiles.length)
  const plain = record.uploads[0]
  assert.ok(plain[0] > 0 && plain[0] < letterStart)
  assert.equal(plain[1], 0xa05030)

  touch = true
  draw(frame, palette, marks)
  assert.deepEqual([canvas.width, canvas.height], [1600, 1200])
  assert.equal(record.atlases.length, 2)
  assert.equal(record.uploads.length, 2)
  assert.equal(created[1].calls.filter(call => call.op === 'fillText').length, tiles.length + glyphCount)
  const boosted = record.uploads.at(-1)
  assert.equal(boosted[0], plain[0])
  assert.equal(boosted[1], 0xc9643c)
})

test('phone-sized cells give mid, bright and line glyphs meaningful extra alpha', () => {
  const { frame, palette, marks } = blank()
  frame.fill(1)
  palette.set([255, 255, 255], 4)
  created = []
  const { gl, record } = fakeWebGL2()
  const canvas = screenCanvas({ width: 1560, height: 1170 }, gl)
  canvas.ownerDocument = { documentElement: { classList: { contains: name => name === 'touch' } } }
  renderer(canvas, 320, 200, '#73ff91', false)(frame, palette, marks)
  assert.deepEqual([record.uniforms.uTileW, record.uniforms.uTileH], [5, 6])
  const strip = created[0]
  const columns = record.uniforms.uAtlasColumns
  const bySlot = new Map()
  for (const call of strip.calls.filter(call => call.op === 'fillText')) {
    const key = `${call.clip.x},${call.clip.y}`
    if (!bySlot.has(key)) bySlot.set(key, [])
    bySlot.get(key).push(call)
  }
  const extraAlpha = tile => {
    const slot = tiles.indexOf(tile)
    const col = slot % columns, row = (slot - col) / columns
    const calls = bySlot.get(`${col * 5},${row * 6}`)
    assert.equal(calls.length, 2)
    return calls[1].globalAlpha
  }
  const scene = level => tiles.find(tile => tile.style === 'scene' && tile.level === level)
  const mid = extraAlpha(scene(7))
  const bright = extraAlpha(scene(13))
  const line = extraAlpha(tiles.find(tile => tile.style === 'line'))
  assert.ok(mid >= .25, `mid extra alpha ${mid}`)
  assert.ok(bright >= .8, `bright extra alpha ${bright}`)
  assert.ok(line >= .8, `line extra alpha ${line}`)
  assert.ok(line >= bright - .05, `line ${line} should match bright ${bright}`)
})

test('compensated scene levels keep strict ordering at full compensation k=1', () => {
  const extraStrokeAlpha = rendererModule.extraStrokeAlpha
  assert.equal(typeof extraStrokeAlpha, 'function')
  const combined = []
  for (let level = 0; level < 14; level++) {
    const bright = level / 13
    const alpha = .38 + .62 * bright
    const extra = extraStrokeAlpha(alpha, 1, bright, false)
    assert.ok(extra > 0 && extra < 1, `extra alpha level ${level}: ${extra}`)
    combined.push(1 - (1 - alpha) * (1 - extra))
  }
  for (let level = 1; level < combined.length; level++)
    assert.ok(combined[level] > combined[level - 1], `combined alpha level ${level}`)
  for (const level of [11, 12]) assert.ok(combined[level] < 1, `level ${level} collapsed to 1`)
  assert.ok(combined[12] > combined[11])
  assert.equal(combined[13], 1)
  assert.equal(extraStrokeAlpha(1, 1, 0, true), extraStrokeAlpha(1, 1, 1, false))
})

test('original boost table stays bounded and preserves hue, black and shading order', () => {
  const { originalGamma, originalBoostTable, cellCompensation } = rendererModule
  assert.equal(typeof originalBoostTable, 'function')
  assert.equal(originalGamma(0), 1)
  assert.ok(originalGamma(cellCompensation(4, 10)) > originalGamma(cellCompensation(7, 8)))
  assert.ok(originalGamma(cellCompensation(7, 8)) > 1)
  const gamma = originalGamma(cellCompensation(5, 6))
  assert.ok(gamma > 1.5 && gamma <= 2.1, `gamma ${gamma}`)
  const table = originalBoostTable(gamma)
  const lookup = (r, g, b) => {
    const row = Math.max(r, g, b) << 8
    return [table[row + r], table[row + g], table[row + b]]
  }
  assert.deepEqual(lookup(0, 0, 0), [0, 0, 0])
  const [r, g, b] = lookup(160, 80, 48)
  assert.ok(r >= 192 && r <= 224, `dark-mid peak ${r}`)
  assert.ok(Math.abs(g / r - .5) < .02)
  assert.ok(Math.abs(b / r - .3) < .02)
  assert.ok(r < 255 && g < 255 && b < 255)
  const greys = [64, 128, 192, 240, 255].map(v => lookup(v, v, v)[0])
  for (let i = 1; i < greys.length; i++) assert.ok(greys[i] > greys[i - 1], `grey order ${i}`)
  assert.equal(greys[4], 255)
  const levels = [...Array.from({ length: 16 }, (_, i) => i * 16), 255]
  const peaks = levels.map(v => lookup(v, v, v)[0])
  for (let i = 1; i < peaks.length; i++) assert.ok(peaks[i] > peaks[i - 1], `peak level ${levels[i]}`)
  assert.equal(new Set(peaks).size, levels.length)
})

test('uploaded Original data boosts only small cells; mono and large cells stay raw', () => {
  const { frame, palette, marks } = blank()
  frame.fill(1)
  palette.set([160, 80, 40], 4)
  const touchDocument = { documentElement: { classList: { contains: name => name === 'touch' } } }

  created = []
  const small = fakeWebGL2()
  const smallCanvas = screenCanvas({ width: 1560, height: 1170 }, small.gl)
  smallCanvas.ownerDocument = touchDocument
  renderer(smallCanvas, 320, 200, '#f3f3f3', true)(frame, palette, marks)
  assert.deepEqual([small.record.uniforms.uTileW, small.record.uniforms.uTileH], [5, 6])
  const boosted = small.record.uploads.at(-1)
  assert.ok(boosted[0] > 0 && boosted[0] < letterStart)
  assert.equal(boosted[1], 0xc9643c)

  const mono = fakeWebGL2()
  const monoCanvas = screenCanvas({ width: 1560, height: 1170 }, mono.gl)
  monoCanvas.ownerDocument = touchDocument
  renderer(monoCanvas, 320, 200, '#73ff91', false)(frame, palette, marks)
  assert.equal(mono.record.uniforms.uOriginal, 0)
  const monoCells = mono.record.uploads.at(-1)
  for (let i = 0; i < 320 * 200; i++) assert.equal(monoCells[i * 2 + 1], 0)

  const large = fakeWebGL2()
  const largeCanvas = screenCanvas({ width: 800, height: 575 }, large.gl)
  renderer(largeCanvas, 80, 25, '#f3f3f3', true)(frame, palette, marks)
  assert.deepEqual([large.record.uniforms.uTileW, large.record.uniforms.uTileH], [10, 23])
  assert.equal(large.record.uploads.at(-1)[1], 0xa05030)

  const view = { width: 1560, height: 1170 }
  let touch = true
  const resize = fakeWebGL2()
  const resizeCanvas = screenCanvas(view, resize.gl)
  resizeCanvas.ownerDocument = { documentElement: { classList: { contains: name => touch && name === 'touch' } } }
  const draw = renderer(resizeCanvas, 320, 200, '#f3f3f3', true)
  draw(frame, palette, marks)
  assert.equal(resize.record.uploads.at(-1)[1], 0xc9643c)
  touch = false
  Object.assign(view, { width: 6400, height: 4800 })
  draw(frame, palette, marks)
  assert.deepEqual([resize.record.uniforms.uTileW, resize.record.uniforms.uTileH], [20, 24])
  assert.equal(resize.record.uploads.at(-1)[1], 0xa05030)
  touch = true
  Object.assign(view, { width: 1560, height: 1170 })
  draw(frame, palette, marks)
  assert.equal(resize.record.uploads.at(-1)[1], 0xc9643c)

  const gridChange = fakeWebGL2()
  const gridCanvas = screenCanvas({ width: 1560, height: 1170 }, gridChange.gl)
  gridCanvas.ownerDocument = touchDocument
  renderer(gridCanvas, 80, 25, '#f3f3f3', true)(frame, palette, marks)
  assert.equal(gridChange.record.uploads.at(-1)[1], 0xa05030)
})
