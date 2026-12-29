import { ramp, sampler, tone } from './ascii.ts'

function atlas(width: number, height: number, hue: string) {
  const strip = document.createElement('canvas')
  strip.width = width * ramp.length
  strip.height = height
  const pen = strip.getContext('2d')!
  pen.fillStyle = hue
  pen.font = `${Math.min(height, width * 1.65)}px Menlo, Consolas, monospace`
  pen.textAlign = 'center'
  pen.textBaseline = 'middle'
  for (let i = 1; i < ramp.length; i++) {
    pen.save()
    pen.beginPath()
    pen.rect(width * i, 0, width, height)
    pen.clip()
    pen.globalAlpha = .38 + .62 * i / (ramp.length - 1)
    pen.fillText(ramp[i], width * (i + .5), height * .5, width)
    pen.restore()
  }
  return strip
}

export function renderer(canvas: HTMLCanvasElement, columns: number, rows: number, hue: string) {
  const ctx = canvas.getContext('2d')!
  const sample = sampler(columns, rows)
  let strip: HTMLCanvasElement
  return (frame: Uint8Array, palette: Uint8Array) => {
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
    }
    const cells = sample(frame, palette)
    ctx.clearRect(0, 0, width, height)
    for (let row = 0; row < rows; row++) {
      const y = Math.round(row * height / rows)
      const bottom = Math.round((row + 1) * height / rows)
      for (let col = 0; col < columns; col++) {
        const i = row * columns + col
        const level = tone(cells[i])
        if (!level) continue
        const x = Math.round(col * width / columns)
        const right = Math.round((col + 1) * width / columns)
        ctx.drawImage(strip, level * w, 0, w, h, x, y, right - x, bottom - y)
      }
    }
  }
}
