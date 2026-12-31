import { colourSampler, composer, quantise, ramp, tiles } from './ascii.ts'

const letterColours: Record<string, string> = { R: '#ff0000', B: '#0000ff', Y: '#ffff00' }
const letterInks: Record<string, string> = { R: '#000', B: '#fff', Y: '#000' }
const quantised = Uint8Array.from({ length: 256 }, (_, i) => quantise(i))
const referenceGlyph = Math.min(23, 10 * 1.65)
const compensationGain = 1.6
const dimFloor = .25
const maxExtraAlpha = .95

// On touch screens small glyphs lose antialiased stroke coverage, so they get
// an extra pass of the same glyph (never a larger shape) until cells reach the
// 10×23 px default. Desktop cells are left uncompensated.
export function cellCompensation(tileW: number, tileH: number) {
  const glyph = Math.min(tileH, tileW * 1.65)
  return Math.max(0, Math.min(1, (referenceGlyph - glyph) / referenceGlyph))
}

// The extra pass leans on brighter scene levels so shading stays ordered.
// Line tiles are already full ink, so they share the brightest scene weight.
export function extraStrokeAlpha(alpha: number, compensation: number, bright: number, line: boolean) {
  const weight = line ? 1 : dimFloor + (1 - dimFloor) * bright * bright
  return Math.min(maxExtraAlpha, alpha * compensation * compensationGain * weight)
}

const originalGammaGain = 1.5

// lift() in ascii.ts already raises non-black palette peaks to ~158/255, but
// touch screens still look dim because tiny glyphs lose stroke coverage. Lift
// the peak value further on dense touch cells, keeping channel ratios intact.
export function originalGamma(compensation: number) {
  return 1 + Math.max(0, Math.min(1, compensation)) * originalGammaGain
}

// Maps already-rounded (peak << 8) | channel to the boosted byte value without
// a second 16-step quantise, so base hues and all peak levels stay distinct.
// Rebuilt only when the cell gamma changes, so each frame is a table lookup.
export function originalBoostTable(gamma: number) {
  const table = new Uint8Array(256 * 256)
  for (let peak = 1; peak < 256; peak++) {
    const scale = (peak / 255) ** (1 / gamma - 1)
    const row = peak << 8
    for (let channel = 0; channel <= peak; channel++)
      table[row + channel] = Math.min(255, Math.round(channel * scale))
  }
  return table
}

export function pixels(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas 2D unavailable')
  const image = context.createImageData(320, 200)
  return (frame: Uint8Array, palette: Uint8Array) => {
    for (let i = 0; i < frame.length; i++) {
      const p = frame[i] * 4
      image.data[i*4] = palette[p]
      image.data[i*4+1] = palette[p+1]
      image.data[i*4+2] = palette[p+2]
      image.data[i*4+3] = 255
    }
    context.putImageData(image, 0, 0)
  }
}

export function renderer(pre: HTMLPreElement, columns: number, rows: number, hue: string, original: boolean) {
  const compose = composer(columns, rows)
  const sample = original ? colourSampler(columns, rows) : undefined
  const lines = Array.from({length: rows}, () => document.createElement('div'))
  const previous: string[] = []
  pre.replaceChildren(...lines)
  pre.style.width = columns + 'ch'
  let compensation = -1
  let boost: Uint8Array | undefined
  let styles: string[] = []
  const runs = tiles.map(() => new Map<number,string>())
  return (frame: Uint8Array, palette: Uint8Array, marks: Uint8Array) => {
    const {width, height} = pre.parentElement!.getBoundingClientRect()
    const w = width / columns, h = height / rows
    const dpr = window.devicePixelRatio || 1
    const k = document.documentElement.classList.contains('touch') ? cellCompensation(w*dpr, h*dpr) : 0
    const transform = `scale(${width / pre.offsetWidth},${h / 20})`
    if (pre.style.transform !== transform) pre.style.transform = transform
    if (compensation !== k) {
      for (const cache of runs) cache.clear()
      compensation = k
      boost = k && original ? originalBoostTable(originalGamma(k)) : undefined
      styles = tiles.map(({style,glyph,level=0,scale=1,x=0,y=0}) => {
        if (style === 'letter') {
          const bg = original ? letterColours[glyph] : hue
          const ink = original ? letterInks[glyph] : '#000'
          return `<span class="letter" style="background:${bg};color:${ink}"><b style="transform:translate(${-x*100}%,${-y*100}%) scale(${scale})">`
        }
        const bright = level / (ramp.length - 1)
        const alpha = style === 'scene' ? .38 + .62 * bright : 1
        let css = style === 'scene' ? `color:rgb(VAR / ${alpha});` : 'font-weight:bold;color:rgb(VAR);'
        if (style === 'thing') css += `background:rgb(VAR / ${.12 + .4 * bright * bright});`
        if (k) css += `text-shadow:0 0 rgb(VAR / ${extraStrokeAlpha(alpha,k,bright,style==='line')});`
        return css
      })
    }
    const cells = compose(frame,palette,marks)
    const rgb = sample?.(frame,palette)
    const mono = parseInt(hue.slice(1),16)
    for (let row = 0; row < rows; row++) {
      let html = '', last = ''
      for (let i = row*columns; i < (row+1)*columns; i++) {
        const tile = cells[i], {glyph,style} = tiles[tile]
        // Spaces can share the previous run unless it paints a background.
        if (!tile && !last.includes('background')) {
          html += ' '
          continue
        }
        if (style === 'letter') {
          if (last) html += '</span>'
          last = ''
          html += styles[tile] + glyph + '</b></span>'
          continue
        }
        let colour = mono
        if (rgb && tile) {
          const r = quantised[rgb[i*3]], g = quantised[rgb[i*3+1]], b = quantised[rgb[i*3+2]]
          const base = Math.max(r,g,b) << 8
          colour = boost ? boost[base+r]<<16 | boost[base+g]<<8 | boost[base+b] : r<<16 | g<<8 | b
        }
        const cache = runs[tile]
        let css = cache.get(colour)
        if (!css) {
          const value = `${colour>>16} ${colour>>8 & 255} ${colour & 255}`
          css = styles[tile].replaceAll('VAR',value)
          cache.set(colour,css)
        }
        if (css !== last) {
          if (last) html += '</span>'
          html += '<span style="' + css + '">'
          last = css
        }
        html += glyph
      }
      if (last) html += '</span>'
      if (previous[row] !== html) {
        // Only fixed tile glyphs and numeric styles enter the markup.
        lines[row].innerHTML = html
        previous[row] = html
      }
    }
  }
}
