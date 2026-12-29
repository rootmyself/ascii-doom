export const ramp = ' .:;i+xXoO8#%@'
export function tone(light: number) {
  return Math.round(Math.sqrt(light / 255) * (ramp.length - 1))
}

// Express each pixel in columns × rows units so fractional edges stay exact.
function layout(columns: number, rows: number) {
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
  return { offsets, pixels, weights }
}

export function sampler(columns: number, rows: number, { offsets, pixels, weights } = layout(columns, rows)) {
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

// Glyph density already shows brightness, so lift each colour's value until its
// brightest channel is visible. Scaling all channels keeps hue and saturation.
const liftFloor = 0.62
export function lift(r: number, g: number, b: number, out: number[] = [0, 0, 0]) {
  const peak = Math.max(r, g, b)
  if (!peak) {
    out[0] = out[1] = out[2] = 0
    return out
  }
  const scale = Math.max(1, liftFloor * 255 / peak)
  out[0] = Math.min(255, Math.round(r * scale))
  out[1] = Math.min(255, Math.round(g * scale))
  out[2] = Math.min(255, Math.round(b * scale))
  return out
}

// 16-step levels (0–255 rounded) give 17 values per channel, close to 4 bits.
export function quantise(value: number) {
  return Math.min(255, Math.round(value / 16) * 16)
}

export function colourSampler(columns: number, rows: number, { offsets, pixels, weights } = layout(columns, rows)) {
  const cells = new Uint8Array(columns * rows * 3)
  const lifted = [0, 0, 0]
  return (frame: Uint8Array, palette: Uint8Array) => {
    for (let i = 0; i < columns * rows; i++) {
      let r = 0, g = 0, b = 0
      for (let p = offsets[i]; p < offsets[i+1]; p++) {
        const at = frame[pixels[p]] * 4, weight = weights[p]
        r += palette[at] * weight
        g += palette[at+1] * weight
        b += palette[at+2] * weight
      }
      lift(r / 64000, g / 64000, b / 64000, lifted)
      cells[i*3] = lifted[0]
      cells[i*3+1] = lifted[1]
      cells[i*3+2] = lifted[2]
    }
    return cells
  }
}

// Bytes of ad_marks(), as laid out by the engine (AD_MARK_*, AD_EDGE_* in r_draw.h):
// the low four bits say what the pixel shows, bits 4-6 the wall outline through it.
export const mark = {
  enemy: 1, item: 2, redKey: 3, blueKey: 4, yellowKey: 5, redDoor: 6, blueDoor: 7, yellowDoor: 8,
  flat: 0x10, rising: 0x20, falling: 0x30, vertical: 0x40, bottom: 0x50,
}
const letters = 'RBY'

// Every picture a cell can hold. A letter may span scale × scale cells; `x`/`y` say which one this is.
export type Tile = {
  glyph: string, style: 'scene' | 'thing' | 'line' | 'letter',
  level?: number, scale?: number, x?: number, y?: number,
}
const maxScale = 4
export const tiles: Tile[] = [
  ...[...ramp].map((glyph, level): Tile => ({ glyph, style: 'scene', level })),
  ...[...ramp].map((glyph, level): Tile => ({ glyph, style: 'thing', level })),
  ...[...'-/\\|_'].map((glyph): Tile => ({ glyph, style: 'line' })),
  ...[...letters].flatMap(glyph => [1, 2, 3, maxScale].flatMap(scale =>
    Array.from({ length: scale * scale }, (_, n): Tile =>
      ({ glyph, style: 'letter', scale, x: n % scale, y: Math.floor(n / scale) })))),
]
const thingTiles = ramp.length, lineTiles = 2 * ramp.length
const letterTiles = lineTiles + 5
// Tiles of the smaller scales come first, 1 + 4 + 9 + 16 = 30 for each letter.
const letterTile = (letter: number, scale: number) =>
  letterTiles + letter * 30 + (scale - 1) * scale * (2 * scale - 1) / 6
const underscore = 4

// Choose the tile of every cell: things first, then wall outlines, then the scene.
export function composer(columns: number, rows: number) {
  const parts = layout(columns, rows), { offsets, pixels, weights } = parts
  const sample = sampler(columns, rows, parts)
  const chosen = new Uint8Array(columns * rows)
  // 0, or 1 + index into `letters` of the key or door colour the cell belongs to.
  const colour = new Uint8Array(columns * rows)
  const stack: number[] = [], members: number[] = []
  // Finer grids have smaller cells, so letters span more of them to stay readable.
  const largest = Math.min(maxScale, Math.max(1, Math.round(columns / 80)))
  // Which component owns a cell; numbered from 1 in every frame.
  const owner = new Uint16Array(columns * rows)
  let owners = 0
  const stepX = Math.max(8, Math.round(columns / 13)), stepY = Math.max(4, Math.round(rows / 8))
  const luma = new Float32Array(256)
  const kinds = new Float32Array(16), edges = new Float32Array(8)

  function thingLevel(light: number) {
    return 5 + Math.round(tone(light) * (ramp.length - 6) / (ramp.length - 1))
  }

  // Letters sit on a sparse lattice centred on each connected key or door.
  function label(first: number) {
    const value = colour[first], id = ++owners
    let left = columns, right = 0, top = rows, bottom = 0
    const claim = (cell: number) => {
      colour[cell] = 0
      owner[cell] = id
      stack.push(cell)
    }
    members.length = 0
    claim(first)
    while (stack.length) {
      const cell = stack.pop()!, x = cell % columns, y = (cell - x) / columns
      members.push(cell)
      left = Math.min(left, x); right = Math.max(right, x)
      top = Math.min(top, y); bottom = Math.max(bottom, y)
      if (x && colour[cell - 1] === value) claim(cell - 1)
      if (x < columns - 1 && colour[cell + 1] === value) claim(cell + 1)
      if (colour[cell - columns] === value) claim(cell - columns)
      if (colour[cell + columns] === value) claim(cell + columns)
    }
    const fits = (cell: number, scale: number) => {
      if (cell % columns + scale > columns) return false
      for (let n = 0; n < scale * scale; n++) {
        if (owner[cell + n % scale + Math.floor(n / scale) * columns] !== id) return false
      }
      return true
    }
    // The largest letter that stays inside the silhouette; one cell always does.
    let scale = largest
    while (scale > 1 && !members.some(cell => fits(cell, scale))) scale--
    const middleX = (left + right + 1 - scale) / 2, middleY = (top + bottom + 1 - scale) / 2
    const originX = Math.round(middleX), originY = Math.round(middleY)
    const put = (cell: number) => {
      for (let n = 0; n < scale * scale; n++) {
        chosen[cell + n % scale + Math.floor(n / scale) * columns] = letterTile(value - 1, scale) + n
      }
    }
    let best = first, distance = Infinity, placed = false
    for (const cell of members) {
      if (!fits(cell, scale)) continue
      const x = cell % columns, y = (cell - x) / columns
      if ((x - originX) % stepX === 0 && (y - originY) % stepY === 0) {
        put(cell)
        placed = true
      }
      // A cell is about twice as tall as wide.
      const d = (x - middleX) ** 2 + 4 * (y - middleY) ** 2
      if (d < distance) { distance = d; best = cell }
    }
    if (!placed) put(best)
  }

  return (frame: Uint8Array, palette: Uint8Array, marks: Uint8Array) => {
    const cells = sample(frame, palette)
    let labelled = false
    for (let i = 0; i < 256; i++) {
      luma[i] = palette[i*4] * .2126 + palette[i*4+1] * .7152 + palette[i*4+2] * .0722
    }
    for (let i = 0; i < cells.length; i++) {
      chosen[i] = tone(cells[i])
      colour[i] = 0
      let any = 0
      for (let p = offsets[i]; p < offsets[i+1]; p++) any |= marks[pixels[p]]
      if (!any) continue

      kinds.fill(0)
      edges.fill(0)
      let things = 0, light = 0, height = 0
      for (let p = offsets[i]; p < offsets[i+1]; p++) {
        const pixel = pixels[p], value = marks[pixel], kind = value & 15, edge = value >> 4, weight = weights[p]
        kinds[kind] += weight
        if (kind && kind < mark.redDoor) {
          things += weight
          light += luma[frame[pixel]] * weight
        }
        edges[edge] += weight
        if (edge === 1 || edge === 5) height += Math.floor(pixel / 320) * weight
      }
      for (let c = 0; c < 3; c++) {
        // Keys are small, so a sliver counts; a door must own the cell.
        if (kinds[mark.redKey + c] >= 64000 * .2 || kinds[mark.redDoor + c] >= 64000 * .5) {
          colour[i] = c + 1
          labelled = true
        }
      }
      if (things >= 64000 * .35 || (colour[i] && things >= 64000 * .2)) {
        chosen[i] = thingTiles + thingLevel(light / things)
        continue
      }
      // An outline is one pixel thick: compare it with a full crossing of the cell.
      const upright = edges[mark.vertical >> 4] / (200 * columns)
      const level = edges[mark.flat >> 4] + edges[mark.bottom >> 4]
      const rising = edges[mark.rising >> 4], falling = edges[mark.falling >> 4]
      const across = (level + rising + falling) / (320 * rows)
      if (upright >= .5 && upright >= across) chosen[i] = lineTiles + 3
      else if (across >= .5) {
        if (rising > level && rising >= falling) chosen[i] = lineTiles + 1
        else if (falling > level) chosen[i] = lineTiles + 2
        else {
          const top = Math.floor(i / columns) * 200 / rows
          const place = (height / level + .5 - top) * rows / 200
          chosen[i] = lineTiles + (place > .6 ? underscore : 0)
        }
      }
    }
    if (labelled) {
      owner.fill(0)
      owners = 0
      for (let i = 0; i < colour.length; i++) if (colour[i]) label(i)
    }
    return chosen
  }
}
