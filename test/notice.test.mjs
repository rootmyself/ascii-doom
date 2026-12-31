import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ROOT, makeTempDir } from './helpers.mjs'
import { fakeWebGL2 } from './webgl-mock.mjs'

const engineSource = `
export function message(m) { return m.message ?? '' }
export function start(file) { return globalThis.__noticeStart(file) }
`
// A temp copy of main.ts with a double engine.ts keeps main tests working
// without module loader hooks that need a newer Node 22 minor release.
const modules = makeTempDir('ascii-notice-')
// 임시 디렉터리도 ESM 패키지 범위를 갖게 해 상위 package.json 설정과 무관하게 .ts 모듈을 읽는다.
writeFileSync(join(modules.dir, 'package.json'), '{"type":"module"}')
for (const name of ['main.ts', 'touch.ts', 'render.ts', 'ascii.ts', 'input.ts', 'session.ts', 'audio.ts'])
  writeFileSync(join(modules.dir, name), readFileSync(join(ROOT, 'web', name)))
writeFileSync(join(modules.dir, 'engine.ts'), engineSource)

const old = {
  document: globalThis.document, window: globalThis.window, fetch: globalThis.fetch,
  devicePixelRatio: globalThis.devicePixelRatio,
  requestAnimationFrame: globalThis.requestAnimationFrame,
  cancelAnimationFrame: globalThis.cancelAnimationFrame,
  noticeStart: globalThis.__noticeStart,
}
globalThis.devicePixelRatio = 1
after(() => {
  for (const [key, value] of Object.entries(old)) {
    const name = key === 'noticeStart' ? '__noticeStart' : key
    if (value === undefined) delete globalThis[name]
    else globalThis[name] = value
  }
  modules.cleanup()
})

function fakeEngine(overrides = {}) {
  const heap = new Uint8Array(200000)
  return {
    HEAPU8: heap, message: '',
    _ad_key() {}, _ad_mouse() {},
    _ad_tick() { return 0 },
    _ad_state() { return 0 },
    _ad_framebuffer() { return 0 },
    _ad_palette() { return 64000 },
    _ad_marks() { return 65024 },
    _ad_message() { return 0 },
    UTF8ToString() { return '' },
    ...overrides,
  }
}

function setupMain(gl, view = { width: 960, height: 800 }) {
  const listeners = {}
  const canvas = {
    hidden: false, width: 0, height: 0, style: {}, contextRequests: 0,
    parentElement: { getBoundingClientRect: () => ({ left: 0, top: 0, ...view }) },
    getContext(type) {
      assert.equal(type, 'webgl2')
      canvas.contextRequests++
      return gl
    },
    addEventListener(type, fn) { (listeners[type] ??= []).push(fn) },
    requestPointerLock() {},
  }
  const status = { textContent: 'Loading game…' }
  const restart = { hidden: true, blur() {} }
  const picker = { value: '', files: null, blur() {} }
  const panel = { hidden: false }
  const output = { textContent: '' }
  const elements = { canvas, section: panel, p: status, 'section button': restart, input: picker, output }
  const sound = Array.from({ length: 2 }, () => ({
    setAttribute(name, value) { this[name] = value },
  }))
  const document = {
    querySelectorAll(selector) { return selector === '[data-sound]' ? sound : [] },
    hidden: false, pointerLockElement: null, fullscreenElement: null,
    documentElement: { style: { setProperty() {} } },
    querySelector(selector) { return elements[selector] },
    createElement(tag) {
      assert.equal(tag, 'canvas')
      const pen = {
        fillStyle: '#000', globalAlpha: 1, font: '', textAlign: 'start', textBaseline: 'middle',
        save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, fillRect() {}, fillText() {},
      }
      return { width: 0, height: 0, getContext(type) { assert.equal(type, '2d'); return pen } }
    },
    exitPointerLock() {},
  }
  const frames = new Map()
  const startCalls = [], pendingStarts = []
  let nextFrameId = 1, scheduledCount = 0
  globalThis.document = document
  globalThis.window = {}
  globalThis.requestAnimationFrame = fn => {
    const id = nextFrameId++
    frames.set(id, fn)
    scheduledCount++
    return id
  }
  globalThis.cancelAnimationFrame = id => { frames.delete(id) }
  globalThis.__noticeStart = file => {
    startCalls.push(file)
    return new Promise((resolve, reject) => { pendingStarts.push({ resolve, reject }) })
  }
  return {
    sound, canvas, panel, status, restart, picker, output, startCalls,
    pendingFrames() { return frames.size },
    scheduledCount() { return scheduledCount },
    peekFrame() { return frames.values().next().value },
    runFrame(now) {
      const first = frames.entries().next().value
      if (!first) throw new Error('no scheduled frame')
      frames.delete(first[0])
      first[1](now)
    },
    resolveStart(engine) { pendingStarts.shift()?.resolve(engine) },
    rejectStart(error) { pendingStarts.shift()?.reject(error) },
    key(code) {
      const event = { code, repeat: false, target: null, metaKey: false, preventDefault() {} }
      globalThis.window.onkeydown(event)
    },
    dispatch(type, event) {
      for (const fn of listeners[type] ?? []) fn(event)
    },
    listeners(type) { return listeners[type] ?? [] },
  }
}

