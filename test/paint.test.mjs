import { grids } from '../web/session.ts'
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import * as rendererModule from '../web/render.ts'
const { renderer } = rendererModule
import { mark, lift, quantise } from '../web/ascii.ts'

const blank = () => ({
  frame: new Uint8Array(64000), palette: new Uint8Array(1024), marks: new Uint8Array(64000),
})

function fillCell(frame, value, col, row, columns = 80, rows = 25) {
  const x0 = Math.floor(col * 320 / columns), x1 = Math.floor((col + 1) * 320 / columns)
  const y0 = Math.floor(row * 200 / rows), y1 = Math.floor((row + 1) * 200 / rows)
  for (let y = y0; y < y1; y++) frame.fill(value, y * 320 + x0, y * 320 + x1)
}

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

test('cell compensation scales with cell pixel size and leaves 10×23 and larger cells unchanged', () => {
  const cellCompensation = rendererModule.cellCompensation
  assert.equal(typeof cellCompensation, 'function')
  assert.equal(cellCompensation(10, 23), 0)
  assert.equal(cellCompensation(12, 30), 0)
  assert.equal(cellCompensation(31, 71), 0)
  assert.equal(cellCompensation(10, 20), 0)
  for (const [width, height] of [[1, 1], [4, 3], [5, 6], [7, 8], [7, 11], [9, 17]]) {
    const value = cellCompensation(width, height)
    assert.ok(value > 0 && value <= 1, `${width}×${height}`)
  }
  assert.ok(cellCompensation(4, 3) >= cellCompensation(5, 6))
  assert.ok(cellCompensation(5, 6) > cellCompensation(7, 8))
  assert.ok(cellCompensation(7, 8) > cellCompensation(7, 17))
  // Once the width caps the glyph, extra cell height no longer changes it.
  assert.equal(cellCompensation(5, 10), cellCompensation(5, 20))
})

test('compensated scene levels keep strict ordering at full compensation k=1', () => {
  const extraStrokeAlpha = rendererModule.extraStrokeAlpha
  assert.equal(typeof extraStrokeAlpha, 'function')
  const combined = []
  for (let level = 0; level < 14; level++) {
    const bright = level / 13
    const alpha = .38 + .62 * bright
    const extra = extraStrokeAlpha(alpha, 1, bright, false)
    assert.ok(extra > 0 && extra < 1, `extra alpha level ${level}: ${extra}`)
    combined.push(1 - (1 - alpha) * (1 - extra))
  }
  for (let level = 1; level < combined.length; level++)
    assert.ok(combined[level] > combined[level - 1], `combined alpha level ${level}`)
  for (const level of [11, 12]) assert.ok(combined[level] < 1, `level ${level} collapsed to 1`)
  assert.ok(combined[12] > combined[11])
  assert.equal(combined[13], 1)
  assert.equal(extraStrokeAlpha(1, 1, 0, true), extraStrokeAlpha(1, 1, 1, false))
})

test('original boost table stays bounded and preserves hue, black and shading order', () => {
  const { originalGamma, originalBoostTable, cellCompensation } = rendererModule
  assert.equal(typeof originalBoostTable, 'function')
  assert.equal(originalGamma(0), 1)
  assert.ok(originalGamma(cellCompensation(4, 10)) > originalGamma(cellCompensation(7, 8)))
  assert.ok(originalGamma(cellCompensation(7, 8)) > 1)
  const gamma = originalGamma(cellCompensation(5, 6))
  assert.ok(gamma > 1.5 && gamma <= 2.1, `gamma ${gamma}`)
  const table = originalBoostTable(gamma)
  const lookup = (r, g, b) => {
    const row = Math.max(r, g, b) << 8
    return [table[row + r], table[row + g], table[row + b]]
  }
  assert.deepEqual(lookup(0, 0, 0), [0, 0, 0])
  const [r, g, b] = lookup(160, 80, 48)
  assert.ok(r >= 192 && r <= 224, `dark-mid peak ${r}`)
  assert.ok(Math.abs(g / r - .5) < .02)
  assert.ok(Math.abs(b / r - .3) < .02)
  assert.ok(r < 255 && g < 255 && b < 255)
  const greys = [64, 128, 192, 240, 255].map(v => lookup(v, v, v)[0])
  for (let i = 1; i < greys.length; i++) assert.ok(greys[i] > greys[i - 1], `grey order ${i}`)
  assert.equal(greys[4], 255)
  const levels = [...Array.from({ length: 16 }, (_, i) => i * 16), 255]
  const peaks = levels.map(v => lookup(v, v, v)[0])
  for (let i = 1; i < peaks.length; i++) assert.ok(peaks[i] > peaks[i - 1], `peak level ${levels[i]}`)
  assert.equal(new Set(peaks).size, levels.length)
})

