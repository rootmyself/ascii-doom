import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { ROOT, makeTempDir } from './helpers.mjs'

test('C mixer handles volume, separation, replace, end, clipping and malformed DMX lumps', t => {
  const tmp = makeTempDir('ascii-mixer-')
  t.after(tmp.cleanup)
  const bin = join(tmp.dir, 'audio_mixer_cases')
  const cc = process.env.CC || 'cc'
  const compile = spawnSync(cc, [
    '-std=c99', '-Wall', '-Wextra', '-Werror',
    '-I', join(ROOT, 'engine'),
    join(ROOT, 'test', 'audio_mixer_cases.c'),
    join(ROOT, 'engine', 'audio_mixer.c'),
    '-o', bin,
  ], { encoding: 'utf8' })
  assert.equal(compile.status, 0, `compile failed:\n${compile.stderr}${compile.stdout}`)
  const run = spawnSync(bin, [], { encoding: 'utf8' })
  assert.equal(run.status, 0, `mixer checks failed:\n${run.stderr}${run.stdout}`)
  assert.match(run.stdout, /all checks passed/)
})
