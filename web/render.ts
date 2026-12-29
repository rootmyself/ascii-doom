import { colourSampler, composer, quantise, ramp, tiles } from './ascii.ts'

const letterColours: Record<string, string> = { R: '#ff0000', B: '#0000ff', Y: '#ffff00' }
const letterInks: Record<string, string> = { R: '#000', B: '#fff', Y: '#000' }
const letterStart = tiles.findIndex(({ style }) => style === 'letter')
const glyphTiles = tiles.slice(0, letterStart)
const letterTiles = tiles.slice(letterStart)
const isLetterTile = new Uint8Array(tiles.length)
for (let i = letterStart; i < tiles.length; i++) isLetterTile[i] = 1
// Matches :root background in style.css. Opaque strips replace old cells with
// one drawImage instead of a separate clearRect, while looking identical over
// the transparent canvas.
const pageBackground = '#050705'
const quantised = Uint8Array.from({ length: 256 }, (_, i) => quantise(i))

// Colour strips hold 33 glyph tiles each. At 1440px DPR2 the measured peak
// working set is about 165 strips (4.1 MB) at 240×75, 118 strips (1.7 MB) at
// 320×100, 181 strips (1.8 MB) at 320×150 and 61 strips (0.45 MB) at 320×200;
// turning through 160 frames touches 266/167 strips (6.6/2.5 MB), and a
// 130-frame heavy turn touches 308/114 strips (3.1/0.84 MB) at 320×150/320×200.
// 16 MiB holds 672 strips at 240×75 DPR2, 1149 at 320×100, 1650 at 320×150 and
// 2269 at 320×200, over 2× the whole-turn working set, so a frame does not
// thrash while memory stays bounded. The slow frames in profiling rebuilt no
// strips, so cache misses were not the p95 cause. The pixel-buffer path adds a
// width×height×4 byte frame buffer.
export const stripBudget = 16 * 1024 * 1024

function paintStrip(list: typeof tiles, width: number, height: number, hue: string, original: boolean, background?: string) {
  const strip = document.createElement('canvas')
  strip.width = width * list.length
  strip.height = height
  const pen = strip.getContext('2d')!
  if (background) {
    pen.fillStyle = background
    pen.fillRect(0, 0, strip.width, strip.height)
  }
  pen.fillStyle = hue
  pen.textAlign = 'center'
  pen.textBaseline = 'middle'
  const size = Math.min(height, width * 1.65)
  const face = (scale: number, weight: string) => `${weight} ${size * scale}px Menlo, Consolas, monospace`
  list.forEach(({ glyph, style, level = 0, scale = 1, x = 0, y = 0 }, i) => {
    const bright = level / (ramp.length - 1)
    pen.save()
    pen.beginPath()
    pen.rect(width * i, 0, width, height)
    pen.clip()
    pen.font = face(scale, style === 'scene' ? 'normal' : 'bold')
    if (style === 'scene') pen.globalAlpha = .38 + .62 * bright
    if (style === 'thing') {
      // A tinted ground sets things apart from the scene without hiding their shading.
      pen.globalAlpha = .12 + .4 * bright * bright
      pen.fillRect(width * i, 0, width, height)
      pen.globalAlpha = 1
    }
    if (style === 'letter') {
      if (original) {
        pen.fillStyle = letterColours[glyph]
        pen.fillRect(width * i, 0, width, height)
        pen.fillStyle = letterInks[glyph]
      } else {
        pen.fillRect(width * i, 0, width, height)
        pen.fillStyle = '#000'
      }
    }
    pen.fillText(glyph, width * (i - x + scale / 2), height * (scale / 2 - y), width * scale)
    pen.restore()
  })
  return strip
}

