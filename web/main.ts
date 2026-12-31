import { touch } from './touch.ts'
import { start, message, type Engine } from './engine.ts'
import { controls, binding } from './input.ts'
import { pixels, renderer } from './render.ts'
import { clock, grids, themes, settings, originalTheme } from './session.ts'
import { attach, install, muted, setMuted, pump, suspend, resume, disableAudio } from './audio.ts'

const screen = document.querySelector<HTMLElement>('#screen')!
const canvas = document.querySelector('canvas')!
const pre = document.querySelector('pre')!
const modes = document.querySelectorAll<HTMLButtonElement>('[data-mode]')
const panel = document.querySelector('section')!
const status = document.querySelector('p')!
const restart = document.querySelector<HTMLButtonElement>('section button')!
const picker = document.querySelector('input')!
let engine: Engine | undefined
let file: File | undefined
let generation = 0
let frame = 0
let due = clock()
let draw: ReturnType<typeof renderer>

const input = controls(
  (pressed, key) => engine?._ad_key(+pressed, key),
  (buttons, dx, dy) => engine?._ad_mouse(buttons, dx, dy),
)
const canvasPointers = new Map<number, PointerEvent>()
function release() {
  canvasPointers.clear()
  pad?.release()
  input.release()
}
let prefs = settings(null, null)
try {
  prefs = settings(localStorage.getItem('grid'), localStorage.getItem('theme'), localStorage.getItem('mode'))
} catch { /* 저장 공간 없이도 플레이할 수 있다. */ }

const pad = document.querySelector('#pad') ? touch(input, shortcut, configure) : undefined

function maxGrid() {
  return document.documentElement.classList.contains('touch') ? 2 : grids.length - 1
}

function configure(saveMode = false) {
  const [columns, rows] = grids[Math.min(prefs.grid, maxGrid())]
  const [name, hue] = themes[prefs.theme]
  const pixel = prefs.mode === 'pixel'
  pre.hidden = pixel
  canvas.hidden = !pixel
  if (pixel) {
    try {
      draw = pixels(canvas)
    } catch {
      prefs.mode = 'ascii'
      configure()
      document.querySelector('output')!.textContent += ' · Canvas 2D unavailable'
      return
    }
  } else draw = renderer(pre, columns, rows, hue, name === originalTheme)
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-ascii]')) button.disabled = pixel
  for (const button of modes) {
    const action = pixel ? 'Show ASCII' : 'Show pixels'
    const size = pixel ? '320×200' : `${columns}×${rows}`
    button.textContent = button.closest('#settings') ? `${size}\n${action}` : action
  }
  document.documentElement.style.setProperty('--ink', pixel ? '#f3f3f3' : hue)
  document.querySelector('output')!.textContent = pixel ? 'Original 320×200' : `ASCII ${columns}×${rows}  ${name}`
  try {
    if (saveMode) localStorage.setItem('mode', prefs.mode)
    localStorage.setItem('grid', String(prefs.grid))
    localStorage.setItem('theme', name)
  } catch { /* 현재 세션에만 적용한다. */ }
}

export function state() {
  if (!engine) return []
  const ptr = engine._ad_state()
  return new Int32Array(engine.HEAPU8.buffer, ptr, 22)
}

function playing() {
  const s = state()
  return s[0] === 0 && !s[6]
}

function exitLock() {
  input.requestExit()
  document.exitPointerLock()
}

function stop(text: string, loading = false) {
  cancelAnimationFrame(frame)
  pad?.sync(false, false)
  release()
  if (document.pointerLockElement) exitLock()
  attach(undefined)
  engine = undefined
  screen.hidden = true
  panel.hidden = false
  status.textContent = text
  restart.hidden = loading
}

function loop(now: number) {
  const m = engine
  if (!m || document.hidden) return
  try {
    const count = due(now)
    for (let i = 0; i < count; i++) {
      const result = m._ad_tick()
      if (result) {
        stop((result === 1 ? 'Game ended. ' : 'An engine error occurred. ') + message(m))
        return
      }
      if (pad) {
        const s = state()
        pad.sync(s[0] === 0 && !s[6], !!s[5], s[4])
      }
    }
    if (count) {
      const ptr = m._ad_framebuffer(), palette = m._ad_palette(), marks = m._ad_marks()
      const heap = m.HEAPU8
      draw(heap.subarray(ptr, ptr + 64000), heap.subarray(palette, palette + 1024), heap.subarray(marks, marks + 64000))
      if (document.pointerLockElement && (!playing() || state()[5])) exitLock()
    }
    try {
      pump()
    } catch (error) {
      disableAudio(error)
    }
    frame = requestAnimationFrame(loop)
  } catch (error) {
    stop('Game error · ' + error)
  }
}

async function load() {
  const id = ++generation
  stop('Loading game…', true)
  try {
    const next = await start(file)
    if (id !== generation) return
    engine = next
    attach(next)
    panel.hidden = true
    screen.hidden = false
    picker.blur()
    restart.blur()
    due = clock()
    frame = requestAnimationFrame(loop)
  } catch (error) {
    if (id === generation) stop('Loading failed · ' + (error instanceof Error ? error.message : error))
  }
}

picker.onchange = () => {
  if (!picker.files?.length) return
  file = picker.files[0]
  picker.value = ''
  void load()
}
restart.onclick = load
window.onblur = release
document.onvisibilitychange = () => {
  cancelAnimationFrame(frame)
  release()
  due = clock()
  if (document.hidden) suspend()
  else {
    resume()
    if (engine) frame = requestAnimationFrame(loop)
  }
}
window.onbeforeunload = event => {
  if (playing()) {
    event.preventDefault()
    event.returnValue = true
  }
}

