import { colourSampler, composer, quantise, ramp, tiles } from './ascii.ts'

const letterColours: Record<string, string> = { R: '#ff0000', B: '#0000ff', Y: '#ffff00' }
const letterInks: Record<string, string> = { R: '#000', B: '#fff', Y: '#000' }
const letterStart = tiles.findIndex(({ style }) => style === 'letter')
const isLetterTile = new Uint8Array(tiles.length)
for (let i = letterStart; i < tiles.length; i++) isLetterTile[i] = 1
// Matches :root background in style.css. Opaque glyph pixels replace the
// cleared canvas background, while empty cells stay transparent over it.
const pageBackground = '#050705'
const quantised = Uint8Array.from({ length: 256 }, (_, i) => quantise(i))

type AtlasLayout = {
  columns: number, rows: number, width: number, height: number,
}

// Tiles wrap into rows so both atlas dimensions stay within MAX_TEXTURE_SIZE.
function atlasLayout(tileW: number, tileH: number, maxSize: number): AtlasLayout {
  if (!(maxSize > 0) || tileW > maxSize || tileH > maxSize)
    throw new Error('WebGL2 atlas tile exceeds the maximum texture size.')
  const columns = Math.min(tiles.length, Math.floor(maxSize / tileW))
  const rows = Math.ceil(tiles.length / columns)
  if (!columns || rows * tileH > maxSize)
    throw new Error('WebGL2 atlas exceeds the maximum texture size.')
  return { columns, rows, width: columns * tileW, height: rows * tileH }
}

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

function paintAtlas(tileW: number, tileH: number, hue: string, original: boolean, layout: AtlasLayout, touch: boolean) {
  const atlas = document.createElement('canvas')
  atlas.width = layout.width
  atlas.height = layout.height
  const pen = atlas.getContext('2d')!
  const compensation = touch ? cellCompensation(tileW, tileH) : 0
  if (!original) {
    pen.fillStyle = pageBackground
    pen.fillRect(0, 0, atlas.width, atlas.height)
  }
  pen.fillStyle = hue
  pen.textAlign = 'center'
  pen.textBaseline = 'middle'
  const size = Math.min(tileH, tileW * 1.65)
  const face = (scale: number, weight: string) => `${weight} ${size * scale}px Menlo, Consolas, monospace`
  tiles.forEach(({ glyph, style, level = 0, scale = 1, x = 0, y = 0 }, slot) => {
    const col = slot % layout.columns, row = (slot - col) / layout.columns
    const left = col * tileW, top = row * tileH
    const bright = level / (ramp.length - 1)
    pen.save()
    pen.beginPath()
    pen.rect(left, top, tileW, tileH)
    pen.clip()
    pen.font = face(scale, style === 'scene' ? 'normal' : 'bold')
    if (style === 'scene') pen.globalAlpha = .38 + .62 * bright
    if (style === 'thing') {
      // A tinted ground sets things apart from the scene without hiding their shading.
      pen.globalAlpha = .12 + .4 * bright * bright
      pen.fillRect(left, top, tileW, tileH)
      pen.globalAlpha = 1
    }
    if (style === 'letter') {
      if (original) {
        pen.fillStyle = letterColours[glyph]
        pen.fillRect(left, top, tileW, tileH)
        pen.fillStyle = letterInks[glyph]
      } else {
        pen.fillRect(left, top, tileW, tileH)
        pen.fillStyle = '#000'
      }
    }
    const text = (alpha: number) => {
      pen.globalAlpha = alpha
      pen.fillText(glyph, left + tileW * (scale / 2 - x), top + tileH * (scale / 2 - y), tileW * scale)
    }
    const alpha = pen.globalAlpha
    text(alpha)
    if (style !== 'letter' && compensation > 0)
      text(extraStrokeAlpha(alpha, compensation, bright, style === 'line'))
    pen.restore()
  })
  return atlas
}