function display(columns = 80, rows = 25, original = true) {
  const view = { width: 390, height: 292.5, touch: false }
  globalThis.window = { devicePixelRatio: 1 }
  globalThis.document = {
    documentElement: { classList: { contains: name => name === 'touch' && view.touch } },
    createElement(tag) {
      assert.equal(tag, 'div')
      return { writes: 0, set innerHTML(value) { this.html = value; this.writes++ } }
    },
  }
  const pre = {
    style: {}, offsetWidth: columns * 10,
    parentElement: { getBoundingClientRect: () => view },
    replaceChildren(...lines) { this.lines = lines },
  }
  const create = () => renderer(pre, columns, rows, '#73ff91', original)
  const render = create()
  const draw = ({frame, palette, marks}) => render(frame, palette, marks)
  return { pre, view, draw, create, html: () => pre.lines.map(line => line.html).join('\n') }
}
after(() => { delete globalThis.document; delete globalThis.window })

test('DOM rows preserve unchanged nodes, merge runs and place glyphs in row-major order', () => {
  for (const original of [true,false]) {
    const { draw, pre, create } = display(80,25,original)
    const scene = blank()
    scene.palette.set([255,255,255],4)
    draw(scene)
    draw(scene)
    assert.ok(pre.lines.every(line => line.writes === 1))
    fillBlock(scene.frame,1,3,5,4,1)
    draw(scene)
    assert.deepEqual(pre.lines.map(line => line.writes), Array.from({length:25},(_,i) => i === 5 ? 2 : 1))
    const row = pre.lines[5].html
    assert.equal(row.replace(/<[^>]+>/g,''), '   @@@@' + ' '.repeat(73))
    assert.equal(row.match(/<span/g).length, 1)
    assert.ok(row.includes(original ? '255 255 255' : '115 255 145'))
    const old = pre.lines
    create()
    assert.equal(pre.lines.length,25)
    assert.ok(pre.lines.every(line => !old.includes(line)))
  }
})

test('all grids fit fractional, tiny and restored sizes without rewriting unchanged rows', () => {
  for (const [cols,rows] of grids) {
    const { draw, pre, view } = display(cols,rows)
    for (const width of [1024, 79.25, 601.75, 6000]) {
      view.width = width
      view.height = width*.75
      draw(blank())
      assert.equal(pre.style.width, cols+'ch')
      assert.equal(pre.style.transform, 'scale(' + width/pre.offsetWidth + ',' + view.height/rows/20 + ')')
      assert.equal(pre.lines.length, rows)
      assert.ok(pre.lines.every(line => line.html.length === cols && line.writes === 1))
    }
  }
})