const lock = (navigator as Navigator & {
  keyboard?: { lock(codes: string[]): Promise<void>, unlock(): void }
}).keyboard
document.onfullscreenchange = () => {
  if (document.fullscreenElement) void lock?.lock(['KeyW']).catch(() => {})
  else lock?.unlock()
}

function shortcut(code: string) {
  if (prefs.mode === 'pixel' && ['BracketLeft','BracketRight','Backquote'].includes(code)) return
  switch (code) {
    case 'PageDown': prefs.mode = prefs.mode === 'pixel' ? 'ascii' : 'pixel'; break
    case 'Backslash': picker.click(); return
    case 'PageUp':
      if (!document.documentElement.requestFullscreen) return
      void (document.fullscreenElement ? document.exitFullscreen() :
        document.documentElement.requestFullscreen()).catch(() => {})
      return
    case 'BracketLeft':
    case 'BracketRight': {
      const current = Math.min(prefs.grid, maxGrid())
      const next = current + (code === 'BracketLeft' ? -1 : 1)
      if (next < 0 || next > maxGrid()) return
      prefs.grid = next
      break
    }
    case 'Backquote': prefs.theme = (prefs.theme + 1) % themes.length; break
  }
  configure(code === 'PageDown')
}

window.onkeydown = event => {
  if (event.metaKey || event.target === picker || event.target === restart) return
  if ((event.target as HTMLElement)?.tagName === 'BUTTON' && ['Space','Enter'].includes(event.code)) return
  const code = event.code
  if (code === 'PageDown' && (event.ctrlKey || event.altKey || event.shiftKey)) return
  const menu = !!state()[5]
  if (['BracketLeft','BracketRight','Backquote','Backslash','PageUp','PageDown'].includes(code)) {
    event.preventDefault()
    if (!event.repeat) shortcut(code)
  } else if (engine && binding(code, menu) !== undefined) {
    event.preventDefault()
    if (!event.repeat) input.down(code, menu)
  }
}
window.onkeyup = event => input.up(event.code)
screen.addEventListener('pointerdown', event => canvasPointers.set(event.pointerId, event))
screen.addEventListener('pointercancel', event => canvasPointers.delete(event.pointerId))
document.onpointerup = event => {
  // 클릭이 생략된 경우에도 같은 ID로 시작한 다음 입력은 지우지 않는다.
  const pending = canvasPointers.get(event.pointerId)
  if (!pending) return
  // 움직이는 행이 눌렀던 글자를 교체하면 브라우저가 click을 생략한다.
  if (pending.pointerType === 'mouse' && pending.button === 0 &&
      (pending.target as Node | null)?.isConnected === false &&
      screen.contains(event.target as Node) &&
      Math.hypot(event.clientX - pending.clientX, event.clientY - pending.clientY) <= 4) {
    canvasPointers.delete(event.pointerId)
    lockForClick()
    return
  }
  setTimeout(() => {
    if (canvasPointers.get(event.pointerId) === pending) canvasPointers.delete(event.pointerId)
  }, 500)
}
screen.onclick = event => {
  const click = event as PointerEvent & { sourceCapabilities?: { firesTouchEvents: boolean } }
  const touch = click.pointerType ? click.pointerType === 'touch' : click.sourceCapabilities?.firesTouchEvents
  const pending = [...canvasPointers.values()]
  const pendingTouch = pending.find(p => p.pointerType === 'touch')
  let down = canvasPointers.get(click.pointerId)
  if (click.pointerId == null) {
    // 출처를 모르면 마우스 클릭이 대기 중인 터치를 먼저 지울 수 있다.
    if (touch == null && pendingTouch) return
    if (touch === false) down = pending.find(p => p.pointerType !== 'touch')
    else if (touch === true) down = pendingTouch
    else down = pending[0]
  }
  if (down) canvasPointers.delete(down.pointerId)
  if (touch ?? ((down ?? pendingTouch)?.pointerType === 'touch')) return
  lockForClick()
}
function lockForClick() {
  const selection = window.getSelection?.()
  if (selection && !selection.isCollapsed && pre.contains(selection.anchorNode)) return
  if (playing() && !state()[5] && !document.pointerLockElement)
    void screen.requestPointerLock?.()?.catch(() => {})
}
document.onpointerlockchange = () => {
  input.lockChanged(document.pointerLockElement === screen, playing(), !!state()[5])
}
document.onmousemove = event => {
  if (document.pointerLockElement === screen) input.move(event.movementX)
}
document.onmousedown = document.onmouseup = (event: MouseEvent) => {
  if (document.pointerLockElement === screen && event.button === 0) {
    input.fire(event.type === 'mousedown')
  }
}

for (const button of modes) button.onclick = event => {
  shortcut('PageDown')
  if (event.detail) button.blur()
}
configure()
install()
const soundButtons = document.querySelectorAll<HTMLButtonElement>('[data-sound]')
function updateSound() {
  for (const button of soundButtons) {
    button.textContent = muted() ? 'Sound: Off' : 'Sound: On'
    button.setAttribute('aria-pressed', String(!muted()))
  }
}
for (const button of soundButtons) {
  button.onclick = event => {
    setMuted(!muted())
    updateSound()
    if (event.detail) button.blur()
  }
}
updateSound()
void load()