function pictureSize(availableW: number, availableH: number, columns: number, rows: number, touch: boolean) {
  const maxW = Math.floor(availableW / columns)
  const maxH = Math.floor(availableH / rows)
  if (touch || !maxW || !maxH) {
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

function alignedAxis(origin: number, length: number, dpr: number) {
  const start = Math.ceil(origin * dpr)
  const available = Math.max(0, Math.floor((origin + length) * dpr) - start)
  const centre = (origin + length / 2) * dpr
  return {
    available,
    offset: (size: number) => (start + Math.round((available - size) / 2) + size / 2 - centre) / dpr,
  }
}

const vertexShader = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in uvec2 cell;
uniform int uColumns;
uniform int uRows;
uniform int uWidth;
uniform int uHeight;
flat out uint vTile;
flat out uint vColour;
out vec2 vLocal;
void main() {
  int id = gl_InstanceID;
  int col = id % uColumns;
  int row = id / uColumns;
  // Round cell edges to whole pixels so neighbouring quads meet exactly.
  float x0 = floor(float(col * uWidth) / float(uColumns) + .5);
  float x1 = floor(float((col + 1) * uWidth) / float(uColumns) + .5);
  float y0 = floor(float(row * uHeight) / float(uRows) + .5);
  float y1 = floor(float((row + 1) * uHeight) / float(uRows) + .5);
  vLocal = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));
  float px = mix(x0, x1, vLocal.x);
  float py = mix(y0, y1, vLocal.y);
  gl_Position = vec4(px / float(uWidth) * 2. - 1., 1. - py / float(uHeight) * 2., 0., 1.);
  vTile = cell.x;
  vColour = cell.y;
}`

const fragmentShader = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D uAtlas;
uniform int uTileW;
uniform int uTileH;
uniform int uAtlasColumns;
uniform int uLetterStart;
uniform int uOriginal;
uniform vec3 uPage;
flat in uint vTile;
flat in uint vColour;
in vec2 vLocal;
out vec4 outColor;
void main() {
  if (vTile == 0u) {
    outColor = vec4(0.);
    return;
  }
  int slot = int(vTile);
  ivec2 local = ivec2(
    clamp(int(vLocal.x * float(uTileW)), 0, uTileW - 1),
    clamp(int(vLocal.y * float(uTileH)), 0, uTileH - 1));
  ivec2 slotAt = ivec2(slot % uAtlasColumns, slot / uAtlasColumns);
  vec4 tex = texelFetch(uAtlas, slotAt * ivec2(uTileW, uTileH) + local, 0);
  if (uOriginal == 1) {
    if (int(vTile) >= uLetterStart) {
      outColor = vec4(tex.rgb, 1.);
      return;
    }
    vec3 colour = vec3(float((vColour >> 16u) & 255u), float((vColour >> 8u) & 255u), float(vColour & 255u)) / 255.;
    outColor = vec4(mix(uPage, colour, tex.a), 1.);
    return;
  }
  outColor = vec4(tex.rgb, 1.);
}`

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type)
  if (!shader) throw new Error('Could not create a WebGL2 shader.')
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? ''
    gl.deleteShader(shader)
    throw new Error('WebGL2 shader compilation failed · ' + log)
  }
  return shader
}

function checkGpu(gl: WebGL2RenderingContext, label: string) {
  const error = gl.getError()
  if (error) throw new Error(`${label} · 0x${error.toString(16)}`)
}

type GpuResources = {
  gl: WebGL2RenderingContext
  program: WebGLProgram
  buffer: WebGLBuffer
  vao: WebGLVertexArrayObject
  texture: WebGLTexture
}

const liveResources = new WeakMap<HTMLCanvasElement, GpuResources>()

// configure() creates a new renderer on the same canvas whenever the grid or
// theme changes. Release the previous GPU objects so repeated switches keep
// one live set instead of accumulating programs, buffers, VAOs and textures.
// Deleting a current program is deferred, so detach every binding before release.
function unbind(gl: WebGL2RenderingContext) {
  gl.useProgram(null)
  gl.bindVertexArray(null)
  gl.bindBuffer(gl.ARRAY_BUFFER, null)
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, null)
}

function release(resources: GpuResources) {
  const gl = resources.gl
  unbind(gl)
  gl.deleteProgram(resources.program)
  gl.deleteBuffer(resources.buffer)
  gl.deleteVertexArray(resources.vao)
  gl.deleteTexture(resources.texture)
}

// Terminal failures disable configure(), so drop the live renderer's GPU
// objects here while the context is still usable.
export function dispose(canvas: HTMLCanvasElement) {
  const resources = liveResources.get(canvas)
  if (!resources) return
  liveResources.delete(canvas)
  if (!resources.gl.isContextLost()) release(resources)
}

