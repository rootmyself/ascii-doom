import { colourSampler, composer, quantise, ramp, tiles } from './ascii.ts'

const letterColours: Record<string, string> = { R: '#ff0000', B: '#0000ff', Y: '#ffff00' }

function atlas(width: number, height: number, hue: string, original = false) {
  const strip = document.createElement('canvas')
  strip.width = width * tiles.length
  strip.height = height
  const pen = strip.getContext('2d')!
  pen.fillStyle = hue
  pen.textAlign = 'center'
  pen.textBaseline = 'middle'
  const size = Math.min(height, width * 1.65)
  const face = (scale: number, weight: string) => `${weight} ${size * scale}px Menlo, Consolas, monospace`
  tiles.forEach(({ glyph, style, level = 0, scale = 1, x = 0, y = 0 }, i) => {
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
      if (original) pen.fillStyle = letterColours[glyph]
      pen.fillRect(width * i, 0, width, height)
      pen.fillStyle = '#000'
    }
    pen.fillText(glyph, width * (i - x + scale / 2), height * (scale / 2 - y), width * scale)
    pen.restore()
  })
  return strip
}

export function renderer(canvas: HTMLCanvasElement, columns: number, rows: number, hue: string, original = false) {
  const ctx = canvas.getContext('2d')!
  const compose = composer(columns, rows)
  const sampleColour = original ? colourSampler(columns, rows) : undefined
  const shown = new Uint8Array(columns * rows)
  const shownColour = new Uint32Array(columns * rows)
  const strips = new Map<number, HTMLCanvasElement>()
  let strip: HTMLCanvasElement | undefined
  let ready = false
  let w = 1, h = 1

  function stripFor(colour: number) {
    let cached = strips.get(colour)
    if (cached) return cached
    const r = colour >> 16 & 255, g = colour >> 8 & 255, b = colour & 255
    cached = atlas(w, h, `rgb(${r},${g},${b})`, true)
    // Older strips stay on screen; they are rebuilt only if a cell changes again.
    if (strips.size >= 512) {
      const oldest = strips.keys().next().value
      if (oldest !== undefined) strips.delete(oldest)
    }
    strips.set(colour, cached)
    return cached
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
      if (original) strips.clear()
      else strip = atlas(w, h, hue)
      ctx.imageSmoothingEnabled = false
      ctx.clearRect(0, 0, width, height)
      shown.fill(0)
      shownColour.fill(0)
      ready = true
    }
    const cells = compose(frame, palette, marks)
    const rgb = original ? sampleColour!(frame, palette) : undefined
    for (let row = 0; row < rows; row++) {
      const y = Math.round(row * height / rows)
      const bottom = Math.round((row + 1) * height / rows)
      for (let col = 0; col < columns; col++) {
        const i = row * columns + col
        const tile = cells[i]
        let colour = 0
        if (rgb && tile && tiles[tile].style !== 'letter') {
          const at = i * 3
          colour = (quantise(rgb[at]) << 16) | (quantise(rgb[at+1]) << 8) | quantise(rgb[at+2])
        }
        if (tile === shown[i] && (!rgb || colour === shownColour[i])) continue
        const x = Math.round(col * width / columns)
        const right = Math.round((col + 1) * width / columns)
        if (shown[i]) ctx.clearRect(x, y, right - x, bottom - y)
        shown[i] = tile
        shownColour[i] = colour
        if (tile) {
          const source = original ? stripFor(colour) : strip!
          ctx.drawImage(source, tile * w, 0, w, h, x, y, right - x, bottom - y)
        }
      }
    }
  }
}
