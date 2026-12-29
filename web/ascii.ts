export const ramp = ' .:;i+xXoO8#%@'
export function tone(light: number) {
  return Math.round(Math.sqrt(light / 255) * (ramp.length - 1))
}

// Express each pixel in columns × rows units so fractional edges stay exact.
export function sampler(columns: number, rows: number) {
  const offsets = [0], pixels: number[] = [], weights: number[] = []
  for (let top = 0; top < 200 * rows; top += 200) {
    for (let left = 0; left < 320 * columns; left += 320) {
      for (let y = Math.floor(top / rows); y * rows < top + 200; y++) {
        const h = Math.min(top + 200, (y + 1) * rows) - Math.max(top, y * rows)
        for (let x = Math.floor(left / columns); x * columns < left + 320; x++) {
          const w = Math.min(left + 320, (x + 1) * columns) - Math.max(left, x * columns)
          pixels.push(y * 320 + x)
          weights.push(w * h)
        }
      }
      offsets.push(pixels.length)
    }
  }
  const light = new Float32Array(256)
  const cells = new Float32Array(columns * rows)
  return (frame: Uint8Array, palette: Uint8Array) => {
    for (let i = 0; i < 256; i++) {
      light[i] = palette[i*4] * .2126 + palette[i*4+1] * .7152 + palette[i*4+2] * .0722
    }
    for (let i = 0; i < cells.length; i++) {
      let sum = 0
      for (let p = offsets[i]; p < offsets[i+1]; p++) sum += light[frame[pixels[p]]] * weights[p]
      cells[i] = sum / 64000
    }
    return cells
  }
}