// A colour strip is the shared white glyph mask tinted in one fillRect, which
// is much cheaper than painting 33 glyphs with fillText for every new colour.
function tintStrip(mask: HTMLCanvasElement, width: number, height: number, colour: string) {
  const strip = document.createElement('canvas')
  strip.width = width * glyphTiles.length
  strip.height = height
  const pen = strip.getContext('2d')!
  pen.drawImage(mask, 0, 0)
  pen.globalCompositeOperation = 'source-in'
  pen.fillStyle = colour
  pen.fillRect(0, 0, strip.width, strip.height)
  pen.globalCompositeOperation = 'destination-over'
  pen.fillStyle = pageBackground
  pen.fillRect(0, 0, strip.width, strip.height)
  return strip
}

// Iteration order is recency order: a hit moves to the back, eviction takes the front.
export class StripCache<T> {
  private entries = new Map<number, T>()
  private total = 0
  readonly budget: number
  private size: (value: T) => number
  constructor(budget: number, size: (value: T) => number) {
    this.budget = budget
    this.size = size
  }
  get count() { return this.entries.size }
  get used() { return this.total }
  get(key: number) {
    const value = this.entries.get(key)
    if (value === undefined) return undefined
    this.entries.delete(key)
    this.entries.set(key, value)
    return value
  }
  set(key: number, value: T) {
    const bytes = this.size(value)
    if (bytes > this.budget) {
      this.clear()
      return false
    }
    const previous = this.entries.get(key)
    if (previous !== undefined) {
      this.entries.delete(key)
      this.total -= this.size(previous)
    }
    while (this.entries.size && this.total + bytes > this.budget) {
      const oldest = this.entries.keys().next().value as number
      const evicted = this.entries.get(oldest)!
      this.entries.delete(oldest)
      this.total -= this.size(evicted)
    }
    this.entries.set(key, value)
    this.total += bytes
    return true
  }
  clear() {
    this.entries.clear()
    this.total = 0
  }
}

type PixelStrip = { width: number, height: number, pixels: Uint32Array }
type ReadbackPattern = { canvas: HTMLCanvasElement, expected: Uint8ClampedArray }

function readbackPattern(width: number, height: number): ReadbackPattern {
  const source = document.createElement('canvas')
  source.width = width
  source.height = height
  const spen = source.getContext('2d')!
  const image = spen.createImageData(width, height)
  const expected = new Uint8ClampedArray(width * height * 4)
  for (let i = 0, at = 0; i < width * height; i++, at += 4) {
    expected[at] = (i * 37 + 11) & 255
    expected[at + 1] = (i * 73 + 59) & 255
    expected[at + 2] = (i * 109 + 97) & 255
    // Keep alpha opaque: premultiplied rounding on translucent colours can
    // change RGB even without fingerprinting protection.
    expected[at + 3] = 255
  }
  image.data.set(expected)
  spen.putImageData(image, 0, 0)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const pen = canvas.getContext('2d')!
  pen.imageSmoothingEnabled = false
  pen.drawImage(source, 0, 0)
  return { canvas, expected }
}

// A fingerprinting shield can leave coordinate probes clean but warp colour
// readback. Checking a known wide pattern and re-reading a small canary before
// each strip catches global/channel/value distortions and per-call flicker.
// This is not perfect: a deterministic perturbation tied to specific atlas
// pixels or content that leaves the wide pattern and repeated reads identical
// can still slip through.
function readbackMatches(pattern: ReadbackPattern) {
  const pen = pattern.canvas.getContext('2d')!
  const got = pen.getImageData(0, 0, pattern.canvas.width, pattern.canvas.height).data
  if (got.length !== pattern.expected.length) return false
  for (let i = 0; i < got.length; i++) if (got[i] !== pattern.expected[i]) return false
  return true
}

// Store tiles one after another so a tile's w×h pixels are contiguous.
function pixelStrip(strip: HTMLCanvasElement, w: number, h: number, canary: ReadbackPattern): PixelStrip {
  if (!readbackMatches(canary)) throw new Error('readback canary mismatch')
  const pen = strip.getContext('2d')!
  const first = pen.getImageData(0, 0, strip.width, strip.height).data
  const second = pen.getImageData(0, 0, strip.width, strip.height).data
  const raw = new Uint32Array(first.buffer)
  const repeat = new Uint32Array(second.buffer)
  if (raw.length !== repeat.length) throw new Error('inconsistent strip readback')
  for (let i = 0; i < raw.length; i++) if (raw[i] !== repeat[i]) throw new Error('inconsistent strip readback')
  const count = strip.width / w
  const pixels = new Uint32Array(raw.length)
  for (let tile = 0; tile < count; tile++) {
    for (let y = 0; y < h; y++) {
      const from = y * strip.width + tile * w
      const to = (tile * h + y) * w
      for (let x = 0; x < w; x++) pixels[to + x] = raw[from + x]
    }
  }
  return { width: strip.width, height: h, pixels }
}

