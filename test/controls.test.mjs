import test from 'node:test'
import assert from 'node:assert/strict'
import { controls } from '../web/input.ts'
import { launchEngine } from './helpers.mjs'

function captured() {
  const keys = [], mouse = []
  const input = controls((...args) => keys.push(args), (...args) => mouse.push(args))
  input.lockChanged(true, true, false)
  input.down('KeyW', false)
  input.fire(true)
  return { input, keys, mouse }
}

for (const order of ['no keydown', 'keydown first', 'lock loss first']) {
  test('capture loss opens menu once and preserves W: ' + order, () => {
    const { input, keys, mouse } = captured()
    if (order === 'keydown first') input.down('Escape', false)
    input.lockChanged(false, true, false)
    if (order === 'lock loss first') input.down('Escape', true)
    input.up('Escape')
    assert.deepEqual(keys, [[true, 0xad], [true, 27], [false, 27]])
    assert.deepEqual(mouse, [[1,0,0], [0,0,0]])
    input.up('KeyW')
    assert.deepEqual(keys.at(-1), [false, 0xad])
    input.down('Escape', true)
    assert.deepEqual(keys.at(-1), [true, 27])
  })
}

test('requested exit, stopped engine and active menu skip synthetic Escape', () => {
  for (const reason of ['requested', 'stopped', 'menu']) {
    const { input, keys, mouse } = captured()
    if (reason === 'requested') input.requestExit()
    input.lockChanged(false, reason !== 'stopped', reason === 'menu')
    assert.deepEqual(keys, [[true, 0xad]])
    assert.deepEqual(mouse.at(-1), [0,0,0])
  }
})

test('blur and hidden release both keyboard and mouse', () => {
  const { input, keys, mouse } = captured()
  input.release()
  assert.deepEqual(keys, [[true, 0xad], [false, 0xad]])
  assert.deepEqual(mouse.at(-1), [0,0,0])
})

test('mouse turn and fire reach WASM without walking', async () => {
  const engine = await launchEngine(['-iwad','/doom1.wad','-warp','1','1'])
  engine.tickUntilNoWipe()
  engine.tickExpectOk(30)
  const input = controls(engine.keyOk.bind(engine), engine.mouse.bind(engine))
  const { angle, bullets, x, y } = engine.state()
  input.move(70)
  engine.tickExpectOk(3)
  assert.notEqual(engine.state().angle, angle)
  assert.deepEqual([engine.state().x, engine.state().y], [x,y])
  input.fire(true)
  engine.tickExpectOk(15)
  input.fire(false)
  assert.ok(engine.state().bullets < bullets)
})
