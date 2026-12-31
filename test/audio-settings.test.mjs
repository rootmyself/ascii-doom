import test from 'node:test'
import assert from 'node:assert/strict'
import { mutedSetting } from '../web/session.ts'

test('muted setting accepts only stored "1" and defaults to sound on', () => {
  assert.equal(mutedSetting('1'), true)
  for (const bad of [null, '', '0', 'true', 'false', 'yes', '2', ' 1'])
    assert.equal(mutedSetting(bad), false, `unexpected muted value for ${JSON.stringify(bad)}`)
})

test('audio muted API is on by default and persists in localStorage', async () => {
  const store = new Map()
  globalThis.localStorage = {
    getItem: key => store.has(key) ? store.get(key) : null,
    setItem: (key, value) => { store.set(key, String(value)) },
  }
  try {
    const first = await import(`../web/audio.ts?mute=${Date.now()}`)
    assert.equal(first.muted(), false)
    first.setMuted(true)
    assert.equal(first.muted(), true)
    assert.equal(store.get('muted'), '1')

    const second = await import(`../web/audio.ts?mute=${Date.now() + 1}`)
    assert.equal(second.muted(), true)
    second.setMuted(false)
    assert.equal(second.muted(), false)
    assert.equal(store.get('muted'), '0')

    store.set('muted', 'true')
    const invalid = await import(`../web/audio.ts?mute=${Date.now() + 2}`)
    assert.equal(invalid.muted(), false)
  } finally {
    delete globalThis.localStorage
  }
})
