import { colourSampler, composer, quantise, ramp, tiles } from './ascii.ts'

const letterColours: Record<string, string> = { R: '#ff0000', B: '#0000ff', Y: '#ffff00' }
const letterInks: Record<string, string> = { R: '#000', B: '#fff', Y: '#000' }
export const letterStart = tiles.findIndex(({ style }) => style === 'letter')
export const glyphTiles = tiles.slice(0, letterStart)
export const letterTiles = tiles.slice(letterStart)
export const isLetterTile = new Uint8Array(tiles.length)
for (let i = letterStart; i < tiles.length; i++) isLetterTile[i] = 1
// Matches :root background in style.css. Opaque strips replace old cells with
// one drawImage instead of a separate clearRect, while looking identical over
// the transparent canvas.
export const pageBackground = '#050705'
export const quantised = Uint8Array.from({ length: 256 }, (_, i) => quantise(i))

// Colour strips hold 33 glyph tiles each. At 1440px DPR2 the measured peak
// working set is about 165 strips (4.1 MB) at 240×75 and 118 strips (1.7 MB) at
// 320×100; turning through 160 frames touches 266/167 strips (6.6/2.5 MB).
// 16 MiB holds 672 strips at 240×75 DPR2 and 1149 at 320×100, over 2× the
// whole-turn working set, so a frame does not thrash while memory stays bounded.
export const stripBudget = 16 * 1024 * 1024

export function paintStrip(list: typeof tiles, width: number, height: number, hue: string, original: boolean, background?: string) {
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

export function pictureSize(availableW: number, availableH: number, columns: number, rows: number) {
  const maxW = Math.floor(availableW / columns)
  const maxH = Math.floor(availableH / rows)
  if (!maxW || !maxH) {
    const scale = Math.min(availableW / 4, availableH / 3)
    return { width: Math.round(4 * scale), height: Math.round(3 * scale) }
  }

  // 허용 범위의 최대 높이는 너비와 함께 줄어들므로 가장 넓은 유효 너비에서 끝낸다.
  let best = { width: 0, height: 0 }
  let bestError = Infinity
  for (let w = maxW; w >= 1; w--) {
    const width = columns * w
    for (let h = maxH; h >= 1; h--) {
      const height = rows * h
      const error = Math.abs(3 * width - 4 * height) / (4 * height)
      if (error <= .05) return { width, height }
      if (error < bestError || (error === bestError && width * height > best.width * best.height)) {
        best = { width, height }
        bestError = error
      }
      if (3 * width > 4 * height) break
    }
  }
  return best
}

export function alignedAxis(origin: number, length: number, dpr: number) {
  const start = Math.ceil(origin * dpr)
  const available = Math.max(0, Math.floor((origin + length) * dpr) - start)
  const centre = (origin + length / 2) * dpr
  return {
    available,
    offset: (size: number) => (start + Math.round((available - size) / 2) + size / 2 - centre) / dpr,
  }
}

export function renderer(canvas: HTMLCanvasElement, columns: number, rows: number, hue: string, original = false, budget = stripBudget) {
  const ctx = canvas.getContext('2d')!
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
  let w = 1, h = 1
  let previousBox: DOMRect | undefined
  let previousDpr = 0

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
    const box = canvas.parentElement!.getBoundingClientRect()
    const dpr = devicePixelRatio
    if (!previousBox || dpr !== previousDpr || box.width !== previousBox.width ||
        box.height !== previousBox.height || box.left !== previousBox.left || box.top !== previousBox.top) {
      const x = alignedAxis(box.left, box.width, dpr)
      const y = alignedAxis(box.top, box.height, dpr)
      const { width, height } = pictureSize(x.available, y.available, columns, rows)
      canvas.style.width = `${width / dpr}px`
      canvas.style.height = `${height / dpr}px`
      canvas.style.left = `${x.offset(width)}px`
      canvas.style.top = `${y.offset(height)}px`
      w = Math.ceil(width / columns)
      h = Math.ceil(height / rows)
      if (!width || !height) {
        previousBox = undefined
        return
      }
      if (!previousBox || width !== canvas.width || height !== canvas.height) {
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
        for (let col = 0; col <= columns; col++) xs[col] = Math.round(col * width / columns)
        for (let row = 0; row <= rows; row++) ys[row] = Math.round(row * height / rows)
      }
      previousBox = box
      previousDpr = dpr
    }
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