function importMain(name) {
  return import(pathToFileURL(join(modules.dir, 'main.ts')).href + `?case=${name}`)
}

const tick = () => new Promise(resolve => setImmediate(resolve))

test('both sound buttons reflect saved mute and toggle together without restarting', async () => {
  const env = setupMain(fakeWebGL2().gl)
  const audio = await import(pathToFileURL(join(modules.dir, 'audio.ts')).href)
  audio.setMuted(true)
  await importMain('sound')
  function check(on) {
    assert.equal(audio.muted(), !on)
    for (const button of env.sound) {
      assert.equal(button.textContent, on ? 'Sound: On' : 'Sound: Off')
      assert.equal(button['aria-pressed'], String(on))
    }
  }
  check(false)
  env.sound[0].onclick({ detail: 0 })
  check(true)
  env.sound[1].onclick({ detail: 0 })
  check(false)
  assert.equal(env.startCalls.length, 1)
  audio.setMuted(false)
})

test('WebGL2 unavailable at startup shows a notice, hides restart and blocks load', async () => {
  const env = setupMain(null)
  await importMain('unavailable')
  assert.match(env.status.textContent, /WebGL2/)
  assert.match(env.status.textContent, /Reload/)
  assert.equal(env.restart.hidden, true)
  assert.equal(env.canvas.hidden, true)
  assert.equal(env.panel.hidden, false)
  assert.equal(env.canvas.contextRequests, 1)
  assert.equal(env.startCalls.length, 0)
  assert.equal(env.scheduledCount(), 0)

  const notice = env.status.textContent
  env.key('BracketLeft')
  env.picker.files = [{ name: 'other.wad' }]
  env.picker.onchange()
  env.restart.onclick()
  await tick()
  assert.equal(env.status.textContent, notice)
  assert.equal(env.canvas.contextRequests, 1)
  assert.equal(env.startCalls.length, 0)
  assert.equal(env.canvas.hidden, true)
  assert.equal(env.restart.hidden, true)
})

test('renderer failure on a later grid switch shows a notice and blocks a late successful load', async () => {
  const { gl, record } = fakeWebGL2()
  const env = setupMain(gl)
  await importMain('switch')
  assert.equal(env.canvas.contextRequests, 1)
  assert.match(env.output.textContent, /240×75/)
  assert.equal(env.startCalls.length, 1)

  gl.failLinkOnce = true
  env.key('BracketRight')
  assert.equal(env.canvas.contextRequests, 2)
  assert.match(env.status.textContent, /Reload/)
  assert.equal(env.restart.hidden, true)
  assert.equal(env.canvas.hidden, true)
  assert.equal(env.panel.hidden, false)
  assert.deepEqual(gl.liveCounts(), { program: 0, buffer: 0, vao: 0, texture: 0 })
  assert.equal(record.deferredProgramDeletes, 0)

  const notice = env.status.textContent
  env.key('BracketLeft')
  env.picker.files = [{ name: 'other.wad' }]
  env.picker.onchange()
  env.restart.onclick()
  await tick()
  assert.equal(env.canvas.contextRequests, 2)
  assert.equal(env.startCalls.length, 1)
  assert.equal(env.status.textContent, notice)
  assert.equal(env.scheduledCount(), 0)

  env.resolveStart(fakeEngine())
  await tick()
  assert.equal(env.status.textContent, notice)
  assert.equal(env.canvas.hidden, true)
  assert.equal(env.panel.hidden, false)
  assert.equal(env.restart.hidden, true)
  assert.equal(env.scheduledCount(), 0)
  assert.equal(env.pendingFrames(), 0)
})