export function renderer(canvas: HTMLCanvasElement, columns: number, rows: number, hue: string, original = false) {
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: true, premultipliedAlpha: true })
  if (!gl) throw new Error('WebGL2 is unavailable. Use a browser that supports WebGL2.')
  const previous = liveResources.get(canvas)
  if (previous) {
    release(previous)
    liveResources.delete(canvas)
  }

  let program: WebGLProgram | undefined
  let buffer: WebGLBuffer | undefined
  let vao: WebGLVertexArrayObject | undefined
  let texture: WebGLTexture | undefined
  try {
    const maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE))
    if (!Number.isFinite(maxTextureSize) || maxTextureSize < 1)
      throw new Error('Could not determine the maximum WebGL2 texture size.')
    program = gl.createProgram() ?? undefined
    if (!program) throw new Error('Could not create a WebGL2 program.')
    const vertex = compile(gl, gl.VERTEX_SHADER, vertexShader)
    let fragment: WebGLShader
    try {
      fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentShader)
    } catch (error) {
      gl.deleteShader(vertex)
      throw error
    }
    gl.attachShader(program, vertex)
    gl.attachShader(program, fragment)
    gl.linkProgram(program)
    gl.deleteShader(vertex)
    gl.deleteShader(fragment)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error('WebGL2 program linking failed · ' + (gl.getProgramInfoLog(program) ?? ''))

    const uniforms = {
      columns: gl.getUniformLocation(program, 'uColumns'),
      rows: gl.getUniformLocation(program, 'uRows'),
      width: gl.getUniformLocation(program, 'uWidth'),
      height: gl.getUniformLocation(program, 'uHeight'),
      tileW: gl.getUniformLocation(program, 'uTileW'),
      tileH: gl.getUniformLocation(program, 'uTileH'),
      atlasColumns: gl.getUniformLocation(program, 'uAtlasColumns'),
      letterStart: gl.getUniformLocation(program, 'uLetterStart'),
      original: gl.getUniformLocation(program, 'uOriginal'),
      page: gl.getUniformLocation(program, 'uPage'),
      atlas: gl.getUniformLocation(program, 'uAtlas'),
    }
    gl.useProgram(program)
    gl.uniform1i(uniforms.columns, columns)
    gl.uniform1i(uniforms.rows, rows)
    gl.uniform1i(uniforms.letterStart, letterStart)
    gl.uniform1i(uniforms.original, original ? 1 : 0)
    gl.uniform1i(uniforms.atlas, 0)
    const page = [parseInt(pageBackground.slice(1, 3), 16), parseInt(pageBackground.slice(3, 5), 16),
      parseInt(pageBackground.slice(5, 7), 16)].map(channel => channel / 255)
    gl.uniform3f(uniforms.page, page[0], page[1], page[2])
    gl.disable(gl.DITHER)

    const cellData = new Uint32Array(columns * rows * 2)
    const previousData = new Uint32Array(columns * rows * 2)
    buffer = gl.createBuffer() ?? undefined
    if (!buffer) throw new Error('Could not create a WebGL2 buffer.')
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, cellData.byteLength, gl.DYNAMIC_DRAW)
    vao = gl.createVertexArray() ?? undefined
    if (!vao) throw new Error('Could not create a WebGL2 vertex array.')
    gl.bindVertexArray(vao)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribIPointer(0, 2, gl.UNSIGNED_INT, 8, 0)
    gl.vertexAttribDivisor(0, 1)

    texture = gl.createTexture() ?? undefined
    if (!texture) throw new Error('Could not create a WebGL2 texture.')
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    checkGpu(gl, 'WebGL2 GPU initialization failed')

    const compose = composer(columns, rows)
    const sampleColour = original ? colourSampler(columns, rows) : undefined
    let w = 1, h = 1
    let boostGamma = 1
    let boostTable: Uint8Array | undefined
    let previousBox: DOMRect | undefined
    let previousTouch = false
    let previousDpr = 0
    // A backing resize clears the canvas and changes tile dimensions, so the
    // next frame must re-upload every cell even if its tile data is unchanged.
    let forceUpload = true

    const gpu: GpuResources = { gl, program: program!, buffer: buffer!, vao: vao!, texture: texture! }
    liveResources.set(canvas, gpu)

    return (frame: Uint8Array, palette: Uint8Array, marks: Uint8Array) => {
      if (gl.isContextLost()) return
      const box = canvas.parentElement!.getBoundingClientRect()
      const dpr = devicePixelRatio
      const touch = canvas.ownerDocument?.documentElement.classList.contains('touch') ?? false
      const touchChanged = touch !== previousTouch
      if (!previousBox || touchChanged || dpr !== previousDpr || box.width !== previousBox.width ||
          box.height !== previousBox.height || box.left !== previousBox.left || box.top !== previousBox.top) {
        const x = alignedAxis(box.left, box.width, dpr)
        const y = alignedAxis(box.top, box.height, dpr)
        const { width, height } = pictureSize(x.available, y.available, columns, rows, touch)
        canvas.style.width = touch ? '' : `${width / dpr}px`
        canvas.style.height = touch ? '' : `${height / dpr}px`
        canvas.style.left = touch ? '' : `${x.offset(width)}px`
        canvas.style.top = touch ? '' : `${y.offset(height)}px`
        w = Math.ceil(width / columns)
        h = Math.ceil(height / rows)
        if (!width || !height) {
          previousBox = undefined
          return
        }
        if (original) {
          const gamma = originalGamma(touch ? cellCompensation(w, h) : 0)
          if (gamma !== boostGamma) {
            boostGamma = gamma
            boostTable = gamma > 1 ? originalBoostTable(gamma) : undefined
          }
        }
        // A touch toggle can keep the same picture size but changes the
        // compensation pass, so the atlas must be repainted and cells re-sent.
        if (!previousBox || touchChanged || width !== canvas.width || height !== canvas.height) {
          canvas.width = width
          canvas.height = height
          gl.viewport(0, 0, width, height)
          gl.useProgram(gpu.program)
          const layout = atlasLayout(w, h, maxTextureSize)
          const atlas = paintAtlas(w, h, original ? '#fff' : hue, original, layout, touch)
          gl.activeTexture(gl.TEXTURE0)
          gl.bindTexture(gl.TEXTURE_2D, gpu.texture)
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas)
          gl.uniform1i(uniforms.width, width)
          gl.uniform1i(uniforms.height, height)
          gl.uniform1i(uniforms.tileW, w)
          gl.uniform1i(uniforms.tileH, h)
          gl.uniform1i(uniforms.atlasColumns, layout.columns)
          checkGpu(gl, 'WebGL2 atlas upload failed')
          forceUpload = true
        }
        previousTouch = touch
        previousBox = box
        previousDpr = dpr
      }

      const cells = compose(frame, palette, marks)
      const rgb = sampleColour ? sampleColour(frame, palette) : undefined
      let changed = forceUpload
      for (let i = 0; i < columns * rows; i++) {
        const tile = cells[i]
        let colour = 0
        if (rgb && tile && isLetterTile[tile] !== 1) {
          const at = i * 3
          const r = quantised[rgb[at]], g = quantised[rgb[at + 1]], b = quantised[rgb[at + 2]]
          if (boostTable) {
            const row = Math.max(r, g, b) << 8
            colour = (boostTable[row + r] << 16) | (boostTable[row + g] << 8) | boostTable[row + b]
          } else {
            colour = (r << 16) | (g << 8) | b
          }
        }
        const at = i * 2
        cellData[at] = tile
        cellData[at + 1] = colour
        if (cellData[at] !== previousData[at] || cellData[at + 1] !== previousData[at + 1]) changed = true
      }
      if (changed) {
        gl.bindBuffer(gl.ARRAY_BUFFER, gpu.buffer)
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, cellData)
        previousData.set(cellData)
        forceUpload = false
      }
      gl.useProgram(gpu.program)
      gl.bindVertexArray(gpu.vao)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, gpu.texture)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, columns * rows)
    }
  } catch (error) {
    unbind(gl)
    if (program) gl.deleteProgram(program)
    if (buffer) gl.deleteBuffer(buffer)
    if (vao) gl.deleteVertexArray(vao)
    if (texture) gl.deleteTexture(texture)
    throw error
  }
}
