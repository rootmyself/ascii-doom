import { colourSampler, composer, tiles } from './ascii.ts'
import {
  alignedAxis, glyphTiles, isLetterTile, letterStart, letterTiles, pageBackground,
  paintStrip, pictureSize, quantised,
} from './render.ts'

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
  // Same rounded cell boundaries as xs/ys in render.ts.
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
  ivec2 local = ivec2(
    clamp(int(vLocal.x * float(uTileW)), 0, uTileW - 1),
    clamp(int(vLocal.y * float(uTileH)), 0, uTileH - 1));
  vec4 tex = texelFetch(uAtlas, ivec2(int(vTile) * uTileW + local.x, local.y), 0);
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
  if (!shader) throw new Error('WebGL2 셰이더를 만들지 못했습니다.')
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? ''
    gl.deleteShader(shader)
    throw new Error('WebGL2 셰이더 컴파일 실패 · ' + log)
  }
  return shader
}

// Builds one horizontal atlas of every tile: the white glyph mask plus the
// painted letter strip in the original theme, the hue strip in monochrome.
function tileAtlas(width: number, height: number, hue: string, original: boolean) {
  if (!original) return paintStrip(tiles, width, height, hue, false, pageBackground)
  const atlas = document.createElement('canvas')
  atlas.width = width * tiles.length
  atlas.height = height
  const pen = atlas.getContext('2d')!
  const mask = paintStrip(glyphTiles, width, height, '#fff', false)
  const letters = paintStrip(letterTiles, width, height, '#000', true)
  pen.drawImage(mask, 0, 0)
  pen.drawImage(letters, width * letterStart, 0)
  return atlas
}

export function renderer(canvas: HTMLCanvasElement, columns: number, rows: number, hue: string, original = false) {
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: true, premultipliedAlpha: true })
  if (!gl) throw new Error('WebGL2를 사용할 수 없습니다. WebGL2를 지원하는 브라우저에서 실행해 주세요.')

  const program = gl.createProgram()!
  const vertex = compile(gl, gl.VERTEX_SHADER, vertexShader)
  const fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentShader)
  gl.attachShader(program, vertex)
  gl.attachShader(program, fragment)
  gl.linkProgram(program)
  gl.deleteShader(vertex)
  gl.deleteShader(fragment)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error('WebGL2 프로그램 링크 실패 · ' + (gl.getProgramInfoLog(program) ?? ''))

  const uniforms = {
    columns: gl.getUniformLocation(program, 'uColumns'),
    rows: gl.getUniformLocation(program, 'uRows'),
    width: gl.getUniformLocation(program, 'uWidth'),
    height: gl.getUniformLocation(program, 'uHeight'),
    tileW: gl.getUniformLocation(program, 'uTileW'),
    tileH: gl.getUniformLocation(program, 'uTileH'),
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
  const buffer = gl.createBuffer()!
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, cellData.byteLength, gl.DYNAMIC_DRAW)
  const vao = gl.createVertexArray()!
  gl.bindVertexArray(vao)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribIPointer(0, 2, gl.UNSIGNED_INT, 8, 0)
  gl.vertexAttribDivisor(0, 1)

  const atlasTexture = gl.createTexture()!
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, atlasTexture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

  const compose = composer(columns, rows)
  const sampleColour = original ? colourSampler(columns, rows) : undefined
  let w = 1, h = 1
  let previousBox: DOMRect | undefined
  let previousDpr = 0
  // A backing resize clears the canvas and changes tile dimensions, so the
  // next frame must re-upload every cell even if its tile data is unchanged.
  let forceUpload = true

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
        gl.viewport(0, 0, width, height)
        gl.useProgram(program)
        const atlas = tileAtlas(w, h, hue, original)
        gl.activeTexture(gl.TEXTURE0)
        gl.bindTexture(gl.TEXTURE_2D, atlasTexture)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas)
        gl.uniform1i(uniforms.width, width)
        gl.uniform1i(uniforms.height, height)
        gl.uniform1i(uniforms.tileW, w)
        gl.uniform1i(uniforms.tileH, h)
        forceUpload = true
      }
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
        colour = (quantised[rgb[at]] << 16) | (quantised[rgb[at + 1]] << 8) | quantised[rgb[at + 2]]
      }
      const at = i * 2
      cellData[at] = tile
      cellData[at + 1] = colour
      if (cellData[at] !== previousData[at] || cellData[at + 1] !== previousData[at + 1]) changed = true
    }
    if (changed) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, cellData)
      previousData.set(cellData)
      forceUpload = false
    }
    gl.useProgram(program)
    gl.bindVertexArray(vao)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, atlasTexture)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, columns * rows)
  }
}
