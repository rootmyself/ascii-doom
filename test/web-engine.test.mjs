import test from 'node:test'
import assert from 'node:assert/strict'
import { createEngineModule, Engine, wadBytes } from './helpers.mjs'
import { gameUrl, resolveDefaultWad, wadPath } from '../web/engine.ts'

test('only known Doom filenames become engine paths', () => {
  assert.equal(wadPath(), '/doom1.wad')
  assert.equal(wadPath('DOOM2.WAD'), '/doom2.wad')
  for (const name of ['doom','doom1','tnt','plutonia','freedoom1','freedoom2','freedm','chex','hacx'])
    assert.equal(wadPath(name + '.wad'), '/' + name + '.wad')
  for (const name of ['한글 지도.wad','../doom.wad','heretic.wad','a'.repeat(500),''])
    assert.equal(wadPath(name), '/game.wad')
})

test('base URL joins asset paths and default WAD accepts only known names', () => {
  assert.equal(gameUrl('build/engine/doom.mjs', '/ascii-doom/'), '/ascii-doom/build/engine/doom.mjs')
  assert.equal(gameUrl('wad/freedoom1.wad', '/'), '/wad/freedoom1.wad')
  assert.equal(gameUrl('wad/freedoom1.wad', '/ascii-doom'), '/ascii-doom/wad/freedoom1.wad')
  assert.equal(gameUrl('/wad/doom1.wad', '/'), '/wad/doom1.wad')
  assert.equal(resolveDefaultWad(), 'doom1.wad')
  assert.equal(resolveDefaultWad('freedoom1.wad'), 'freedoom1.wad')
  assert.equal(resolveDefaultWad('FREEDOOM1.WAD'), 'freedoom1.wad')
  assert.equal(resolveDefaultWad('../doom.wad'), 'doom1.wad')
  assert.equal(resolveDefaultWad(''), 'doom1.wad')
  assert.equal(wadPath(resolveDefaultWad('freedoom1.wad')), '/freedoom1.wad')
})

test('neutral path identifies MAP01 as Doom II by content', async () => {
  const bytes = Buffer.from(wadBytes)
  const directory = bytes.readUInt32LE(8)
  for (let i = 0; i < bytes.readUInt32LE(4); i++) {
    const offset = directory + 16 * i + 8
    const name = bytes.toString('ascii', offset, offset + 4)
    if (/^E1M[1-9]$/.test(name)) bytes.write('MAP0' + name[3], offset)
  }
  const log = []
  const m = await createEngineModule({ print: line => log.push(line), printErr: line => log.push(line) })
  const path = wadPath('새 지도.wad')
  m.FS.writeFile(path, bytes)
  const engine = new Engine(m)
  engine.start(['-iwad', path])
  assert.match(log.join('\n'), /DOOM 2: Hell on Earth/)
})
