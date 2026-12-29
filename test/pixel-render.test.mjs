import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { renderer } from '../web/render.ts'
import { mark } from '../web/ascii.ts'

const oldDocument = globalThis.document
const oldDpr = globalThis.devicePixelRatio

// Readback mode lets a test model canvas fingerprinting protection.
let readback = 'normal'
// Optional emulation of browsers whose drawImage sampling changes when the
// destination canvas has the same small dimensions as the source strip.
let samplingQuirk = false
globalThis.devicePixelRatio = 1
globalThis.document = {
  createElement(tag) {
    assert.equal(tag, 'canvas')
    return rasterCanvas(true)
  },
}
after(() => {
  if (oldDocument === undefined) delete globalThis.document
  else globalThis.document = oldDocument
  if (oldDpr === undefined) delete globalThis.devicePixelRatio
  else globalThis.devicePixelRatio = oldDpr
})

function colour(style) {
  if (style.startsWith('#')) {
    const h = style.length === 4
      ? style.slice(1).split('').map(c => c + c).join('')
      : style.slice(1)
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1]
  }
  const m = /^rgb\((\d+),(\d+),(\d+)\)$/.exec(style)
  if (m) return [+m[1], +m[2], +m[3], 1]
  throw new Error('unknown colour ' + style)
}

