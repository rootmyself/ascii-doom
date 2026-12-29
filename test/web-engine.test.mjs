import test from 'node:test'
import assert from 'node:assert/strict'
import { createEngineModule, Engine, wadBytes } from './helpers.mjs'
import { wadPath } from '../web/engine.ts'

test('only known Doom filenames become engine paths', () => {
  assert.equal(wadPath(), '/doom1.wad')
  assert.equal(wadPath('DOOM2.WAD'), '/doom2.wad')
  for (const name of ['doom','doom1','tnt','plutonia','freedoom1','freedoom2','freedm','chex','hacx'])
    assert.equal(wadPath(name + '.wad'), '/' + name + '.wad')
  for (const name of ['한글 지도.wad','../doom.wad','heretic.wad','a'.repeat(500),''])
    assert.equal(wadPath(name), '/game.wad')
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
