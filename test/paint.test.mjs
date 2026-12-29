import { grids } from '../web/session.ts'
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { renderer, StripCache } from '../web/render.ts'
import { mark, tiles } from '../web/ascii.ts'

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
    const canvas = fakeCanvas()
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

function fakeCanvas(view = { width: 0, height: 0 }) {
  const calls = [], stack = []
  const ctx = {
    fillStyle: '#000', globalAlpha: 1, font: '', textAlign: 'start', textBaseline: 'alphabetic',
    imageSmoothingEnabled: true, globalCompositeOperation: 'source-over',
    save() { stack.push({ fillStyle: this.fillStyle, globalAlpha: this.globalAlpha, font: this.font }) },
    restore() { Object.assign(this, stack.pop() ?? {}) },
    beginPath() {}, rect() {}, clip() {},
    fillRect(x, y, w, h) { calls.push({ op: 'fillRect', x, y, w, h, fillStyle: this.fillStyle }) },
    fillText(text, x, y, max) { calls.push({ op: 'fillText', text, x, y, max, fillStyle: this.fillStyle }) },
    clearRect(x, y, w, h) { calls.push({ op: 'clearRect', x, y, w, h }) },
    drawImage(image, sx, sy, sw, sh, dx, dy, dw, dh) {
      calls.push({ op: 'drawImage', image, sx, sy, sw, sh, dx, dy, dw, dh })
    },
  }
  return {
    width: 0, height: 0, calls, view, style: {},
    parentElement: { getBoundingClientRect: () => ({ left: 0, top: 0, ...view }) },
    getContext(type) { assert.equal(type, '2d'); return ctx },
    getBoundingClientRect() { return { width: this.view.width, height: this.view.height } },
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

test('original letter strip uses fixed R/B/Y backgrounds and white B glyph', () => {
  created = []
  const canvas = fakeCanvas({ width: 320, height: 250 })
  const draw = renderer(canvas, 80, 25, '#f3f3f3', true)
  const { frame, palette, marks } = blank()
  frame.fill(1)
  palette.set([255, 255, 255], 4)
  draw(frame, palette, marks)

  const letterStrip = created.find(strip => strip.width === 4 * letterCount)
  assert.ok(letterStrip)
  const fills = letterStrip.calls.filter(call => call.op === 'fillRect')
  for (const colour of ['#ff0000', '#0000ff', '#ffff00'])
    assert.ok(fills.some(call => call.fillStyle === colour), colour)

  const texts = letterStrip.calls.filter(call => call.op === 'fillText')
  for (const [glyph, ink] of [['R', '#000'], ['B', '#fff'], ['Y', '#000']]) {
    const hits = texts.filter(call => call.text === glyph)
    assert.ok(hits.length > 0, glyph)
    assert.ok(hits.every(call => call.fillStyle === ink), glyph)
  }
  // Colour strips hold only the non-letter tiles.
  assert.ok(created.some(strip => strip.width === 4 * glyphCount))
})

test('size change clears and fully repaints the canvas', () => {
  created = []
  const view = { width: 320, height: 250 }
  const canvas = fakeCanvas(view)
  const draw = renderer(canvas, 80, 25, '#f3f3f3', true)
  const { frame, palette, marks } = blank()
  frame.fill(1)
  palette.set([255, 255, 255], 4)
  draw(frame, palette, marks)
  const total = 80 * 25
  assert.equal(canvas.calls.filter(call => call.op === 'drawImage').length, total)

  canvas.calls.length = 0
  draw(frame, palette, marks)
  assert.equal(canvas.calls.filter(call => call.op === 'drawImage').length, 0)
  assert.equal(canvas.calls.filter(call => call.op === 'clearRect').length, 0)

  const before = created.length
  view.width = 640
  view.height = 475
  canvas.calls.length = 0
  draw(frame, palette, marks)
  assert.equal(canvas.width, 640)
  assert.equal(canvas.height, 475)
  assert.ok(canvas.calls.some(call => call.op === 'clearRect' && call.w === 640 && call.h === 475))
  assert.equal(canvas.calls.filter(call => call.op === 'drawImage').length, total)
  assert.ok(created.length > before)
  const rebuilt = created.slice(before)
  assert.ok(rebuilt.some(strip => strip.width === 8 * letterCount))
  assert.ok(rebuilt.some(strip => strip.width === 8 * glyphCount))
})

test('monochrome path builds one hue strip and redraws only changed cells', () => {
  created = []
  const canvas = fakeCanvas({ width: 320, height: 250 })
  const draw = renderer(canvas, 80, 25, '#73ff91', false)
  const { frame, palette, marks } = blank()
  frame.fill(1)
  palette.set([255, 0, 0], 4)
  draw(frame, palette, marks)
  assert.equal(created.length, 1)
  const strip = created[0]
  assert.equal(strip.width, 4 * tiles.length)
  const texts = strip.calls.filter(call => call.op === 'fillText')
  assert.ok(texts.some(call => call.fillStyle === '#73ff91'))
  const draws = canvas.calls.filter(call => call.op === 'drawImage')
  assert.equal(draws.length, 80 * 25)
  assert.ok(draws.every(call => call.image === strip && call.sw === 4 && call.sh === 10))
  canvas.calls.length = 0
  draw(frame, palette, marks)
  assert.equal(canvas.calls.filter(call => call.op === 'drawImage').length, 0)
})

test('strip cache refreshes recency and bounds bytes', () => {
  const cache = new StripCache(20, value => value.bytes)
  const a = { bytes: 10 }, b = { bytes: 10 }, c = { bytes: 10 }, d = { bytes: 10 }
  assert.equal(cache.set(1, a), true)
  assert.equal(cache.set(2, b), true)
  assert.equal(cache.get(1), a)
  assert.equal(cache.set(3, c), true)
  assert.equal(cache.get(2), undefined)
  assert.equal(cache.used, 20)
  assert.equal(cache.get(1), a)
  assert.equal(cache.get(3), c)
  assert.equal(cache.set(4, d), true)
  assert.equal(cache.get(1), undefined)
  assert.equal(cache.get(3), c)
  assert.equal(cache.get(4), d)

  const variable = new StripCache(25, value => value.bytes)
  assert.equal(variable.set(1, { bytes: 10 }), true)
  assert.equal(variable.set(2, { bytes: 10 }), true)
  assert.ok(variable.get(1))
  assert.equal(variable.set(3, { bytes: 15 }), true)
  assert.equal(variable.used, 25)
  assert.equal(variable.get(2), undefined)
  assert.ok(variable.get(1) && variable.get(3))

  const tiny = new StripCache(5, value => value.bytes)
  assert.equal(tiny.set(1, { bytes: 10 }), false)
  assert.equal(tiny.used, 0)
  assert.equal(tiny.count, 0)
})

test('renderer evicts least recently used colour strips by byte budget', () => {
  created = []
  const canvas = fakeCanvas({ width: 80, height: 25 })
  const budget = 2 * glyphCount * 1 * 4
  const draw = renderer(canvas, 80, 25, '#f3f3f3', true, budget)
  const { frame, palette, marks } = blank()
  palette.set([255, 0, 0], 4)
  palette.set([0, 0, 255], 8)
  palette.set([0, 255, 0], 12)
  frame.fill(1)
  draw(frame, palette, marks)
  const base = created.length
  fillCell(frame, 2, 0, 0)
  draw(frame, palette, marks)
  assert.equal(created.length, base + 1)
  fillCell(frame, 3, 1, 0)
  draw(frame, palette, marks)
  assert.equal(created.length, base + 2)
  fillCell(frame, 1, 0, 0)
  draw(frame, palette, marks)
  assert.equal(created.length, base + 3)
  draw(frame, palette, marks)
  assert.equal(created.length, base + 3)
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

test('drawImage letter source rects match the slots painted by each strip layout', () => {
  const w = 4
  for (const original of [false, true]) {
    created = []
    const canvas = fakeCanvas({ width: 320, height: 250 })
    const hue = '#73ff91'
    const draw = renderer(canvas, 80, 25, hue, original)
    const { frame, palette, marks } = letterScene()
    draw(frame, palette, marks)

    const strip = original ? created.find(canvas => canvas.width === w * letterCount) : created[0]
    assert.ok(strip, original ? 'letter strip' : 'mono strip')
    if (!original) assert.equal(created.length, 1)

    const draws = canvas.calls.filter(call => call.op === 'drawImage')
    const letterDraws = draws.filter(call => original
      ? call.image === strip
      : call.image === strip && call.sx / w >= letterStart)
    const seen = new Set()
    for (const call of letterDraws) {
      assert.equal(call.image, strip)
      assert.equal(call.sx % w, 0)
      const slot = call.sx / w
      const glyph = original ? tiles[letterStart + slot].glyph : tiles[slot].glyph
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
      const canvas = fakeCanvas({ width, height })
      for (const dpr of [1, 2]) {
        globalThis.devicePixelRatio = dpr
        for (const [columns, rows] of grids) {
          canvas.calls.length = 0
          renderer(canvas, columns, rows, '#fff')(frame, palette, marks)
          const draws = canvas.calls.filter(c => c.op === 'drawImage')
          assert.equal(draws.length, columns * rows)
          const w = canvas.width / columns, h = canvas.height / rows
          assert.ok(draws.every(({ sx, sy, sw, sh, dx, dy, dw, dh }, i) =>
            [sx, sy, sw, sh, dx, dy, dw, dh].every(Number.isInteger) &&
            sw === dw && sh === dh && dw === w && dh === h &&
            dx === i % columns * w && dy === Math.floor(i / columns) * h))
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
  const canvas = fakeCanvas(view)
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
  const canvas = fakeCanvas({ left: .25, top: 50.5, width: 1601, height: 1200 })
  const { frame, palette, marks } = blank()
  renderer(canvas, 320, 200, '#fff')(frame, palette, marks)
  assert.deepEqual([canvas.width, canvas.height], [1280, 1000])
  assert.equal(canvas.style.left, '0.25px')
  assert.equal(canvas.style.top, '0.5px')
})

test('scaled fallback fits fractional bounds with matching CSS and backing dimensions', () => {
  const canvas = fakeCanvas({ width: 239.8, height: 300 })
  const { frame, palette, marks } = blank()
  renderer(canvas, 320, 200, '#fff')(frame, palette, marks)
  assert.deepEqual([canvas.width, canvas.height], [239, 179])
  assert.equal(canvas.style.width, '239px')
  assert.equal(canvas.style.height, '179px')
})

test('DPR alone updates CSS and backing sizes on the same renderer', () => {
  const canvas = fakeCanvas({ width: 960, height: 800 })
  const draw = renderer(canvas, 320, 200, '#fff')
  const { frame, palette, marks } = blank()
  try {
    for (const [dpr, width, height] of [[1, 960, 800], [1.5, 1280, 1000], [1.25, 960, 800], [1, 960, 800]]) {
      globalThis.devicePixelRatio = dpr
      draw(frame, palette, marks)
      assert.deepEqual([canvas.width, canvas.height], [width, height])
      assert.equal(canvas.style.width, `${width / dpr}px`)
      assert.equal(canvas.style.height, `${height / dpr}px`)
    }
  } finally {
    globalThis.devicePixelRatio = 1
  }
})
