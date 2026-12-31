import type { controls } from './input.ts'

const maxTravel = 34

type Input = ReturnType<typeof controls>
type Point = { action: string, x: number, y: number, directions: string[] }

export function gestures(input: Input, paint: (action: string, x: number, y: number) => void) {
  const points = new Map<number, Point>()
  const isStick = (action: string) => action === 'stick' || action === 'turnStick'
  function steer(point: Point, next: string[]) {
    for (const code of point.directions) if (!next.includes(code)) input.up(code, point.action)
    for (const code of next) if (!point.directions.includes(code)) input.down(code, false, point.action)
    point.directions = next
  }
  function end(id: number) {
    const point = points.get(id)
    if (!point) return
    points.delete(id)
    if (isStick(point.action)) {
      steer(point, [])
      paint(point.action, 0, 0)
    } else if (point.action === 'fire') {
      if (![...points.values()].some(p => p.action === 'fire')) input.fire(false, 'touch')
    } else if (point.action !== 'turn') input.up(point.action, String(id))
  }
  return {
    start(id: number, action: string, x: number, y: number, menu: boolean) {
      end(id)
      if (isStick(action) && [...points.values()].some(p => p.action === action)) return
      points.set(id, { action, x, y, directions: [] })
      if (action === 'fire') input.fire(true, 'touch')
      else if (!isStick(action) && action !== 'turn') input.down(action, menu, String(id))
    },
    move(id: number, x: number, y: number, menu: boolean) {
      const p = points.get(id)
      if (!p) return
      const dx = x - p.x
      if (isStick(p.action)) {
        const turning = p.action === 'turnStick'
        const dy = turning ? 0 : y - p.y
        const scale = Math.max(1, Math.hypot(dx, dy) / maxTravel)
        paint(p.action, dx / scale, dy / scale)
        const next = []
        if (Math.abs(dx) / scale > 10)
          next.push(menu || turning ? (dx < 0 ? 'ArrowLeft' : 'ArrowRight') : (dx < 0 ? 'KeyA' : 'KeyD'))
        if (Math.abs(dy) / scale > 10) next.push(dy < 0 ? 'ArrowUp' : 'ArrowDown')
        steer(p, next)
      } else if (p.action === 'turn' || p.action === 'fire') {
        const delta = Math.round(dx)
        if (delta) input.move(delta)
        p.x += delta
      }
    },
    end,
    release() { for (const id of points.keys()) end(id) },
  }
}

