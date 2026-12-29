import test from 'node:test'
import assert from 'node:assert/strict'
import { keyboard, binding } from '../web/input.ts'
import { clock, settings } from '../web/session.ts'
import { launchEngine } from './helpers.mjs'

test('shared movement survives release, repeats and menu changes', () => {
  const events = []
  const kb = keyboard((...event) => events.push(event))
  kb.down('KeyW', false)
  kb.down('KeyW', true)
  kb.down('ArrowUp', true)
  kb.up('KeyW')
  assert.deepEqual(events, [[true, 0xad]])
  kb.up('ArrowUp')
  kb.down('KeyD', true)
  kb.up('KeyD')
  kb.down('KeyJ', false)
  kb.down('ControlRight', false)
  kb.down('ShiftLeft', false)
  kb.release()
  kb.up('KeyJ')
  assert.deepEqual(events.slice(1), [[false,0xad],[true,100],[false,100],
    [true,0xa3],[true,0xb6],[false,0xa3],[false,0xb6]])
  assert.equal(binding('KeyY', true), 121)
  assert.equal(binding('F11', false), 0xd7)
})

test('clock keeps fractional ticks and discards excess backlog', () => {
  const due = clock()
  assert.equal(due(0), 0)
  assert.equal(Array.from({length:100}, (_,i) => due((i+1)*10)).reduce((a,b)=>a+b), 35)
  assert.equal(due(9000), 4)
  assert.equal(due(9001), 0)
})

test('storage accepts only known grid and colour indices', () => {
  for (const bad of [null, '', ' ', '-1', '5', 'NaN', '1.5', '{}'])
    assert.deepEqual(settings(bad,bad), {grid:2,theme:0})
  assert.deepEqual(settings('4','2'), {grid:4,theme:2})
})

test('web W moves and J fires in WASM E1M1', async () => {
  const engine = await launchEngine(['-iwad','/doom1.wad','-warp','1','1'])
  engine.tickUntilNoWipe()
  engine.tickExpectOk(30)
  const kb = keyboard((down,key) => engine.keyOk(down,key))
  const { x, y, bullets } = engine.state()
  kb.down('KeyW', false)
  engine.tickExpectOk(10)
  kb.up('KeyW')
  assert.notDeepEqual([engine.state().x,engine.state().y], [x,y])
  kb.down('KeyJ', false)
  engine.tickExpectOk(20)
  kb.release()
  assert.ok(engine.state().bullets < bullets)
})