// drawImage with smoothing off picks one source pixel per destination pixel,
// but its tie-breaking depends on the cell position, cell width, source tile
// offset and source canvas dimensions. Probe directly on the target canvas
// with a test strip of the atlas's exact dimensions so the sampled mapping is
// the one the drawImage renderer would use. Invalid/blocked readback returns
// undefined and the caller falls back to drawImage.
function probeAtlas(
  ctx: CanvasRenderingContext2D,
  columns: number,
  rows: number,
  xs: Int32Array,
  ys: Int32Array,
  w: number,
  h: number,
  width: number,
  slots: number,
  widths: number[],
  widthClass: Uint8Array,
) {
  if (w > 4095 || h > 4095) return undefined
  const stripWidth = w * slots
  const test = document.createElement('canvas')
  test.width = stripWidth
  test.height = h
  const tpen = test.getContext('2d')!
  const timg = tpen.createImageData(stripWidth, h)
  const twords = new Uint32Array(timg.data.buffer)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < stripWidth; x++) twords[y * stripWidth + x] = (0xff000000 | (y << 12) | (x % w)) >>> 0
  tpen.putImageData(timg, 0, 0)

  const rowMaps = new Uint16Array(rows * widths.length * h)
  for (let row = 0; row < rows; row++) {
    const y = ys[row], dh = ys[row + 1] - y
    if (dh <= 0) continue
    for (let wi = 0; wi < widths.length; wi++) {
      const dw = widths[wi]
      if (dw <= 0) continue
      ctx.drawImage(test, 0, 0, w, h, 0, y, dw, dh)
      const out = new Uint32Array(ctx.getImageData(0, y, dw, dh).data.buffer)
      const base = (row * widths.length + wi) * h
      let previous = -1
      for (let yy = 0; yy < dh; yy++) {
        const value = out[yy * dw]
        if ((value >>> 24) !== 255) return undefined
        const sx = value & 4095, sy = (value >> 12) & 4095
        if (value !== ((0xff000000 | (sy << 12) | sx) >>> 0) || sx >= w || sy >= h || sy < previous) return undefined
        previous = sy
        rowMaps[base + yy] = sy
      }
      if ((h > 2 || dh > 1) && previous !== h - 1) return undefined
    }
  }

  const colMaps = new Uint16Array(slots * width)
  for (let slot = 0; slot < slots; slot++) {
    for (let col = 0; col < columns; col++) {
      const x = xs[col], dw = xs[col + 1] - x
      if (dw > 0) ctx.drawImage(test, slot * w, 0, w, h, x, 0, dw, h)
    }
    const out = new Uint32Array(ctx.getImageData(0, 0, width, 1).data.buffer)
    const base = slot * width
    for (let col = 0; col < columns; col++) {
      const x = xs[col], dw = xs[col + 1] - x
      if (dw <= 0) continue
      let previous = -1
      for (let xx = 0; xx < dw; xx++) {
        const value = out[x + xx]
        if ((value >>> 24) !== 255) return undefined
        const sx = value & 4095, sy = (value >> 12) & 4095
        if (value !== ((0xff000000 | (sy << 12) | sx) >>> 0) || sy !== 0 || sx >= w || sx < previous) return undefined
        previous = sx
        colMaps[base + x + xx] = sx
      }
      if ((w > 2 || dw > 1) && previous !== w - 1) return undefined
    }
  }
  return { colMaps, rowMaps }
}

type Draw = (frame: Uint8Array, palette: Uint8Array, marks: Uint8Array) => void