test('webglcontextlost shows a notice, requests no restore and stays disabled', async () => {
  const { gl, record } = fakeWebGL2()
  const env = setupMain(gl)
  await importMain('lost')
  assert.equal(env.canvas.contextRequests, 1)
  assert.equal(env.startCalls.length, 1)
  assert.equal(env.listeners('webglcontextlost').length, 1)

  record.lost = true
  let prevented = 0
  env.dispatch('webglcontextlost', { preventDefault() { prevented++ } })
  assert.equal(prevented, 0)
  assert.match(env.status.textContent, /context/)
  assert.match(env.status.textContent, /Reload/)
  assert.equal(env.restart.hidden, true)
  assert.equal(env.canvas.hidden, true)
  assert.equal(env.panel.hidden, false)

  const notice = env.status.textContent
  env.key('BracketLeft')
  env.picker.files = [{ name: 'other.wad' }]
  env.picker.onchange()
  env.restart.onclick()
  await tick()
  assert.equal(env.canvas.contextRequests, 1)
  assert.equal(env.startCalls.length, 1)
  assert.equal(env.status.textContent, notice)
  assert.equal(env.pendingFrames(), 0)

  env.rejectStart(new Error('offline'))
  await tick()
  assert.equal(env.status.textContent, notice)
  assert.equal(env.pendingFrames(), 0)
})

test('context loss after a scheduled game frame cancels it and blocks redraw or reschedule', async () => {
  const { gl, record } = fakeWebGL2()
  const env = setupMain(gl)
  await importMain('lost-frame')
  env.resolveStart(fakeEngine())
  await tick()
  assert.equal(env.pendingFrames(), 1)
  assert.equal(env.scheduledCount(), 1)
  const stale = env.peekFrame()
  assert.ok(stale)

  record.lost = true
  let prevented = 0
  env.dispatch('webglcontextlost', { preventDefault() { prevented++ } })
  assert.equal(prevented, 0)
  assert.equal(env.pendingFrames(), 0)
  assert.match(env.status.textContent, /context/)
  assert.match(env.status.textContent, /Reload/)
  assert.equal(env.restart.hidden, true)
  assert.equal(env.canvas.hidden, true)
  assert.equal(env.panel.hidden, false)
  const notice = env.status.textContent

  stale(1000)
  assert.equal(env.pendingFrames(), 0)
  assert.equal(env.scheduledCount(), 1)
  assert.equal(record.draws.length, 0)
  assert.equal(record.uploads.length, 0)
  assert.equal(record.atlases.length, 0)
  assert.equal(env.status.textContent, notice)
})

test('draw failure in the loop shows the terminal notice while engine errors keep restart', async () => {
  const { gl, record, live } = fakeWebGL2()
  const env = setupMain(gl)
  await importMain('draw-fail')
  env.resolveStart(fakeEngine())
  await tick()
  assert.equal(env.pendingFrames(), 1)

  gl.nextError = gl.OUT_OF_MEMORY
  env.runFrame(0)
  assert.equal(env.pendingFrames(), 1)
  env.runFrame(100)
  assert.match(env.status.textContent, /atlas upload failed/)
  assert.match(env.status.textContent, /Reload/)
  assert.equal(env.restart.hidden, true)
  assert.equal(env.canvas.hidden, true)
  assert.equal(env.panel.hidden, false)
  assert.equal(env.pendingFrames(), 0)
  assert.equal(record.atlases.length, 1)
  assert.deepEqual(gl.liveCounts(), { program: 0, buffer: 0, vao: 0, texture: 0 })
  assert.equal(live.shader.size, 0)
  assert.equal(record.deferredProgramDeletes, 0)
  assert.equal(record.program, null)
  assert.equal(record.boundVao, null)
  assert.equal(record.boundBuffer, null)
  assert.equal(record.boundTexture, null)

  const second = fakeWebGL2()
  const env2 = setupMain(second.gl)
  await importMain('engine-fail')
  env2.resolveStart(fakeEngine({ _ad_tick() { return 2 } }))
  await tick()
  assert.equal(env2.pendingFrames(), 1)
  env2.runFrame(0)
  env2.runFrame(100)
  assert.match(env2.status.textContent, /An engine error occurred/)
  assert.doesNotMatch(env2.status.textContent, /Reload/)
  assert.equal(env2.restart.hidden, false)
  assert.equal(env2.pendingFrames(), 0)
})