test('fixed key and door inks, backgrounds and clipped multi-cell letter coordinates', () => {
  for (const original of [true,false]) {
    for (const [cols,rows] of grids) {
      const { draw, html } = display(cols,rows,original)
      const scene = letterScene()
      for (const delta of [0,3]) {
        if (delta) scene.marks.forEach((m,i) => { if (m) scene.marks[i] += delta })
        draw(scene)
        const text = html()
        const scale = Math.round(cols/80)
        for (const [glyph,bg,ink] of [['R','#ff0000','#000'],['B','#0000ff','#fff'],['Y','#ffff00','#000']]) {
          for (let x=0;x<scale;x++) for (let y=0;y<scale;y++)
            assert.ok(text.includes('background:'+(original ? bg : '#73ff91')+';color:'+(original ? ink : '#000')+
              '"><b style="transform:translate('+(-100*x)+'%,'+(-100*y)+'%) scale('+scale+')">'+glyph+'</b>'))
        }
      }
    }
  }
})

test('Original palette changes update quantised lifted colours, thing tints and outlines', () => {
  const { draw, html, pre } = display()
  const scene = blank()
  scene.frame.fill(1)
  fillCell(scene.marks,mark.enemy,0,0)
  fillCell(scene.marks,mark.item,1,1)
  fillCell(scene.marks,mark.vertical,2,2)
  for (const rgb of [[80,40,24],[240,80,32]]) {
    scene.palette.set(rgb,4)
    draw(scene)
    const colour = lift(...rgb).map(quantise).join(' ')
    assert.ok(html().includes('color:rgb('+colour+' / '))
    for (const row of [0,1]) assert.ok(pre.lines[row].html.includes('background:rgb('+colour+' / '))
    assert.match(pre.lines[2].html, />\|<\/span>/)
  }
})

test('runtime touch and DPR update small-cell shadows and Original gamma only', () => {
  for (const original of [true,false]) {
    const { draw, html, view } = display(80,25,original)
    const scene = letterScene()
    scene.palette.set([80,40,24],4)
    draw(scene)
    const desktop = html()
    assert.doesNotMatch(desktop,/text-shadow/)
    assert.ok(desktop.includes(original ? '160 80 48' : '115 255 145'))
    view.touch = true
    draw(scene)
    assert.match(html(),/text-shadow:0 0/)
    assert.doesNotMatch(html(),/class="letter"[^>]*text-shadow/)
    if (original) assert.doesNotMatch(html(),/160 80 48/)
    else assert.match(html(),/115 255 145/)
    window.devicePixelRatio = 3
    draw(scene)
    assert.equal(html(),desktop)
    window.devicePixelRatio = 1
    view.width = 800
    view.height = 600
    draw(scene)
    assert.equal(html(),desktop)
  }
})

test('phone-sized cells give mid, bright and line glyphs meaningful extra alpha', () => {
  const k = rendererModule.cellCompensation(5,6)
  const mid = rendererModule.extraStrokeAlpha(.38+.62*7/13,k,7/13,false)
  const bright = rendererModule.extraStrokeAlpha(1,k,1,false)
  const line = rendererModule.extraStrokeAlpha(1,k,0,true)
  assert.ok(mid >= .25 && bright >= .8 && line >= .8 && line >= bright-.05)
})

test('2D renderer requires context and reuses opaque 320×200 image across palette changes', () => {
  assert.throws(() => rendererModule.pixels({ getContext: () => null }), /Canvas 2D/)
  const data = new Uint8ClampedArray(256000)
  const image = {data}
  let frames = 0, allocations = 0
  const draw = rendererModule.pixels({ getContext(type) {
    assert.equal(type,'2d')
    return {
      createImageData(w,h) { assert.deepEqual([w,h],[320,200]); allocations++; return image },
      putImageData(out,x,y) { assert.equal(out,image); assert.deepEqual([x,y],[0,0]); frames++ },
    }
  } })
  const {frame,palette} = blank()
  frame[63999] = 255
  for (const red of [15,128]) {
    palette.set([red,22,33,0],1020)
    draw(frame,palette)
    assert.deepEqual([...data.slice(-4)],[red,22,33,255])
    assert.deepEqual([...data.slice(0,4)],[0,0,0,255])
  }
  assert.equal(allocations,1)
  assert.equal(frames,2)
})
