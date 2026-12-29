import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { build } from 'vite'
import { makeTempDir } from './helpers.mjs'

test('production output includes the engine and excludes WADs', async t => {
  const temp = makeTempDir('ascii-build-')
  t.after(temp.cleanup)
  await build({ logLevel: 'silent', build: { outDir: temp.dir } })
  const files = readdirSync(temp.dir, { recursive: true })
  assert.ok(files.includes('build/engine/doom.mjs'))
  assert.ok(files.includes('build/engine/doom.wasm'))
  assert.deepEqual(files.filter(path => /\.wad$/i.test(path)), [])
})