function pixelRenderer(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, columns: number, rows: number, hue: string, original: boolean, budget: number, fallback: () => Draw): Draw {
  const compose = composer(columns, rows)
  const sampleColour = original ? colourSampler(columns, rows) : undefined
  const shown = new Uint8Array(columns * rows)
  const shownColour = new Uint32Array(columns * rows)
  const xs = new Int32Array(columns + 1)
  const ys = new Int32Array(rows + 1)
  const strips = new StripCache<PixelStrip>(budget, strip => strip.width * strip.height * 4)
  let maskStrip: HTMLCanvasElement | undefined
  let letterStrip: PixelStrip | undefined
  let monoStrip: PixelStrip | undefined
  let canary: ReadbackPattern | undefined
  let frameData: ImageData | undefined
  let frame32: Uint32Array | undefined
  let baseCol = new Uint16Array(0)
  let baseRow = new Uint16Array(0)
  let letterCol = new Uint16Array(0)
  let letterRow = new Uint16Array(0)
  let widthClass = new Uint8Array(columns)
  let widthCount = 1
  let ready = false
  let fallbackDraw: Draw | undefined
  let w = 1, h = 1

  function stripFor(colour: number) {
    const cached = strips.get(colour)
    if (cached) return cached
    const r = colour >> 16 & 255, g = colour >> 8 & 255, b = colour & 255
    const created = pixelStrip(tintStrip(maskStrip!, w, h, `rgb(${r},${g},${b})`), w, h, canary!)
    strips.set(colour, created)
    return created
  }

  function draw(frame: Uint8Array, palette: Uint8Array, marks: Uint8Array) {
    const box = canvas.getBoundingClientRect()
    const width = Math.round(box.width * devicePixelRatio)
    const height = Math.round(box.height * devicePixelRatio)
    w = Math.ceil(width / columns)
    h = Math.ceil(height / rows)
    if (!width || !height) return
    for (let col = 0; col <= columns; col++) xs[col] = Math.round(col * width / columns)
    for (let row = 0; row <= rows; row++) ys[row] = Math.round(row * height / rows)
    if (!ready || width !== canvas.width || height !== canvas.height) {
      const slots = original ? Math.max(glyphTiles.length, letterTiles.length) : tiles.length
      const wide = readbackPattern(w * slots, h)
      const wideClean = readbackMatches(wide)
      wide.canvas.width = 0
      wide.canvas.height = 0
      const canaryOk = wideClean && (canary = readbackPattern(64, 4), readbackMatches(canary))
      if (!canaryOk) {
        fallbackDraw = fallback()
        fallbackDraw(frame, palette, marks)
        return
      }
      const widths: number[] = []
      const classes = new Uint8Array(columns)
      for (let col = 0; col < columns; col++) {
        const dw = xs[col + 1] - xs[col]
        let at = widths.indexOf(dw)
        if (at < 0) { at = widths.push(dw) - 1 }
        classes[col] = at
      }
      canvas.width = width
      canvas.height = height
      ctx.imageSmoothingEnabled = false
      const baseMaps = probeAtlas(ctx, columns, rows, xs, ys, w, h, width,
        original ? glyphTiles.length : tiles.length, widths, classes)
      const letterMaps = original && baseMaps ? probeAtlas(ctx, columns, rows, xs, ys, w, h, width,
        letterTiles.length, widths, classes) : baseMaps
      if (!baseMaps || !letterMaps) {
        fallbackDraw = fallback()
        fallbackDraw(frame, palette, marks)
        return
      }
      ctx.clearRect(0, 0, width, height)
      if (original) {
        strips.clear()
        maskStrip = paintStrip(glyphTiles, w, h, '#fff', false)
        letterStrip = pixelStrip(paintStrip(letterTiles, w, h, '#000', true), w, h, canary!)
      } else {
        monoStrip = pixelStrip(paintStrip(tiles, w, h, hue, false, pageBackground), w, h, canary!)
      }
      baseCol = baseMaps.colMaps
      baseRow = baseMaps.rowMaps
      letterCol = letterMaps.colMaps
      letterRow = letterMaps.rowMaps
      widthClass = classes
      widthCount = widths.length
      frameData = ctx.createImageData(width, height)
      frame32 = new Uint32Array(frameData.data.buffer)
      shown.fill(0)
      shownColour.fill(0)
      ready = true
    }
    const cells = compose(frame, palette, marks)
    const rgb = original ? sampleColour!(frame, palette) : undefined
    const pixels = frame32!
    const image = frameData!
    const tileSize = w * h
    let dirtyLeft = width, dirtyTop = height, dirtyRight = 0, dirtyBottom = 0
    for (let row = 0; row < rows; row++) {
      const y = ys[row], bottom = ys[row + 1], dh = bottom - y
      for (let col = 0; col < columns; col++) {
        const i = row * columns + col
        const tile = cells[i]
        let colour = 0
        let letter = false
        if (original) {
          letter = tile !== 0 && isLetterTile[tile] === 1
          if (tile && !letter) {
            const at = i * 3
            colour = (quantised[rgb![at]] << 16) | (quantised[rgb![at+1]] << 8) | quantised[rgb![at+2]]
          }
          if (tile === shown[i] && colour === shownColour[i]) continue
        } else if (tile === shown[i]) continue
        const x = xs[col], right = xs[col + 1], dw = right - x
        if (!tile) {
          if (shown[i]) {
            for (let yy = y; yy < bottom; yy++) {
              const at = yy * width + x
              pixels.fill(0, at, at + dw)
            }
            if (x < dirtyLeft) dirtyLeft = x
            if (y < dirtyTop) dirtyTop = y
            if (right > dirtyRight) dirtyRight = right
            if (bottom > dirtyBottom) dirtyBottom = bottom
          }
          shown[i] = 0
          shownColour[i] = 0
          continue
        }
        shown[i] = tile
        shownColour[i] = colour
        if (dw <= 0 || dh <= 0) continue
        const slot = original && letter ? tile - letterStart : tile
        const src = original ? (letter ? letterStrip!.pixels : stripFor(colour).pixels) : monoStrip!.pixels
        const colMap = letter ? letterCol : baseCol
        const rowMap = letter ? letterRow : baseRow
        const base = slot * tileSize
        const colBase = slot * width + x
        const rowBase = (row * widthCount + widthClass[col]) * h
        for (let yy = 0; yy < dh; yy++) {
          const from = base + rowMap[rowBase + yy] * w
          const to = (y + yy) * width + x
          for (let xx = 0; xx < dw; xx++) pixels[to + xx] = src[from + colMap[colBase + xx]]
        }
        if (x < dirtyLeft) dirtyLeft = x
        if (y < dirtyTop) dirtyTop = y
        if (right > dirtyRight) dirtyRight = right
        if (bottom > dirtyBottom) dirtyBottom = bottom
      }
    }
    if (dirtyRight > dirtyLeft && dirtyBottom > dirtyTop)
      ctx.putImageData(image, 0, 0, dirtyLeft, dirtyTop, dirtyRight - dirtyLeft, dirtyBottom - dirtyTop)
  }

  return (frame: Uint8Array, palette: Uint8Array, marks: Uint8Array) => {
    if (fallbackDraw) return fallbackDraw(frame, palette, marks)
    try {
      draw(frame, palette, marks)
    } catch {
      fallbackDraw = fallback()
      fallbackDraw(frame, palette, marks)
    }
  }
}

