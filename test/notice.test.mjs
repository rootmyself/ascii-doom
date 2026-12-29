import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ROOT } from './helpers.mjs'
import { fakeWebGL2 } from './webgl-mock.mjs'

const old = {
  document: globalThis.document, window: globalThis.window, fetch: globalThis.fetch,
  devicePixelRatio: globalThis.devicePixelRatio,
  requestAnimationFrame: globalThis.requestAnimationFrame,
  cancelAnimationFrame: globalThis.cancelAnimationFrame,
}
globalThis.devicePixelRatio = 1
after(() => {
  for (const [key, value] of Object.entries(old)) {
    if (value === undefined) delete globalThis[key]
    else globalThis[key] = value
  }
})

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
  const status = { textContent: '게임을 불러오는 중…' }
  const restart = { hidden: true, blur() {} }
  const picker = { value: '', files: null, blur() {} }
  const panel = { hidden: false }
  const output = { textContent: '' }
  const elements = { canvas, section: panel, p: status, button: restart, input: picker, output }
  const document = {
    hidden: false, pointerLockElement: null, fullscreenElement: null,
    documentElement: { style: { setProperty() {} } },
    querySelector(selector) { return elements[selector] },
    exitPointerLock() {},
  }
  const scheduled = [], fetchCalls = []
  let pending
  globalThis.document = document
  globalThis.window = {}
  globalThis.requestAnimationFrame = fn => (scheduled.push(fn), scheduled.length)
  globalThis.cancelAnimationFrame = () => {}
  globalThis.fetch = url => {
    fetchCalls.push(url)
    return new Promise((resolve, reject) => { pending = { resolve, reject } })
  }
  void elements
  return {
    canvas, panel, status, restart, picker, output, scheduled, fetchCalls,
    key(code) {
      const event = { code, repeat: false, target: null, metaKey: false, preventDefault() {} }
      globalThis.window.onkeydown(event)
    },
    dispatch(type, event) {
      for (const fn of listeners[type] ?? []) fn(event)
    },
    listeners(type) { return listeners[type] ?? [] },
    reject(error) { pending?.reject(error) },
  }
}

function importMain(name) {
  return import(pathToFileURL(join(ROOT, 'web', 'main.ts')).href + `?case=${name}`)
}

const tick = () => new Promise(resolve => setImmediate(resolve))

test('WebGL2 unavailable at startup shows a notice, hides restart and blocks load', async () => {
  const env = setupMain(null)
  await importMain('unavailable')
  assert.match(env.status.textContent, /WebGL2/)
  assert.match(env.status.textContent, /새로고침/)
  assert.equal(env.restart.hidden, true)
  assert.equal(env.canvas.hidden, true)
  assert.equal(env.panel.hidden, false)
  assert.equal(env.canvas.contextRequests, 1)
  assert.equal(env.fetchCalls.length, 0)
  assert.equal(env.scheduled.length, 0)

  const notice = env.status.textContent
  env.key('BracketLeft')
  env.picker.files = [{ name: 'other.wad' }]
  env.picker.onchange()
  env.restart.onclick()
  await tick()
  assert.equal(env.status.textContent, notice)
  assert.equal(env.canvas.contextRequests, 1)
  assert.equal(env.fetchCalls.length, 0)
  assert.equal(env.canvas.hidden, true)
  assert.equal(env.restart.hidden, true)
})

test('renderer failure on a later grid switch shows a notice and disables the page', async () => {
  const { gl } = fakeWebGL2()
  const env = setupMain(gl)
  await importMain('switch')
  assert.equal(env.canvas.contextRequests, 1)
  assert.match(env.output.textContent, /240×75/)
  assert.equal(env.fetchCalls.length, 1)

  gl.failLinkOnce = true
  env.key('BracketRight')
  assert.equal(env.canvas.contextRequests, 2)
  assert.match(env.status.textContent, /새로고침/)
  assert.equal(env.restart.hidden, true)
  assert.equal(env.canvas.hidden, true)
  assert.equal(env.panel.hidden, false)
  assert.deepEqual(gl.liveCounts(), { program: 0, buffer: 0, vao: 0, texture: 0 })

  const notice = env.status.textContent
  env.key('BracketLeft')
  env.picker.files = [{ name: 'other.wad' }]
  env.picker.onchange()
  env.restart.onclick()
  await tick()
  assert.equal(env.canvas.contextRequests, 2)
  assert.equal(env.fetchCalls.length, 1)
  assert.equal(env.status.textContent, notice)
  assert.equal(env.scheduled.length, 0)

  env.reject(new Error('offline'))
  await tick()
  assert.equal(env.status.textContent, notice)
  assert.equal(env.scheduled.length, 0)
})

test('webglcontextlost shows a notice, requests no restore and stays disabled', async () => {
  const { gl, record } = fakeWebGL2()
  const env = setupMain(gl)
  await importMain('lost')
  assert.equal(env.canvas.contextRequests, 1)
  assert.equal(env.fetchCalls.length, 1)
  assert.equal(env.listeners('webglcontextlost').length, 1)

  record.lost = true
  let prevented = 0
  env.dispatch('webglcontextlost', { preventDefault() { prevented++ } })
  assert.equal(prevented, 0)
  assert.match(env.status.textContent, /컨텍스트/)
  assert.match(env.status.textContent, /새로고침/)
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
  assert.equal(env.fetchCalls.length, 1)
  assert.equal(env.status.textContent, notice)
  assert.equal(env.scheduled.length, 0)

  env.reject(new Error('offline'))
  await tick()
  assert.equal(env.status.textContent, notice)
  assert.equal(env.scheduled.length, 0)
})
