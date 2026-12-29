import { composer, ramp, tiles } from './ascii.ts'

function atlas(width: number, height: number, hue: string) {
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
      pen.fillRect(width * i, 0, width, height)
      pen.fillStyle = '#000'
    }
    pen.fillText(glyph, width * (i - x + scale / 2), height * (scale / 2 - y), width * scale)
    pen.restore()
  })
  return strip
}

export function renderer(canvas: HTMLCanvasElement, columns: number, rows: number, hue: string) {
  const ctx = canvas.getContext('2d')!
  const compose = composer(columns, rows)
  const shown = new Uint8Array(columns * rows)
  let strip: HTMLCanvasElement
  return (frame: Uint8Array, palette: Uint8Array, marks: Uint8Array) => {
    const box = canvas.getBoundingClientRect()
    const width = Math.round(box.width * devicePixelRatio)
    const height = Math.round(box.height * devicePixelRatio)
    const w = Math.ceil(width / columns), h = Math.ceil(height / rows)
    if (!width || !height) return
    if (!strip || width !== canvas.width || height !== canvas.height) {
      canvas.width = width
      canvas.height = height
      strip = atlas(w, h, hue)
      ctx.imageSmoothingEnabled = false
      ctx.clearRect(0, 0, width, height)
      shown.fill(0)
    }
    const cells = compose(frame, palette, marks)
    for (let row = 0; row < rows; row++) {
      const y = Math.round(row * height / rows)
      const bottom = Math.round((row + 1) * height / rows)
      for (let col = 0; col < columns; col++) {
        const i = row * columns + col
        const tile = cells[i]
        if (tile === shown[i]) continue
        const x = Math.round(col * width / columns)
        const right = Math.round((col + 1) * width / columns)
        if (shown[i]) ctx.clearRect(x, y, right - x, bottom - y)
        shown[i] = tile
        if (tile) ctx.drawImage(strip, tile * w, 0, w, h, x, y, right - x, bottom - y)
      }
    }
  }
}
