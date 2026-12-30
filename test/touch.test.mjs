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

async function setupTouch(t) {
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
  const pad = { getBoundingClientRect: () => ({ left: 173, width: 400 }), querySelector: name => elements[name] ??= {
    parentElement: { clientWidth: 130, clientHeight: 130 }, offsetWidth: 52,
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
  function down(pointerId, action, clientX = 300) {
    const target = {
      closest: selector => (selector === 'main' && !action) || (selector === '[data-action]' && action ? { dataset: { action } } : null),
      setPointerCapture() {},
    }
    events.pointerdown({ pointerId, target, pointerType: 'touch', clientX, clientY: 30, preventDefault() {} })
  }
  ui.sync(true, false)
  return { ui, down, events, elements, keys, mouse, shortcuts, input, pad, root, touch }
}

test('cancelled Run presses never change Shift ownership', async t => {
  const { down, events, keys } = await setupTouch(t)
  for (const type of ['pointercancel', 'lostpointercapture']) {
    down(1, 'run')
    events[type]({ pointerId: 1 })
    events.pointerup({ pointerId: 1 })
    assert.deepEqual(keys, [])
  }
  down(2, 'run')
  assert.deepEqual(keys, [])
  events.pointerup({ pointerId: 2 })
  down(3, 'run')
  events.pointercancel({ pointerId: 3 })
  assert.deepEqual(keys, [[true,182]])
})

test('fullscreen requires uninterrupted play outside menus', async t => {
  const { ui, down, events, shortcuts } = await setupTouch(t)
  for (const [start, end] of [[true,true],[true,false],[false,true]]) {
    ui.sync(true, start)
    down(1)
    ui.sync(true, end)
    events.pointerup({ pointerId: 1 })
  }
  assert.deepEqual(shortcuts, [])
})

test('level clock rewind releases run, stick and fire during continuous play', async t => {
  const { ui, down, events, keys, mouse, elements } = await setupTouch(t)
  ui.sync(true, false, 100)
  down(1, 'run')
  events.pointerup({ pointerId: 1 })
  down(2, 'stick')
  events.pointermove({ pointerId: 2, clientX: 300, clientY: 0 })
  down(3, 'fire')
  ui.sync(true, false, 101)
  assert.deepEqual(keys, [[true,182],[true,173]])
  ui.sync(true, false, 1)
  events.pointermove({ pointerId: 2, clientX: 300, clientY: 60 })
  assert.deepEqual(keys, [[true,182],[true,173],[false,173],[false,182]])
  assert.deepEqual(mouse.at(-1), [0,0,0])
  assert.equal(elements['button[data-action="run"]']['aria-pressed'], 'false')
})

test('touch lifecycle resets run, fire and weapon panel and retries fullscreen', async t => {
  const { ui, down, events, elements, keys, mouse, shortcuts, input, root, touch } = await setupTouch(t)
  down(1, 'run')
  events.pointerup({ pointerId: 1 })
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

test('mouse and touch fire survive either release order and clear together', () => {
  for (const touchFirst of [true, false]) {
    const { input, pad, mouse } = setup()
    input.fire(true)
    pad.start(7, 'fire', 0, 0, false)
    if (touchFirst) pad.end(7)
    else input.fire(false)
    input.move(1)
    assert.deepEqual(mouse.at(-1), [1,1,0])
    if (touchFirst) input.fire(false)
    else pad.end(7)
    assert.deepEqual(mouse.at(-1), [0,0,0])
    input.fire(true)
    pad.start(8, 'fire', 0, 0, false)
    input.release()
    input.move(1)
    assert.deepEqual(mouse.at(-1), [0,1,0])
    pad.release()
    assert.deepEqual(mouse.at(-1), [0,0,0])
  }
})

test('turn stick ignores vertical motion and holds arrows independently of movement and Fire', async t => {
  const { events, down, keys, mouse, elements } = await setupTouch(t)
  const move = (pointerId, dx, dy) => events.pointermove({ pointerId, clientX: 300 + dx, clientY: 30 + dy })
  down(1, 'stick')
  down(2, 'turnStick')
  down(3, 'fire')
  move(1, 0, -50)
  move(2, 10, 100)
  assert.deepEqual(keys, [[true,173]])
  move(2, -60, 100)
  move(2, -40, 0)
  move(3, 4, 0)
  assert.deepEqual(mouse.at(-1), [1,4,0])
  const turn = elements['[data-action="turnStick"] i'].style
  assert.equal(turn.transform, 'translate(-34px,0px)')
  move(2, 11, -90)
  events.pointercancel({ pointerId: 2 })
  assert.equal(turn.transform, 'translate(0px,0px)')
  assert.equal(elements['[data-action="stick"] i'].style.transform, 'translate(0px,-34px)')
  assert.deepEqual(keys, [[true,173],[true,172],[false,172],[true,174],[false,174]])
  events.orientationchange()
  assert.deepEqual(keys.at(-1), [false,173])
  assert.deepEqual(mouse.at(-1), [0,0,0])
})

test('menu arrows stay held until both sticks release and reset on transitions', async t => {
  const { ui, events, down, keys } = await setupTouch(t)
  ui.sync(true, true)
  for (const [pointerId, action] of [[1,'stick'],[2,'turnStick']]) {
    down(pointerId, action)
    events.pointermove({ pointerId, clientX: 330, clientY: 30 })
  }
  events.pointerup({ pointerId: 1 })
  assert.deepEqual(keys, [[true,174]])
  ui.sync(true, false)
  assert.deepEqual(keys, [[true,174],[false,174]])
  down(3, 'turnStick')
  events.pointermove({ pointerId: 3, clientX: 270, clientY: 30 })
  events.orientationchange()
  assert.deepEqual(keys.slice(-2), [[true,172],[false,172]])
})

test('drag turn starts at the canvas center and remains available in the outer turn area', async t => {
  const { down, events, mouse } = await setupTouch(t)
  globalThis.innerWidth = 844
  for (const x of [372, 373, 400, 700]) {
    down(1, x === 700 ? 'turn' : undefined, x)
    events.pointermove({ pointerId: 1, clientX: x + 9, clientY: 30 })
    events.pointerup({ pointerId: 1 })
  }
  assert.deepEqual(mouse, [[0,9,0],[0,9,0],[0,9,0]])
})

test('small sticks bound visual travel without changing the input threshold', async t => {
  const { down, events, elements, keys } = await setupTouch(t)
  for (const action of ['stick', 'turnStick']) {
    const knob = elements[`[data-action="${action}"] i`]
    knob.parentElement = { clientWidth: 62, clientHeight: 62 }
    knob.offsetWidth = 24
    down(1, action)
    events.pointermove({ pointerId: 1, clientX: 311, clientY: 30 })
    assert.equal(keys.at(-1)[0], true)
    events.pointermove({ pointerId: 1, clientX: 400, clientY: 30 })
    const travel = parseFloat(knob.style.transform.slice('translate('.length))
    assert.ok(travel > 10 && travel <= 19)
    events.pointerup({ pointerId: 1 })
  }
})