export function touch(input: Input, shortcut: (code: string) => void, onTouch?: () => void) {
  const root = document.documentElement
  const canvas = document.querySelector('#screen')!
  const pad = document.querySelector<HTMLElement>('#pad')!
  const stick = pad.querySelector<HTMLElement>('[data-action="stick"] i')!
  const turnStick = pad.querySelector<HTMLElement>('[data-action="turnStick"] i')!
  const weapons = pad.querySelector<HTMLElement>('#weapons')!
  const settings = pad.querySelector<HTMLElement>('#settings')!
  const answers = pad.querySelector<HTMLElement>('#answers')!
  const run = pad.querySelector('button[data-action="run"]')!
  const weapon = pad.querySelector('button[data-action="weapon"]')!
  const gear = pad.querySelector('button[data-action="settings"]')!
  const full = pad.querySelector<HTMLButtonElement>('button[data-action="PageUp"]')!
  full.hidden = !document.fullscreenEnabled || !root.requestFullscreen
  const pointers = gestures(input, (action, x, y) => {
    const knob = action === 'turnStick' ? turnStick : stick
    const base = knob.parentElement!
    const radius = (Math.min(base.clientWidth, base.clientHeight) - knob.offsetWidth) / 2
    const scale = Math.max(0, Math.min(1, (radius - 1) / maxTravel))
    knob.style.transform = `translate(${x * scale}px,${y * scale}px)`
  })
  let playing = false, menu = false, running = false
  let lastLevelTime = 0
  const runTouches = new Set<number>()
  const screenTouches = new Set<number>()
  function setRun(on: boolean) {
    running = on
    run.setAttribute('aria-pressed', String(on))
    if (on) input.down('ShiftLeft', false, 'run')
    else input.up('ShiftLeft', 'run')
  }
  // 무기와 설정 패널은 동시에 열리지 않는다.
  function show(panel?: HTMLElement) {
    for (const [element, button] of [[weapons, weapon], [settings, gear]] as const) {
      element.hidden = element !== panel
      button.setAttribute('aria-expanded', String(element === panel))
    }
  }
  function release() {
    pointers.release()
    runTouches.clear()
    screenTouches.clear()
    setRun(false)
    show()
  }
  // iOS WebKit은 touch-action과 user-scalable=no를 무시하고 페이지를 확대할 수 있어 기본 동작도 막는다.
  function blockZoom() {
    document.querySelector<HTMLMetaElement>('meta[name="viewport"]')!.content += ', maximum-scale=1, user-scalable=no'
    const options = { passive: false }
    const prevent = (e: Event) => { if (e.cancelable) e.preventDefault() }
    window.addEventListener('gesturestart', prevent, options)
    window.addEventListener('gesturechange', prevent, options)
    window.addEventListener('touchmove', e => { if (e.touches.length > 1) prevent(e) }, options)
    window.addEventListener('touchend', e => {
      // 이 버튼들은 click으로 동작하므로 touchend를 막으면 눌리지 않는다.
      if (!(e.target as Element).closest('section button, [data-mode], [data-sound], [data-action="Backslash"], [data-action="PageUp"]')) prevent(e)
    }, options)
  }
  function enable() {
    if (root.classList.contains('touch')) return
    root.classList.add('touch')
    blockZoom()
    return true
  }
  if (matchMedia('(pointer: coarse)').matches) enable()
  function activate() {
    if (enable()) onTouch?.()
  }
  window.addEventListener('touchstart', activate, { passive: true })
  matchMedia('(orientation: portrait)').addEventListener('change', release)
  window.addEventListener('orientationchange', release)

  function press(action: string, id: number, x: number, y: number) {
    if (action === 'run') setRun(!running)
    else if (action === 'weapon') {
      if (!weapons.hidden) release()
      else show(weapons)
    } else if (action === 'settings') show(settings.hidden ? settings : undefined)
    else if (action.startsWith('Digit')) {
      release()
      input.down(action, menu, 'weapon')
      input.up(action, 'weapon')
    } else if (['Backquote','BracketLeft','BracketRight','Backslash','PageUp'].includes(action)) {
      if (action === 'Backslash') release()
      shortcut(action)
    } else pointers.start(id, action, x, y, menu)
  }
  window.addEventListener('pointerdown', e => {
    const target = e.target as HTMLElement
    // 첫 터치에서 격자를 다시 만들면 누른 문자 노드가 사라진다.
    const main = target.closest('main')
    if (e.pointerType === 'touch') activate()
    if (!root.classList.contains('touch')) return
    const control = target.closest<HTMLElement>('[data-action]')
    if (!settings.hidden && e.pointerType === 'touch' && main && !target.closest('button')) {
      // 설정을 닫는 터치는 회전이나 전체 화면으로 이어지지 않는다.
      e.preventDefault()
      show()
      return
    }
    const screen = main && !target.closest('section')
    if (!control && (!screen || e.pointerType !== 'touch')) return
    e.preventDefault()
    const capture = screen ? canvas : target
    capture.setPointerCapture(e.pointerId)
    if (screen && playing && !menu) screenTouches.add(e.pointerId)
    let action = control?.dataset.action
    if (screen) {
      const view = canvas.getBoundingClientRect()
      if (e.clientX >= view.left + view.width / 2) action = 'turn'
    }
    // 파일 선택과 전체 화면은 터치가 끝날 때 사용자 활성화가 생긴다.
    if (action === 'run') runTouches.add(e.pointerId)
    else if (action && action !== 'Backslash' && action !== 'PageUp')
      press(action, e.pointerId, e.clientX, e.clientY)
  })
  window.addEventListener('pointermove', e => pointers.move(e.pointerId, e.clientX, e.clientY, menu))
  function cancel(e: PointerEvent) {
    runTouches.delete(e.pointerId)
    screenTouches.delete(e.pointerId)
    pointers.end(e.pointerId)
  }
  window.addEventListener('pointercancel', cancel)
  window.addEventListener('lostpointercapture', cancel)
  window.addEventListener('pointerup', e => {
    if (runTouches.has(e.pointerId)) setRun(!running)
    if (playing && !menu && screenTouches.has(e.pointerId) && !full.hidden && !document.fullscreenElement) shortcut('PageUp')
    cancel(e)
  })
  pad.onclick = e => {
    const action = (e.target as HTMLElement).closest<HTMLElement>('[data-action]')?.dataset.action
    if (action && (!e.detail || action === 'PageUp' || action === 'Backslash')) {
      press(action, -1, 0, 0)
      pointers.end(-1)
    }
  }
  return {
    release,
    sync(active: boolean, inMenu: boolean, levelTime = 0) {
      // 사망 후 같은 레벨을 다시 불러오면 플레이 상태는 그대로지만 엔진 입력은 초기화된다.
      const reloaded = levelTime < lastLevelTime
      lastLevelTime = levelTime
      if (!reloaded && playing === active && menu === inMenu) return
      release()
      playing = active
      menu = inMenu
      answers.hidden = !inMenu
      root.classList.toggle('playing', active)
    },
  }
}