function rasterCanvas(exposePixels = true) {
  let width = 0, height = 0
  let data = new Uint8ClampedArray(0)
  const stats = { drawImage: 0, fillText: 0, fillRect: 0, putImageData: 0, getImageData: 0 }

  function resize(w, h) {
    width = w | 0
    height = h | 0
    data = new Uint8ClampedArray(width * height * 4)
    if (state) state.clip = { x0: 0, y0: 0, x1: width, y1: height }
  }

  const view = { width: 0, height: 0 }
  const state = {
    fillStyle: '#000', globalAlpha: 1, font: '10px sans-serif',
    textAlign: 'start', textBaseline: 'alphabetic', imageSmoothingEnabled: true,
    globalCompositeOperation: 'source-over',
    clip: { x0: 0, y0: 0, x1: width, y1: height },
  }
  let path = null
  const stack = []

  function clipRect() {
    return state.clip
  }

  function blend(px, py, sr, sg, sb, sa, mode) {
    if (px < 0 || py < 0 || px >= width || py >= height) return
    const clip = clipRect()
    if (px < clip.x0 || py < clip.y0 || px >= clip.x1 || py >= clip.y1) return
    const at = (py * width + px) * 4
    const dr = data[at], dg = data[at + 1], db = data[at + 2], da = data[at + 3] / 255
    let oa, or, og, ob
    if (mode === 'source-in') {
      oa = sa * da
      or = oa ? sr : 0
      og = oa ? sg : 0
      ob = oa ? sb : 0
    } else if (mode === 'destination-over') {
      oa = da + sa * (1 - da)
      or = oa ? (dr * da + sr * sa * (1 - da)) / oa : 0
      og = oa ? (dg * da + sg * sa * (1 - da)) / oa : 0
      ob = oa ? (db * da + sb * sa * (1 - da)) / oa : 0
    } else {
      oa = sa + da * (1 - sa)
      or = oa ? (sr * sa + dr * da * (1 - sa)) / oa : 0
      og = oa ? (sg * sa + dg * da * (1 - sa)) / oa : 0
      ob = oa ? (sb * sa + db * da * (1 - sa)) / oa : 0
    }
    data[at] = Math.round(or)
    data[at + 1] = Math.round(og)
    data[at + 2] = Math.round(ob)
    data[at + 3] = Math.round(oa * 255)
  }

  function fillSpan(x, y, w, h) {
    const [r, g, b] = colour(state.fillStyle)
    const sa = state.globalAlpha
    const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y))
    const x1 = Math.min(width, Math.floor(x + w)), y1 = Math.min(height, Math.floor(y + h))
    for (let py = y0; py < y1; py++)
      for (let px = x0; px < x1; px++)
        blend(px, py, r, g, b, sa, state.globalCompositeOperation)
  }

  function readPixels(sx, sy, sw, sh) {
    const out = new Uint8ClampedArray(sw * sh * 4)
    if (readback === 'throw') throw new Error('readback blocked')
    for (let y = 0; y < sh; y++) {
      const dy = sy + y
      if (dy < 0 || dy >= height) continue
      for (let x = 0; x < sw; x++) {
        const dx = sx + x
        if (dx < 0 || dx >= width) continue
        const from = (dy * width + dx) * 4, to = (y * sw + x) * 4
        if (readback === 'black') {
          out[to] = 0; out[to + 1] = 0; out[to + 2] = 0; out[to + 3] = 255
        } else if (readback === 'noise') {
          out[to] = (dx * 37 + dy * 17) & 255
          out[to + 1] = (dx * 11 + dy * 53) & 255
          out[to + 2] = (dx * 97 + dy * 7) & 255
          out[to + 3] = 255
        } else {
          out[to] = data[from]; out[to + 1] = data[from + 1]
          out[to + 2] = data[from + 2]; out[to + 3] = data[from + 3]
        }
      }
    }
    // Simulate a shield that leaves coordinate probes alone (their reads are
    // narrow) but flips one bit on full-height, atlas-width readback.
    if (readback === 'atlas' && sw >= 32 && sh === height && out.length > 0) out[0] ^= 1
    return out
  }

  function writePixels(image, dx, dy, dirtyX, dirtyY, dirtyW, dirtyH) {
    for (let y = 0; y < dirtyH; y++) {
      const ty = dy + dirtyY + y, sy = dirtyY + y
      if (ty < 0 || ty >= height) continue
      for (let x = 0; x < dirtyW; x++) {
        const tx = dx + dirtyX + x, sx = dirtyX + x
        if (tx < 0 || tx >= width) continue
        const from = (sy * image.width + sx) * 4, to = (ty * width + tx) * 4
        data[to] = image.data[from]; data[to + 1] = image.data[from + 1]
        data[to + 2] = image.data[from + 2]; data[to + 3] = image.data[from + 3]
      }
    }
  }

  const ctx = {
    get fillStyle() { return state.fillStyle },
    set fillStyle(v) { state.fillStyle = v },
    get globalAlpha() { return state.globalAlpha },
    set globalAlpha(v) { state.globalAlpha = v },
    get font() { return state.font },
    set font(v) { state.font = v },
    get textAlign() { return state.textAlign },
    set textAlign(v) { state.textAlign = v },
    get textBaseline() { return state.textBaseline },
    set textBaseline(v) { state.textBaseline = v },
    get imageSmoothingEnabled() { return state.imageSmoothingEnabled },
    set imageSmoothingEnabled(v) { state.imageSmoothingEnabled = v },
    get globalCompositeOperation() { return state.globalCompositeOperation },
    set globalCompositeOperation(v) { state.globalCompositeOperation = v },
    save() {
      stack.push({ ...state, clip: { ...state.clip } })
    },
    restore() {
      const saved = stack.pop()
      if (!saved) return
      Object.assign(state, saved)
    },
    beginPath() { path = null },
    rect(x, y, w, h) {
      path = { x0: Math.floor(x), y0: Math.floor(y), x1: Math.ceil(x + w), y1: Math.ceil(y + h) }
    },
    clip() {
      if (!path) return
      const c = state.clip
      state.clip = {
        x0: Math.max(c.x0, path.x0), y0: Math.max(c.y0, path.y0),
        x1: Math.min(c.x1, path.x1), y1: Math.min(c.y1, path.y1),
      }
    },
    fillRect(x, y, w, h) {
      stats.fillRect++
      fillSpan(x, y, w, h)
    },
    fillText(text, x, y, maxWidth) {
      stats.fillText++
      const size = Number(/([\d.]+)px/.exec(state.font)?.[1] ?? 10)
      const boxW = Math.max(1, Math.min(maxWidth ?? size, size))
      const boxH = Math.max(1, size)
      const left = state.textAlign === 'center' ? x - boxW / 2 : x
      const top = state.textBaseline === 'middle' ? y - boxH / 2 : y - boxH
      const code = text.charCodeAt(0)
      const x0 = Math.floor(left), y0 = Math.floor(top)
      const bw = Math.ceil(boxW), bh = Math.ceil(boxH)
      for (let py = 0; py < bh; py++) {
        for (let px = 0; px < bw; px++) {
          if (((code * 73 + py * 31 + px * 17) & 7) >= 4) continue
          const [r, g, b] = colour(state.fillStyle)
          blend(x0 + px, y0 + py, r, g, b, state.globalAlpha, state.globalCompositeOperation)
        }
      }
    },
    clearRect(x, y, w, h) {
      const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y))
      const x1 = Math.min(width, Math.floor(x + w)), y1 = Math.min(height, Math.floor(y + h))
      for (let py = y0; py < y1; py++)
        data.fill(0, (py * width + x0) * 4, (py * width + x1) * 4)
    },
    drawImage(image, ...args) {
      stats.drawImage++
      let sx = 0, sy = 0, sw = image.width, sh = image.height, dx, dy, dw, dh
      if (args.length === 2) {
        [dx, dy] = args
        dw = sw; dh = sh
      } else if (args.length === 4) {
        [dx, dy, dw, dh] = args
      } else {
        [sx, sy, sw, sh, dx, dy, dw, dh] = args
      }
      if (dw <= 0 || dh <= 0) return
      const src = image._pixels()
      for (let oy = 0; oy < dh; oy++) {
        const ty = Math.floor(dy + oy)
        if (ty < 0 || ty >= height) continue
        const iy = Math.min(sh - 1, Math.max(0, Math.floor((oy + 0.5) * sh / dh)))
        for (let ox = 0; ox < dw; ox++) {
          const tx = Math.floor(dx + ox)
          if (tx < 0 || tx >= width) continue
          let ix = Math.min(sw - 1, Math.max(0, Math.floor((ox + 0.5) * sw / dw)))
          let row = iy
          if (samplingQuirk && (sw !== dw || sh !== dh) && (width === sw || height === sh)) {
            // Alternate monotonic endpoint-preserving nearest mapping: it passes
            // probe validation but differs from drawImage on the real canvas.
            if (dw > 1) ix = Math.min(sw - 1, Math.floor(ox * (sw - 1) / (dw - 1)))
            if (dh > 1) row = Math.min(sh - 1, Math.floor(oy * (sh - 1) / (dh - 1)))
          }
          const from = ((sy + row) * image.width + sx + ix) * 4
          const a = src[from + 3] / 255 * state.globalAlpha
          if (a === 0) continue
          blend(tx, ty, src[from], src[from + 1], src[from + 2], a, state.globalCompositeOperation)
        }
      }
    },
  }
  if (exposePixels) {
    ctx.createImageData = (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) })
    ctx.getImageData = (x, y, w, h) => {
      stats.getImageData++
      return { width: w, height: h, data: readPixels(x, y, w, h) }
    }
    ctx.putImageData = (image, dx, dy, dirtyX = 0, dirtyY = 0, dirtyW = image.width, dirtyH = image.height) => {
      stats.putImageData++
      writePixels(image, dx, dy, dirtyX, dirtyY, dirtyW, dirtyH)
    }
  }

  return {
    get width() { return width },
    set width(v) { resize(v, height) },
    get height() { return height },
    set height(v) { resize(width, v) },
    getContext(type) { assert.equal(type, '2d'); return ctx },
    getBoundingClientRect() { return { width: view.width, height: view.height } },
    _pixels() { return data },
    stats,
    view,
  }
}

