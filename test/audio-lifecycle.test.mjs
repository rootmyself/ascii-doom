import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ROOT, makeTempDir } from './helpers.mjs'
import { fakeWebGL2 } from './webgl-mock.mjs'

const saved = {
  window: globalThis.window,
  document: globalThis.document,
  localStorage: globalThis.localStorage,
  devicePixelRatio: globalThis.devicePixelRatio,
  requestAnimationFrame: globalThis.requestAnimationFrame,
  cancelAnimationFrame: globalThis.cancelAnimationFrame,
  start: globalThis.__audioStart,
}
const tempDirs = []
let audioCase = 0

after(() => {
  globalThis.window = saved.window
  globalThis.document = saved.document
  globalThis.localStorage = saved.localStorage
  globalThis.devicePixelRatio = saved.devicePixelRatio
  globalThis.requestAnimationFrame = saved.requestAnimationFrame
  globalThis.cancelAnimationFrame = saved.cancelAnimationFrame
  globalThis.__audioStart = saved.start
  for (const dir of tempDirs) dir.cleanup()
})

function makeStorage() {
  const store = new Map()
  globalThis.localStorage = {
    getItem: key => store.has(key) ? store.get(key) : null,
    setItem: (key, value) => { store.set(key, String(value)) },
  }
}

class FakeAudioContext {
  static initialState = 'running'
  static refuseResume = false
  static reset() {
    FakeAudioContext.initialState = 'running'
    FakeAudioContext.refuseResume = false
    FakeAudioContext.instances = []
    FakeAudioContext.sources = []
  }

  constructor(options) {
    this.sampleRate = options?.sampleRate
    this.state = FakeAudioContext.initialState
    this.currentTime = 0
    this.destination = {}
    this.resumeCalls = 0
    this.suspendCalls = 0
    FakeAudioContext.instances.push(this)
  }

  createGain() {
    return { gain: { value: 1 }, connect() {} }
  }

  createBuffer(channels, frames) {
    const data = Array.from({ length: channels }, () => new Float32Array(frames))
    return { getChannelData: channel => data[channel] }
  }

  createBufferSource() {
    const source = {
      buffer: null, onended: null, stopped: 0,
      connect() {}, disconnect() {}, start() {}, stop() { this.stopped++ },
    }
    FakeAudioContext.sources.push(source)
    return source
  }

  resume() {
    this.resumeCalls++
    if (FakeAudioContext.refuseResume) return Promise.reject(new Error('refused'))
    this.state = 'running'
    return Promise.resolve()
  }

  suspend() {
    this.suspendCalls++
    this.state = 'suspended'
    return Promise.resolve()
  }
}

async function freshAudio() {
  FakeAudioContext.reset()
  makeStorage()
  globalThis.window = { AudioContext: FakeAudioContext }
  audioCase++
  return import(`../web/audio.ts?lifecycle=${audioCase}=${Date.now()}`)
}

function fakeEngine(overrides = {}) {
  return {
    _ad_audio_reset() {},
    _ad_audio_render() { return 0 },
    ...overrides,
  }
}

test('first unlock resets queued engine audio even when the new context is already running', async () => {
  FakeAudioContext.initialState = 'running'
  const audio = await freshAudio()
  let resets = 0
  audio.attach(fakeEngine({ _ad_audio_reset() { resets++ } }))
  assert.equal(resets, 0)

  audio.unlock()
  assert.equal(resets, 1, 'first unlock must drop sounds queued before any gesture')
  const ctx = FakeAudioContext.instances.at(-1)
  assert.equal(ctx.state, 'running')

  audio.unlock()
  assert.equal(resets, 1, 'later gestures while running must not reset audio')
})

test('audio exception in pump is logged once, disables output, and retries after engine restart', async () => {
  const audio = await freshAudio()
  const errors = []
  const originalError = console.error
  console.error = (...args) => { errors.push(args) }
  try {
    let renderCalls = 0
    audio.attach(fakeEngine({
      _ad_audio_render() { renderCalls++; throw new Error('render failed') },
    }))
    audio.unlock()
    assert.doesNotThrow(() => audio.pump())
    assert.doesNotThrow(() => audio.pump())
    assert.equal(renderCalls, 1, 'disabled audio must not retry on every frame')
    assert.equal(errors.length, 1, 'audio failure must be logged exactly once')

    let restartedCalls = 0
    audio.attach(fakeEngine({ _ad_audio_render() { restartedCalls++; return 0 } }))
    audio.pump()
    assert.equal(restartedCalls, 1, 'a later engine restart must retry audio')
  } finally {
    console.error = originalError
  }
})

