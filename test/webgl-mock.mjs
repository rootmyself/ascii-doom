export function fakeWebGL2({ maxTextureSize = 8192 } = {}) {
  const record = {
    draws: [], uploads: [], atlases: [], viewports: [], uniforms: {}, getErrors: [],
    bufferBytes: 0, lost: false, deleted: 0, deferredProgramDeletes: 0,
    program: null, boundVao: null, boundBuffer: null, boundTexture: null,
  }
  const live = {
    program: new Set(), buffer: new Set(), vao: new Set(), texture: new Set(), shader: new Set(),
  }
  let next = 1
  let currentProgram = null
  const pendingProgramDeletes = new Set()
  const token = kind => {
    const value = { kind, id: next++ }
    live[kind].add(value)
    return value
  }
  const remove = (kind, value) => {
    if (!live[kind].delete(value)) throw new Error(`mock: ${kind} is not live`)
    record.deleted++
  }
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4, DITHER: 5,
    ARRAY_BUFFER: 6, DYNAMIC_DRAW: 7, UNSIGNED_INT: 8, TEXTURE0: 9, TEXTURE_2D: 10,
    TEXTURE_MIN_FILTER: 11, TEXTURE_MAG_FILTER: 12, TEXTURE_WRAP_S: 13, TEXTURE_WRAP_T: 14,
    NEAREST: 15, CLAMP_TO_EDGE: 16, RGBA: 17, UNSIGNED_BYTE: 18, TRIANGLE_STRIP: 19,
    MAX_TEXTURE_SIZE: 20, NO_ERROR: 0, OUT_OF_MEMORY: 0x0505,
    maxTextureSize, nextError: 0,
    failLinkOnce: false, failTextureOnce: false,
    createShader() { return token('shader') },
    shaderSource() {},
    compileShader() {},
    getShaderParameter(shader, parameter) {
      if (parameter !== gl.COMPILE_STATUS) throw new Error('mock: unexpected shader parameter')
      return true
    },
    getShaderInfoLog() { return '' },
    deleteShader(shader) { remove('shader', shader) },
    createProgram() { return token('program') },
    attachShader() {},
    linkProgram() {},
    getProgramParameter(program, parameter) {
      if (parameter !== gl.LINK_STATUS) throw new Error('mock: unexpected program parameter')
      if (gl.failLinkOnce) {
        gl.failLinkOnce = false
        return false
      }
      return true
    },
    getProgramInfoLog() { return 'link failed' },
    getUniformLocation(program, name) { return { program, name } },
    useProgram(program) {
      if (currentProgram !== program) {
        if (currentProgram && pendingProgramDeletes.delete(currentProgram)) remove('program', currentProgram)
        currentProgram = program
      }
      record.program = program
    },
    uniform1i(location, value) { record.uniforms[location.name] = value },
    uniform1f(location, value) { record.uniforms[location.name] = value },
    uniform3f(location, ...values) { record.uniforms[location.name] = values },
    disable(capability) { record.disabled = capability },
    getParameter(parameter) {
      if (parameter !== gl.MAX_TEXTURE_SIZE) throw new Error('mock: unexpected gl parameter')
      return gl.maxTextureSize
    },
    getError() {
      const error = gl.nextError
      gl.nextError = 0
      record.getErrors.push(error)
      return error
    },
    createBuffer() { return token('buffer') },
    bindBuffer(target, buffer) { record.boundBuffer = buffer },
    bufferData(target, bytes) { record.bufferBytes = bytes },
    bufferSubData(target, offset, data) { record.uploads.push(Uint32Array.from(data)) },
    createVertexArray() { return token('vao') },
    bindVertexArray(vao) { record.boundVao = vao },
    enableVertexAttribArray() {},
    vertexAttribIPointer() {},
    vertexAttribDivisor() {},
    createTexture() {
      if (gl.failTextureOnce) {
        gl.failTextureOnce = false
        return null
      }
      return token('texture')
    },
    activeTexture() {},
    bindTexture(target, texture) { record.boundTexture = texture },
    texParameteri() {},
    texImage2D(target, level, internalFormat, format, type, source) { record.atlases.push(source) },
    viewport(x, y, width, height) { record.viewports.push([x, y, width, height]) },
    drawArraysInstanced(mode, first, count, instances) {
      record.draws.push({ mode, first, count, instances })
    },
    isContextLost() { return record.lost },
    deleteProgram(program) {
      if (program === currentProgram) {
        record.deferredProgramDeletes++
        pendingProgramDeletes.add(program)
      } else {
        remove('program', program)
      }
    },
    deleteBuffer(buffer) { remove('buffer', buffer) },
    deleteVertexArray(vao) { remove('vao', vao) },
    deleteTexture(texture) { remove('texture', texture) },
    liveCounts() {
      return Object.fromEntries(Object.entries(live).filter(([kind]) => kind !== 'shader').map(([kind, set]) => [kind, set.size]))
    },
  }
  return { gl, record, live }
}