function makeScene(seed, marksPattern) {
  const frame = new Uint8Array(64000)
  const palette = new Uint8Array(1024)
  const marks = new Uint8Array(64000)
  const colours = 6
  for (let i = 0; i < colours; i++) {
    palette[i * 4] = (i * 50 + 30) & 255
    palette[i * 4 + 1] = (i * 80 + 70) & 255
    palette[i * 4 + 2] = (i * 110 + 120) & 255
    palette[i * 4 + 3] = 255
  }
  let s = seed >>> 0
  const rand = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0)
  for (let i = 0; i < frame.length; i++) {
    const block = ((i % 320) >> 5) + (Math.floor(i / 320) >> 3) * 10
    frame[i] = rand() % 10 === 0 ? 1 + (rand() % colours) : 1 + (block % colours)
  }
  if (marksPattern) {
    for (const [kind, x0, y0, w, h] of marksPattern) {
      for (let y = y0; y < y0 + h; y++) marks.fill(kind, y * 320 + x0, y * 320 + x0 + w)
    }
    for (let x = 0; x < 320; x++) {
      marks[100 * 320 + x] = mark.flat
      marks[101 * 320 + x] = mark.rising
      marks[102 * 320 + x] = mark.falling
    }
  }
  return { frame, palette, marks }
}

