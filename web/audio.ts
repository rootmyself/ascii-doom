import type { Engine } from './engine.ts'
import { mutedSetting } from './session.ts'

// AD_AUDIO_RATE / AD_AUDIO_MAX_FRAMES in engine/audio.h.
export const SAMPLE_RATE = 44100
export const BLOCK_FRAMES = 1024
const LOOKAHEAD = 0.06
const MAX_BLOCKS = 4
const STORAGE_KEY = 'muted'

function readMuted() {
  try {
    return typeof localStorage === 'undefined' ? false : mutedSetting(localStorage.getItem(STORAGE_KEY))
  } catch {
    return false
  }
}

let mutedState = readMuted()
let context: AudioContext | undefined
let master: GainNode | undefined
let current: Engine | undefined
let nextTime = 0
let primed = false
let unlocked = false
let failed = false
let installed = false
const sources = new Set<AudioBufferSourceNode>()

export function muted() {
  return mutedState
}

function stopSources() {
  for (const source of sources) {
    try {
      source.onended = null
      source.stop()
    } catch { /* already stopped */ }
    try {
      source.disconnect()
    } catch { /* already disconnected */ }
  }
  sources.clear()
  nextTime = 0
}

function resetVoices() {
  const engine = current
  if (engine && typeof engine._ad_audio_reset === 'function') {
    try {
      engine._ad_audio_reset()
    } catch { /* engine gone */ }
  }
}

function resetOutput() {
  stopSources()
  resetVoices()
}

export function setMuted(value: boolean) {
  const next = !!value
  if (next === mutedState) return
  mutedState = next
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, next ? '1' : '0')
  } catch { /* 저장 공간 없이도 재생할 수 있다. */ }
  resetOutput()
  if (master) master.gain.value = next ? 0 : 1
}

function getContext() {
  if (context) return context
  const scope = window as unknown as {
    AudioContext?: typeof AudioContext
    webkitAudioContext?: typeof AudioContext
  }
  const Ctor = scope.AudioContext ?? scope.webkitAudioContext
  if (!Ctor) return undefined
  try {
    try {
      context = new Ctor({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' })
    } catch {
      context = new Ctor()
    }
  } catch {
    context = undefined
    return undefined
  }
  master = context.createGain()
  master.gain.value = mutedState ? 0 : 1
  master.connect(context.destination)
  return context
}

// iOS Safari needs an audio node started inside the unlocking gesture.
function prime(ctx: AudioContext) {
  try {
    const buffer = ctx.createBuffer(1, 1, SAMPLE_RATE)
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(master ?? ctx.destination)
    source.start(0)
  } catch { /* unlock still works on browsers without the quirk */ }
}

// Create/resume the AudioContext only from a touch, pointer, mouse or key gesture.
export function unlock() {
  const ctx = getContext()
  if (!ctx) return
  if (master) master.gain.value = mutedState ? 0 : 1
  const wasRunning = ctx.state === 'running'
  if (!unlocked || !wasRunning) {
    // Drop sounds started before unlock or while suspended instead of replaying them.
    resetOutput()
  }
  unlocked = true
  if (!wasRunning) {
    try {
      const result = ctx.resume()
      if (result) void result.catch(() => {})
    } catch { /* resume requires a later gesture */ }
  }
  if (!primed) {
    primed = true
    prime(ctx)
  }
}

// Resume after the tab becomes visible again if audio was already unlocked.
export function resume() {
  const ctx = context
  if (!ctx || !unlocked || mutedState) return
  if (master) master.gain.value = 1
  if (ctx.state === 'running') return
  resetOutput()
  try {
    const result = ctx.resume()
    if (result) void result.catch(() => {})
  } catch { /* the next gesture resumes or unlocks again */ }
}

export function install() {
  if (installed) return
  installed = true
  const target = window as unknown as {
    addEventListener?: (type: string, listener: () => void, options?: AddEventListenerOptions) => void
  }
  if (typeof target.addEventListener !== 'function') return
  for (const type of ['pointerdown', 'touchstart', 'touchend', 'keydown', 'click']) {
    target.addEventListener(type, unlock, { capture: true, passive: true })
  }
}

export function attach(engine: Engine | undefined) {
  if (current === engine) return
  resetOutput()
  current = engine
  failed = false
}

// Silence and suspend when the tab is hidden; the next gesture unlocks again.
export function suspend() {
  resetOutput()
  if (!context || context.state !== 'running') return
  try {
    const result = context.suspend()
    if (result) void result.catch(() => {})
  } catch { /* nothing to suspend */ }
}

export function disableAudio(error: unknown) {
  if (failed) return
  failed = true
  console.error('Audio output disabled:', error)
  stopSources()
  resetVoices()
}

export function pump() {
  if (failed) return
  try {
    render()
  } catch (error) {
    disableAudio(error)
  }
}

function render() {
  const engine = current
  const ctx = context
  if (!engine || !ctx || !master || mutedState) return
  if (ctx.state !== 'running') return
  if (typeof engine._ad_audio_render !== 'function') return

  const now = ctx.currentTime
  if (nextTime < now) nextTime = now + 0.005
  if (nextTime > now + 0.25) {
    stopSources()
    nextTime = now + 0.005
  }

  let blocks = 0
  while (nextTime < now + LOOKAHEAD && blocks < MAX_BLOCKS) {
    const startAt = nextTime
    const ptr = engine._ad_audio_render(BLOCK_FRAMES)
    if (!ptr) break
    const pcm = new Int16Array(engine.HEAPU8.buffer, ptr, BLOCK_FRAMES * 2)
    let silent = true
    for (let i = 0; i < pcm.length; i++) {
      if (pcm[i] !== 0) {
        silent = false
        break
      }
    }
    if (!silent) {
      const buffer = ctx.createBuffer(2, BLOCK_FRAMES, SAMPLE_RATE)
      const left = buffer.getChannelData(0)
      const right = buffer.getChannelData(1)
      for (let i = 0, j = 0; i < BLOCK_FRAMES; i++, j += 2) {
        left[i] = pcm[j] / 32768
        right[i] = pcm[j + 1] / 32768
      }
      const source = ctx.createBufferSource()
      source.buffer = buffer
      source.connect(master)
      source.onended = () => {
        sources.delete(source)
        try {
          source.disconnect()
        } catch { /* already disconnected */ }
      }
      sources.add(source)
      try {
        source.start(startAt)
      } catch {
        sources.delete(source)
        try {
          source.disconnect()
        } catch { /* already disconnected */ }
      }
    }
    nextTime = startAt + BLOCK_FRAMES / SAMPLE_RATE
    blocks++
  }
}