test('resume resumes unlocked audio after hide/show unless muted or never unlocked', async () => {
  const audio = await freshAudio()
  audio.resume()
  assert.equal(FakeAudioContext.instances.length, 0, 'must not create a context before unlock')

  audio.attach(fakeEngine())
  audio.unlock()
  const ctx = FakeAudioContext.instances.at(-1)
  assert.equal(ctx.state, 'running')

  audio.suspend()
  assert.equal(ctx.state, 'suspended')
  audio.resume()
  assert.equal(ctx.resumeCalls, 1)
  assert.equal(ctx.state, 'running')

  audio.setMuted(true)
  audio.suspend()
  assert.equal(ctx.state, 'suspended')
  const before = ctx.resumeCalls
  audio.resume()
  assert.equal(ctx.resumeCalls, before, 'muted audio must stay suspended')
  assert.equal(ctx.state, 'suspended')

  audio.setMuted(false)
  audio.unlock()
  assert.equal(ctx.state, 'running')
})

function writeModules() {
  const dir = makeTempDir('ascii-audio-lifecycle-')
  tempDirs.push(dir)
  writeFileSync(join(dir.dir, 'package.json'), '{"type":"module"}')
  for (const name of ['main.ts', 'touch.ts', 'render.ts', 'ascii.ts', 'input.ts', 'session.ts', 'audio.ts'])
    writeFileSync(join(dir.dir, name), readFileSync(join(ROOT, 'web', name)))
  writeFileSync(join(dir.dir, 'engine.ts'), `
export function message(m) { return m.message ?? '' }
export function start(file) { return globalThis.__audioStart(file) }
`)
  return dir.dir
}

function setupMain() {
  const gl = fakeWebGL2().gl
  const listeners = {}
  const canvas = {
    hidden: false, width: 0, height: 0, style: {},
    parentElement: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 800 }) },
    getContext(type) {
      assert.equal(type, 'webgl2')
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
  const pendingStarts = []
  let nextFrameId = 1
  globalThis.document = document
  globalThis.window = { AudioContext: FakeAudioContext }
  globalThis.devicePixelRatio = 1
  globalThis.requestAnimationFrame = fn => {
    const id = nextFrameId++
    frames.set(id, fn)
    return id
  }
  globalThis.cancelAnimationFrame = id => { frames.delete(id) }
  globalThis.__audioStart = () => new Promise((resolve, reject) => { pendingStarts.push({ resolve, reject }) })
  const dir = writeModules()
  return {
    dir, canvas, status, restart, pendingFrames: () => frames.size,
    peekFrame() {
      const first = frames.entries().next().value
      if (!first) throw new Error('no scheduled frame')
      return first[1]
    },
    runFrame(now) {
      const first = frames.entries().next().value
      if (!first) throw new Error('no scheduled frame')
      frames.delete(first[0])
      first[1](now)
    },
    resolveStart(engine) { pendingStarts.shift()?.resolve(engine) },
    importAudio() { return import(pathToFileURL(join(dir, 'audio.ts')).href) },
    importMain() { return import(pathToFileURL(join(dir, 'main.ts')).href + `?case=${Date.now()}=${Math.random()}`) },
  }
}

const tick = () => new Promise(resolve => setImmediate(resolve))

function playableEngine(overrides = {}) {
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
    _ad_audio_reset() {},
    _ad_audio_render() { return 0 },
    ...overrides,
  }
}

test('game loop keeps running when audio throws and a restart retries audio', async () => {
  makeStorage()
  const env = setupMain()
  const audio = await env.importAudio()
  await env.importMain()
  let calls = 0
  env.resolveStart(playableEngine({
    _ad_audio_render() { calls++; throw new Error('boom') },
  }))
  await tick()
  assert.equal(env.pendingFrames(), 1)
  audio.unlock()

  const errors = []
  const originalError = console.error
  console.error = (...args) => { errors.push(args) }
  try {
    env.runFrame(0)
    env.runFrame(100)
  } finally {
    console.error = originalError
  }
  assert.equal(calls, 1)
  assert.equal(errors.length, 1)
  assert.equal(env.pendingFrames(), 1, 'game loop must keep scheduling frames')
  assert.doesNotMatch(env.status.textContent, /Game error/)

  let restarted = 0
  env.restart.onclick()
  await tick()
  env.resolveStart(playableEngine({
    _ad_audio_render() { restarted++; return 0 },
  }))
  await tick()
  env.runFrame(200)
  assert.equal(restarted, 1, 'restart must retry audio output')
})

test('showing the tab resumes previously unlocked audio without a gesture', async () => {
  makeStorage()
  const env = setupMain()
  const audio = await env.importAudio()
  await env.importMain()
  env.resolveStart(playableEngine())
  await tick()
  audio.unlock()
  const ctx = FakeAudioContext.instances.at(-1)
  assert.equal(ctx.state, 'running')

  document.hidden = true
  document.onvisibilitychange()
  assert.equal(ctx.state, 'suspended')
  assert.equal(env.pendingFrames(), 0)

  document.hidden = false
  document.onvisibilitychange()
  assert.equal(ctx.state, 'running')
  assert.equal(ctx.resumeCalls, 1)
  assert.equal(env.pendingFrames(), 1)

  audio.setMuted(true)
  document.hidden = true
  document.onvisibilitychange()
  assert.equal(ctx.state, 'suspended')
  document.hidden = false
  document.onvisibilitychange()
  assert.equal(ctx.state, 'suspended', 'muted audio must not resume')
  assert.equal(ctx.resumeCalls, 1)
})
