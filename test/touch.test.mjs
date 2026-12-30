import test from 'node:test'
import assert from 'node:assert/strict'
import { controls } from '../web/input.ts'
import { gestures } from '../web/touch.ts'

function setup() {
  const keys = [], mouse = []
  const input = controls((...args) => keys.push(args), (...args) => mouse.push(args))
  const pad = gestures(input, () => {})
  return { input, pad, keys, mouse }
}

test('stick, aim, fire drag and use have independent pointer lifetimes', () => {
  const { pad, keys, mouse } = setup()
  pad.start(1, 'stick', 40, 40, false)
  pad.move(1, 10, 10, false)
  pad.start(2, 'turn', 90, 60, false)
  pad.start(3, 'fire', 80, 60, false)
  pad.start(4, 'Space', 0, 0, false)
  pad.move(2, 95, 100, false)
  pad.move(3, 79, 30, false)
  pad.end(4)
  pad.end(2)
  assert.deepEqual(mouse, [[1,0,0],[1,5,0],[1,-1,0]])
  pad.release()
  pad.move(3, 70, 30, false)
  pad.end(3)
  assert.deepEqual(mouse.slice(3), [[0,0,0]])
  assert.deepEqual(keys, [[true,160],[true,173],[true,162],[false,162],[false,160],[false,173]])
})

test('menu stick uses arrows and preserves keyboard ownership', () => {
  const { pad, input, keys } = setup()
  input.down('ArrowRight', true)
  pad.start(1, 'stick', 20, 20, true)
  pad.move(1, 40, 21, true)
  pad.move(1, 0, 21, true)
  pad.end(1)
  input.up('ArrowRight')
  assert.deepEqual(keys, [[true,174],[true,172],[false,172],[false,174]])
})

test('touch lifecycle resets run, fire and weapon panel and retries fullscreen', async t => {
  const { touch } = await import('../web/touch.ts')
  const { input, keys, mouse } = setup()
  const events = {}, classes = new Set(), elements = {}, shortcuts = []
  const listen = (type, handler) => { events[type] = handler }
  const root = {
    classList: {
      add: name => classes.add(name), contains: name => classes.has(name),
      toggle: (name, on) => on ? classes.add(name) : classes.delete(name),
    },
    requestFullscreen() {},
  }
  const pad = { querySelector: name => elements[name] ??= {
    style: {}, setAttribute(name, value) { this[name] = value },
  } }
  globalThis.document = { documentElement: root, fullscreenEnabled: true, querySelector: () => pad }
  globalThis.window = { addEventListener: listen }
  globalThis.matchMedia = () => ({ matches: false, addEventListener: listen })
  globalThis.innerWidth = 390
  t.after(() => {
    for (const name of ['document', 'window', 'matchMedia', 'innerWidth']) delete globalThis[name]
  })
  const ui = touch(input, code => shortcuts.push(code))
  function down(pointerId, action) {
    const target = {
      closest: selector => selector === 'main' || (selector === '[data-action]' && action ? { dataset: { action } } : null),
      setPointerCapture() {},
    }
    events.pointerdown({ pointerId, target, pointerType: 'touch', clientX: 300, preventDefault() {} })
  }
  ui.sync(true, false)
  down(1, 'run')
  down(2, 'fire')
  down(3, 'weapon')
  down(4, 'Digit7')
  assert.equal(elements['#weapons'].hidden, true)
  assert.equal(elements['button[data-action="run"]']['aria-pressed'], 'false')
  assert.deepEqual(keys, [[true,182],[false,182],[true,55],[false,55]])
  assert.deepEqual(mouse.at(-1), [0,0,0])
  for (const interrupt of ['pointercancel','lostpointercapture','orientationchange','change','menu']) {
    down(5, 'fire')
    if (interrupt === 'menu') ui.sync(true, true)
    else events[interrupt]({ pointerId: 5 })
    assert.deepEqual(mouse.at(-1), [0,0,0])
  }
  ui.sync(true, false)
  for (const fullscreen of [null, root, null]) {
    document.fullscreenElement = fullscreen
    down(6)
    events.pointerup({ pointerId: 6 })
  }
  assert.deepEqual(shortcuts, ['PageUp','PageUp'])
  document.fullscreenEnabled = false
  touch(input, () => {})
  assert.equal(elements['button[data-action="PageUp"]'].hidden, true)
})