export function renderer(canvas: HTMLCanvasElement, columns: number, rows: number, hue: string, original = false, budget = stripBudget) {
  const ctx = canvas.getContext('2d')!
  const fallback = () => canvasRenderer(canvas, ctx, columns, rows, hue, original, budget)
  if (typeof ctx.createImageData === 'function' && typeof ctx.putImageData === 'function' && typeof ctx.getImageData === 'function')
    return pixelRenderer(canvas, ctx, columns, rows, hue, original, budget, fallback)
  return fallback()
}

function canvasRenderer(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, columns: number, rows: number, hue: string, original: boolean, budget: number) {
  const clearRect = ctx.clearRect.bind(ctx)
  const drawImage = ctx.drawImage.bind(ctx)
  const compose = composer(columns, rows)
  const sampleColour = original ? colourSampler(columns, rows) : undefined
  const shown = new Uint8Array(columns * rows)
  const shownColour = new Uint32Array(columns * rows)
  const xs = new Int32Array(columns + 1)
  const ys = new Int32Array(rows + 1)
  const sourceX = new Int32Array(tiles.length)
  const strips = new StripCache<HTMLCanvasElement>(budget, strip => strip.width * strip.height * 4)
  let strip: HTMLCanvasElement | undefined
  let letterStrip: HTMLCanvasElement | undefined
  let maskStrip: HTMLCanvasElement | undefined
  let ready = false
  let w = 1, h = 1

  function stripFor(colour: number) {
    const cached = strips.get(colour)
    if (cached) return cached
    const r = colour >> 16 & 255, g = colour >> 8 & 255, b = colour & 255
    const created = tintStrip(maskStrip!, w, h, `rgb(${r},${g},${b})`)
    // Evicted strips stay on screen; they are rebuilt only if a cell changes again.
    strips.set(colour, created)
    return created
  }

  return (frame: Uint8Array, palette: Uint8Array, marks: Uint8Array) => {
    const box = canvas.getBoundingClientRect()
    const width = Math.round(box.width * devicePixelRatio)
    const height = Math.round(box.height * devicePixelRatio)
    w = Math.ceil(width / columns)
    h = Math.ceil(height / rows)
    if (!width || !height) return
    if (!ready || width !== canvas.width || height !== canvas.height) {
      canvas.width = width
      canvas.height = height
      if (original) {
        strips.clear()
        maskStrip = paintStrip(glyphTiles, w, h, '#fff', false)
        letterStrip = paintStrip(letterTiles, w, h, '#000', true)
      } else {
        strip = paintStrip(tiles, w, h, hue, false, pageBackground)
      }
      for (let i = 0; i < letterStart; i++) sourceX[i] = i * w
      for (let i = letterStart; i < tiles.length; i++) sourceX[i] = (original ? i - letterStart : i) * w
      ctx.imageSmoothingEnabled = false
      clearRect(0, 0, width, height)
      shown.fill(0)
      shownColour.fill(0)
      ready = true
    }
    for (let col = 0; col <= columns; col++) xs[col] = Math.round(col * width / columns)
    for (let row = 0; row <= rows; row++) ys[row] = Math.round(row * height / rows)
    const cells = compose(frame, palette, marks)
    const rgb = original ? sampleColour!(frame, palette) : undefined
    let lastColour = -1
    let lastStrip: HTMLCanvasElement | undefined
    for (let row = 0; row < rows; row++) {
      const y = ys[row], bottom = ys[row + 1]
      for (let col = 0; col < columns; col++) {
        const i = row * columns + col
        const tile = cells[i]
        const letter = original && tile !== 0 && isLetterTile[tile] === 1
        let colour = 0
        if (rgb && tile && !letter) {
          const at = i * 3
          colour = (quantised[rgb[at]] << 16) | (quantised[rgb[at+1]] << 8) | quantised[rgb[at+2]]
        }
        if (tile === shown[i] && (!rgb || colour === shownColour[i])) continue
        const x = xs[col], right = xs[col + 1]
        if (!tile) {
          if (shown[i]) clearRect(x, y, right - x, bottom - y)
          shown[i] = 0
          shownColour[i] = 0
          continue
        }
        shown[i] = tile
        shownColour[i] = colour
        let source: HTMLCanvasElement
        if (!original) source = strip!
        else if (letter) source = letterStrip!
        else if (colour === lastColour && lastStrip) source = lastStrip
        else {
          source = lastStrip = stripFor(colour)
          lastColour = colour
        }
        drawImage(source, sourceX[tile], 0, w, h, x, y, right - x, bottom - y)
      }
    }
  }
}