const pixelMarks = [
  [mark.redKey, 30, 20, 16, 16],
  [mark.blueDoor, 100, 60, 30, 30],
  [mark.enemy, 220, 40, 12, 12],
  [mark.item, 250, 120, 8, 8],
]

function assertPixelsSame(oldCanvas, newCanvas, label) {
  assert.equal(newCanvas.width, oldCanvas.width, label + ' width')
  assert.equal(newCanvas.height, oldCanvas.height, label + ' height')
  const a = oldCanvas._pixels(), b = newCanvas._pixels()
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      const pixel = Math.floor(i / 4)
      assert.fail(`${label}: pixel ${pixel % oldCanvas.width},${Math.floor(pixel / oldCanvas.width)} byte ${i % 4}: old ${a[i]} new ${b[i]}`)
    }
  }
}

test('pixel renderer matches drawImage path through frames, clearing, resize and DPR changes', () => {
  const scenes = [
    makeScene(1, pixelMarks),
    makeScene(2, pixelMarks),
    { frame: new Uint8Array(64000), palette: makeScene(3).palette, marks: new Uint8Array(64000) },
    makeScene(4, pixelMarks),
  ]
  for (const original of [true, false]) {
    readback = 'normal'
    globalThis.devicePixelRatio = 1
    const oldCanvas = rasterCanvas(false)
    const newCanvas = rasterCanvas(true)
    oldCanvas.view.width = newCanvas.view.width = 219
    oldCanvas.view.height = newCanvas.view.height = 137
    const oldDraw = renderer(oldCanvas, 80, 25, '#73ff91', original)
    const newDraw = renderer(newCanvas, 80, 25, '#73ff91', original)
    for (let i = 0; i < scenes.length; i++) {
      if (i === 2) {
        assert.ok(newCanvas.stats.putImageData > 0, 'fast path should use putImageData')
        assert.equal(oldCanvas.stats.putImageData, 0, 'old path should not use putImageData')
      }
      oldDraw(scenes[i].frame, scenes[i].palette, scenes[i].marks)
      newDraw(scenes[i].frame, scenes[i].palette, scenes[i].marks)
      assertPixelsSame(oldCanvas, newCanvas, `${original ? 'original' : 'mono'} frame ${i}`)
    }
    // Resize and DPR change must rebuild the canvas and all maps.
    globalThis.devicePixelRatio = 1.37
    oldCanvas.view.width = newCanvas.view.width = 160.5
    oldCanvas.view.height = newCanvas.view.height = 101.5
    const resized = makeScene(5, pixelMarks)
    oldDraw(resized.frame, resized.palette, resized.marks)
    newDraw(resized.frame, resized.palette, resized.marks)
    assertPixelsSame(oldCanvas, newCanvas, `${original ? 'original' : 'mono'} resize+DPR`)
    // A different CSS layout and DPR with the same renderer instance.
    globalThis.devicePixelRatio = 0.91
    oldCanvas.view.width = newCanvas.view.width = 311
    oldCanvas.view.height = newCanvas.view.height = 173
    const resized2 = makeScene(6, pixelMarks)
    oldDraw(resized2.frame, resized2.palette, resized2.marks)
    newDraw(resized2.frame, resized2.palette, resized2.marks)
    assertPixelsSame(oldCanvas, newCanvas, `${original ? 'original' : 'mono'} second resize`)
  }
})

