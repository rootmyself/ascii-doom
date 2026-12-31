import test from 'node:test'
import assert from 'node:assert/strict'
import { keyboard, binding } from '../web/input.ts'
import { clock, grids, settings, themes } from '../web/session.ts'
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

test('storage accepts only known grid indices and colour names', () => {
  for (const bad of [null, '', ' ', '-1', '7', 'NaN', '1.5', '{}'])
    assert.deepEqual(settings(bad,bad), {grid:3,theme:0,mode:'ascii'})
  for (let i = 0; i < grids.length; i++)
    assert.deepEqual(settings(String(i),'Original'), {grid:i,theme:0,mode:'ascii'})
  assert.deepEqual(settings('2','White'), {grid:2,theme:3,mode:'ascii'})
})

test('supported grids keep stored indices', () => {
  assert.deepEqual(grids, [[80,25], [120,40], [160,50], [240,75]])
  assert.deepEqual(settings(null, null), {grid:3,theme:0,mode:'ascii'})
  assert.equal(grids[settings(null, null).grid].join('x'), '240x75')
})

test('original colours are first and default, and old theme indices keep their colour', () => {
  assert.equal(themes[0][0], 'Original')
  assert.equal(settings(null, null).theme, 0)
  for (const [old, name] of [['0', 'Green'], ['1', 'Amber'], ['2', 'White']])
    assert.equal(themes[settings(null, old).theme][0], name)
  for (const bad of ['3', '4', '5', '-1'])
    assert.equal(settings(null, bad).theme, 0)
})

test('테마 이름을 영어로 바꿔도 한글 이름으로 저장한 색상이 유지된다', () => {
  for (const [old, name] of [['원색', 'Original'], ['녹색', 'Green'], ['호박색', 'Amber'], ['흰색', 'White']]) {
    const theme = settings(null, old).theme
    assert.equal(themes[theme][0], name)
    assert.equal(settings(null, name).theme, theme)
  }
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

test('removed grid index falls back to 240x75', () => {
  for (const raw of ['4','5','6']) assert.deepEqual(grids[settings(raw,null).grid], [240,75])
})

test('mode defaults to ASCII', () => {
  assert.equal(settings(null,null).mode, 'ascii')
  assert.equal(settings(null,null,'unknown').mode, 'ascii')
  assert.equal(settings(null,null,'pixel').mode, 'pixel')
})
