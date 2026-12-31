import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ROOT, makeTempDir } from './helpers.mjs'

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

function setupMain() {
  const listeners = {}
  const canvas = {
    hidden: false,
    getBoundingClientRect: () => ({ width: 960, height: 720 }),
  }
  const pixelCanvas = {
    getContext(type) {
      assert.equal(type, '2d')
      return { createImageData: () => ({ data: new Uint8Array(256000) }), putImageData() {} }
    },
  }
  canvas.addEventListener = (type, fn) => { (listeners[type] ??= []).push(fn) }
  canvas.requestPointerLock = () => {}
  const status = { textContent: 'Loading game…' }
  const restart = { hidden: true, blur() {} }
  const picker = { value: '', files: null, blur() {} }
  const panel = { hidden: false }
  const output = { textContent: '' }
  const pre = { parentElement: canvas, style: {}, offsetWidth: 2400, replaceChildren(...rows) { this.rows = rows } }
  const elements = { '#screen': canvas, pre, canvas: pixelCanvas, section: panel, p: status, 'section button': restart, input: picker, output }
  const sound = Array.from({ length: 2 }, () => ({
    setAttribute(name, value) { this[name] = value },
  }))
  const document = {
    querySelectorAll(selector) { return selector === '[data-sound]' ? sound : [] },
    hidden: false, pointerLockElement: null, fullscreenElement: null,
    documentElement: { classList: { contains: () => false }, style: { setProperty() {} } },
    querySelector(selector) { return elements[selector] },
    createElement(tag) {
      assert.equal(tag, 'div')
      return {}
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
    elements, sound, canvas, panel, status, restart, picker, output, startCalls,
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
  const env = setupMain()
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

test('drawing and engine errors stop the loop and allow restart', async () => {
  const env = setupMain()
  await importMain('draw-fail')
  env.resolveStart(fakeEngine())
  await tick()
  env.canvas.getBoundingClientRect = () => { throw Error('layout failed') }
  env.runFrame(0)
  env.runFrame(100)
  assert.match(env.status.textContent, /layout failed/)
  assert.equal(env.restart.hidden, false)
  assert.equal(env.canvas.hidden, true)
  assert.equal(env.panel.hidden, false)
  assert.equal(env.pendingFrames(), 0)
  const env2 = setupMain()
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

test('hybrid canvas accepts mouse lock after touch but ignores touch clicks', async () => {
  const env = setupMain()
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
  const env = setupMain()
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
      const env = setupMain()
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

test('runtime touch cap preserves desktop preference and steps from effective grid', async t => {
  const env = setupMain()
  const saved = new Map([['grid','3']])
  const events = {}
  const classes = new Set()
  document.documentElement.classList = { contains: x => classes.has(x), add: x => classes.add(x) }
  env.elements['#pad'] = { querySelector: () => ({ setAttribute() {} }) }
  env.elements['meta[name="viewport"]'] = { content: '' }
  window.addEventListener = (name, fn) => { events[name] = fn }
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {} })
  globalThis.localStorage = { getItem: k => saved.get(k), setItem: (k,v) => saved.set(k,v) }
  t.after(() => { delete globalThis.matchMedia; delete globalThis.localStorage })
  await importMain('cap')
  assert.match(env.output.textContent, /240×75/)
  events.touchstart()
  assert.match(env.output.textContent, /160×50/)
  assert.equal(env.elements.pre.rows.length, 50)
  env.key('BracketRight')
  assert.equal(saved.get('grid'), '3')
  env.key('PageDown')
  assert.equal(saved.get('mode'), 'pixel')
  assert.equal(env.output.textContent, 'Original 320×200')
  env.key('BracketLeft')
  env.key('Backquote')
  assert.equal(saved.get('grid'), '3')
  assert.equal(saved.get('theme'), 'Original')
  env.key('PageDown')
  env.key('BracketLeft')
  assert.match(env.output.textContent, /120×40/)
  env.key('BracketRight')
  assert.equal(saved.get('grid'), '2')
  env.key('BracketRight')
  assert.match(env.output.textContent, /160×50/)
  assert.equal(saved.get('grid'), '2')
})

test('mode buttons and PageDown work without storage and preserve pointer lock in both modes', async () => {
  const env = setupMain()
  const buttons = [false,true].map(touch => ({ closest: () => touch, blur() {} }))
  const query = document.querySelectorAll
  document.querySelectorAll = selector => selector === '[data-mode]' ? buttons : query(selector)
  await importMain('buttons')
  env.resolveStart(fakeEngine())
  await tick()
  let locks = 0
  env.canvas.requestPointerLock = () => { locks++ }
  for (const button of buttons) {
    button.onclick({detail:1})
    assert.equal(env.elements.canvas.hidden, !env.elements.pre.hidden)
    env.canvas.onclick({pointerType:'mouse'})
  }
  assert.equal(locks,2)
  assert.match(env.output.textContent,/ASCII 240×75/)
  env.key('PageDown')
  assert.equal(env.elements.pre.hidden,true)
  env.key('PageDown')
  assert.equal(env.elements.pre.hidden,false)
  assert.equal(env.startCalls.length,1)
})

test('missing 2D context keeps ASCII running and reports the fallback', async () => {
  const env = setupMain()
  env.elements.canvas.getContext = () => null
  await importMain('no-context')
  env.key('PageDown')
  assert.match(env.output.textContent,/ASCII .*Canvas 2D unavailable/)
  env.resolveStart(fakeEngine())
  await tick()
  env.runFrame(0)
  env.runFrame(100)
  assert.equal(env.pendingFrames(),1)
})

test('hidden tab cancels scheduled work and stale callbacks in both modes', async () => {
  const env = setupMain()
  await importMain('hidden')
  let ticks = 0
  env.resolveStart(fakeEngine({ _ad_tick() { ticks++; return 0 } }))
  await tick()
  for (const mode of ['ASCII','Original']) {
    assert.ok(env.output.textContent.startsWith(mode))
    env.runFrame(0)
    const stale = env.peekFrame()
    document.hidden = true
    document.onvisibilitychange()
    stale(100)
    assert.equal(ticks,0)
    assert.equal(env.pendingFrames(),0)
    document.hidden = false
    document.onvisibilitychange()
    assert.equal(env.pendingFrames(),1)
    env.key('PageDown')
  }
})

test('a stale successful load cannot replace a newer game after switching mode', async () => {
  const env = setupMain()
  await importMain('stale')
  env.key('PageDown')
  env.picker.files = [{}]
  env.picker.onchange()
  env.resolveStart(fakeEngine())
  await tick()
  assert.equal(env.pendingFrames(), 0)
  env.resolveStart(fakeEngine())
  await tick()
  assert.equal(env.pendingFrames(), 1)
  assert.equal(env.elements.canvas.hidden, false)
  assert.equal(env.elements.pre.hidden, true)
})

test('modified PageDown leaves browser shortcuts and display mode alone', async () => {
  const env = setupMain()
  await importMain('modified-page-down')
  for (const modifier of ['ctrlKey','altKey','shiftKey','metaKey']) {
    let prevented = false
    window.onkeydown({ code: 'PageDown', [modifier]: true, preventDefault() { prevented = true } })
    assert.equal(prevented, false, modifier)
    assert.match(env.output.textContent, /^ASCII/)
  }
  env.key('PageDown')
  assert.equal(env.output.textContent, 'Original 320×200')
})

test('failed pixel startup keeps stored pixel preference through ASCII adjustments', async t => {
  const env = setupMain()
  const saved = new Map([['mode','pixel']])
  globalThis.localStorage = { getItem: k => saved.get(k), setItem: (k,v) => saved.set(k,v) }
  t.after(() => { delete globalThis.localStorage })
  env.elements.canvas.getContext = () => null
  await importMain('pixel-fallback')
  assert.match(env.output.textContent, /^ASCII .*unavailable/)
  assert.equal(saved.get('mode'), 'pixel')
  env.key('BracketLeft')
  env.key('Backquote')
  assert.equal(saved.get('mode'), 'pixel')
  assert.equal(saved.get('grid'), '2')
  assert.equal(saved.get('theme'), 'Green')
})

test('detached ASCII mouse target still locks on release inside screen, excluding drags and selection', async () => {
  const env = setupMain()
  await importMain('moving-row')
  env.resolveStart(fakeEngine())
  await tick()
  let locks = 0
  env.canvas.requestPointerLock = () => { locks++ }
  env.canvas.contains = node => node === env.canvas
  env.elements.pre.contains = () => true
  function press(dx, selected, target = env.canvas) {
    const span = { isConnected: true }
    const down = { pointerType:'mouse', pointerId:1, button:0, clientX:100, clientY:100, target:span }
    env.dispatch('pointerdown', down)
    span.isConnected = false
    window.getSelection = () => ({ isCollapsed: !selected, anchorNode: {} })
    document.onpointerup({ ...down, clientX:100 + dx, target })
  }
  press(30,false)
  press(0,true)
  press(0,false,{})
  assert.equal(locks,0)
  press(0,false)
  assert.equal(locks,1)
})