test('one-bit atlas readback corruption with clean probes falls back', () => {
  // Clean probes and a clean first frame, then only atlas readback changes.
  readback = 'normal'
  globalThis.devicePixelRatio = 1
  const oldCanvas = rasterCanvas(false)
  const newCanvas = rasterCanvas(true)
  oldCanvas.view.width = newCanvas.view.width = 219
  oldCanvas.view.height = newCanvas.view.height = 137
  const oldDraw = renderer(oldCanvas, 80, 25, '#f3f3f3', true)
  const newDraw = renderer(newCanvas, 80, 25, '#f3f3f3', true)
  const first = makeScene(20, pixelMarks)
  oldDraw(first.frame, first.palette, first.marks)
  newDraw(first.frame, first.palette, first.marks)
  assertPixelsSame(oldCanvas, newCanvas, 'clean first frame')
  const putsBefore = newCanvas.stats.putImageData
  assert.ok(putsBefore > 0, 'first frame should use the fast path')

  // Alter atlas readback by one bit and force a new colour strip to be built.
  readback = 'atlas'
  const palette = Uint8Array.from(first.palette)
  palette.set([210, 40, 180, 255], 4)
  oldDraw(first.frame, palette, first.marks)
  newDraw(first.frame, palette, first.marks)
  assertPixelsSame(oldCanvas, newCanvas, 'atlas readback after clean probes')
  assert.equal(newCanvas.stats.putImageData, putsBefore, 'fast path must fall back before drawing')
  readback = 'normal'
})

test('one-bit atlas readback corruption before first frame falls back', () => {
  readback = 'atlas'
  globalThis.devicePixelRatio = 1
  const oldCanvas = rasterCanvas(false)
  const newCanvas = rasterCanvas(true)
  oldCanvas.view.width = newCanvas.view.width = 219
  oldCanvas.view.height = newCanvas.view.height = 137
  const oldDraw = renderer(oldCanvas, 80, 25, '#f3f3f3', true)
  const newDraw = renderer(newCanvas, 80, 25, '#f3f3f3', true)
  const scene = makeScene(21, pixelMarks)
  oldDraw(scene.frame, scene.palette, scene.marks)
  newDraw(scene.frame, scene.palette, scene.marks)
  assertPixelsSame(oldCanvas, newCanvas, 'altered atlas readback with clean probes')
  assert.equal(newCanvas.stats.putImageData, 0, 'wide readback check must fall back')
  assert.ok(newCanvas.stats.drawImage > 0, 'fallback drawImage path should run')
  readback = 'normal'
})

test('probe sampling must match the main canvas and true atlas dimensions', () => {
  samplingQuirk = true
  try {
    readback = 'normal'
    globalThis.devicePixelRatio = 1
    const oldCanvas = rasterCanvas(false)
    const newCanvas = rasterCanvas(true)
    oldCanvas.view.width = newCanvas.view.width = 211
    oldCanvas.view.height = newCanvas.view.height = 127
    const oldDraw = renderer(oldCanvas, 80, 25, '#f3f3f3', true)
    const newDraw = renderer(newCanvas, 80, 25, '#f3f3f3', true)
    const scene = makeScene(30, pixelMarks)
    oldDraw(scene.frame, scene.palette, scene.marks)
    newDraw(scene.frame, scene.palette, scene.marks)
    assertPixelsSame(oldCanvas, newCanvas, 'sampling quirk geometry')
    assert.ok(newCanvas.stats.putImageData > 0, 'fast path should use main-canvas probes')
  } finally {
    samplingQuirk = false
  }
})

test('invalid or throwing probe readback falls back to drawImage output', () => {
  for (const mode of ['black', 'noise', 'throw']) {
    readback = 'normal'
    globalThis.devicePixelRatio = 1
    const oldCanvas = rasterCanvas(false)
    const newCanvas = rasterCanvas(true)
    oldCanvas.view.width = newCanvas.view.width = 219
    oldCanvas.view.height = newCanvas.view.height = 137
    const oldDraw = renderer(oldCanvas, 80, 25, '#f3f3f3', true)
    const newDraw = renderer(newCanvas, 80, 25, '#f3f3f3', true)
    readback = mode
    const first = makeScene(10, pixelMarks)
    const second = makeScene(11, pixelMarks)
    oldDraw(first.frame, first.palette, first.marks)
    newDraw(first.frame, first.palette, first.marks)
    assertPixelsSame(oldCanvas, newCanvas, mode + ' frame 0')
    oldDraw(second.frame, second.palette, second.marks)
    newDraw(second.frame, second.palette, second.marks)
    assertPixelsSame(oldCanvas, newCanvas, mode + ' frame 1')
    assert.equal(newCanvas.stats.putImageData, 0, `${mode}: fast path must not draw`)
    assert.ok(newCanvas.stats.drawImage > 0, `${mode}: fallback drawImage path should run`)
    readback = 'normal'
  }
})