test('an atlas layout that cannot fit in MAX_TEXTURE_SIZE shows the same reload notice', async () => {
  const { gl, record } = fakeWebGL2({ maxTextureSize: 16 })
  const env = setupMain(gl)
  await importMain('layout-fail')
  env.resolveStart(fakeEngine())
  await tick()
  assert.equal(env.pendingFrames(), 1)
  env.runFrame(0)
  env.runFrame(100)
  assert.match(env.status.textContent, /atlas exceeds the maximum texture size/)
  assert.match(env.status.textContent, /Reload/)
  assert.equal(env.restart.hidden, true)
  assert.equal(env.canvas.hidden, true)
  assert.equal(env.panel.hidden, false)
  assert.equal(env.pendingFrames(), 0)
  assert.equal(record.atlases.length, 0)
})

test('hybrid canvas accepts mouse lock after touch but ignores touch clicks', async () => {
  const env = setupMain(fakeWebGL2().gl)
  await importMain('hybrid')
  env.resolveStart(fakeEngine())
  await tick()
  document.documentElement.classList = { contains: name => name === 'touch' }
  let locks = 0
  env.canvas.requestPointerLock = () => { locks++ }
  env.dispatch('pointerdown', { pointerType: 'touch' })
  env.canvas.onclick({ pointerType: 'touch' })
  env.canvas.onclick({ sourceCapabilities: { firesTouchEvents: true } })
  assert.equal(locks, 0)
  env.dispatch('pointerdown', { pointerType: 'mouse' })
  env.canvas.onclick({ pointerType: 'mouse' })
  assert.equal(locks, 1)
  env.dispatch('pointerdown', { pointerType: 'touch' })
  env.canvas.onclick({})
  assert.equal(locks, 1)
  env.dispatch('pointerdown', { pointerType: 'mouse' })
  env.canvas.onclick({})
  assert.equal(locks, 2)
})

test('interleaved canvas clicks resolve their own source and retire pending pointers', async () => {
  const env = setupMain(fakeWebGL2().gl)
  await importMain('interleaved')
  env.resolveStart(fakeEngine())
  await tick()
  let locks = 0
  env.canvas.requestPointerLock = () => { locks++ }
  const down = (pointerId, pointerType) => env.dispatch('pointerdown', { pointerId, pointerType })
  const click = (event, expected) => {
    env.canvas.onclick(event)
    assert.equal(locks, expected)
  }
  down(2, 'touch')
  down(1, 'mouse')
  click({ pointerType: 'touch', pointerId: 2 }, 0)
  click({ pointerId: 1 }, 1)
  down(1, 'mouse')
  down(3, 'touch')
  click({ pointerType: 'mouse', pointerId: 1 }, 2)
  click({ pointerId: 3 }, 2)
  down(4, 'touch')
  down(1, 'mouse')
  click({ pointerId: 4 }, 2)
  click({ pointerId: 1 }, 3)
  down(1, 'mouse')
  down(5, 'touch')
  click({ pointerId: 1 }, 4)
  click({ sourceCapabilities: { firesTouchEvents: true } }, 4)
  down(6, 'touch')
  down(1, 'mouse')
  click({}, 4)
  click({}, 4)
  env.dispatch('pointercancel', { pointerId: 6 })
  click({}, 5)
  down(7, 'touch')
  click({ sourceCapabilities: { firesTouchEvents: false } }, 6)
  env.dispatch('pointercancel', { pointerId: 7 })
  click({}, 7)
  down(8, 'touch')
  window.onblur()
  click({}, 8)
  down(9, 'touch')
  click({ pointerId: 99 }, 8)
  click({ pointerId: 9 }, 8)
  click({}, 9)
  down(10, 'touch')
  document.onpointerup({ pointerId: 10 })
  await new Promise(resolve => setTimeout(resolve, 550))
  click({}, 10)
})

for (const firstDown of [1, 2]) {
  for (const firstClick of [1, 2]) {
    test(`sourceless clicks stay blocked with pending touch (down ${firstDown}, click ${firstClick})`, async () => {
      const env = setupMain(fakeWebGL2().gl)
      await importMain(`pending-${firstDown}-${firstClick}`)
      env.resolveStart(fakeEngine())
      await tick()
      let locks = 0
      env.canvas.requestPointerLock = () => { locks++ }
      for (const pointerId of [firstDown, 3 - firstDown])
        env.dispatch('pointerdown', { pointerId, pointerType: pointerId === 1 ? 'mouse' : 'touch' })
      for (const pointerId of [firstClick, 3 - firstClick]) {
        document.onpointerup({ pointerId })
        env.canvas.onclick({})
        assert.equal(locks, 0)
      }
      env.canvas.onclick({ pointerType: 'mouse' })
      assert.equal(locks, 1)
    })
  }
}
