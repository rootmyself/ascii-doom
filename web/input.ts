const keys: Record<string, number> = {
  ArrowUp: 0xad, ArrowDown: 0xaf, ArrowLeft: 0xac, ArrowRight: 0xae,
  ControlLeft: 0xa3, ControlRight: 0xa3, Space: 0xa2,
  ShiftLeft: 0xb6, ShiftRight: 0xb6, AltLeft: 0xb8, AltRight: 0xb8,
  Comma: 0xa0, Period: 0xa1, Escape: 27, Tab: 9, Enter: 13, NumpadEnter: 13,
  Backspace: 127, Pause: 255, Minus: 45, Equal: 61, Slash: 47, Quote: 39,
  F11: 0xd7, F12: 0xd8,
}
const play: Record<string, number> = {
  KeyW: keys.ArrowUp, KeyS: keys.ArrowDown, KeyA: keys.Comma, KeyD: keys.Period,
  KeyJ: keys.ControlLeft,
}

export function binding(code: string, menu: boolean): number | undefined {
  if (!menu && Object.hasOwn(play, code)) return play[code]
  if (/^Key[A-Z]$/.test(code)) return code.toLowerCase().charCodeAt(3)
  if (/^Digit\d$/.test(code)) return code.charCodeAt(5)
  if (/^F([1-9]|10)$/.test(code)) return 0xba + Number(code.slice(1))
  if (Object.hasOwn(keys, code)) return keys[code]
}

export function keyboard(send: (pressed: boolean, key: number) => void) {
  const held = new Map<string, number>()
  const active = (key: number) => Array.from(held.values()).includes(key)
  return {
    down(code: string, menu: boolean, source = '') {
      const key = binding(code, menu)
      if (key === undefined || held.has(source + code)) return
      if (!active(key)) send(true, key)
      held.set(source + code, key)
    },
    up(code: string, source = '') {
      const key = held.get(source + code)
      if (key === undefined) return
      held.delete(source + code)
      if (!active(key)) send(false, key)
    },
    release() {
      for (const key of new Set(held.values())) send(false, key)
      held.clear()
    },
  }
}

export function controls(send: (pressed: boolean, key: number) => void,
                         mouse: (buttons: number, dx: number, dy: number) => void) {
  const keyboardInput = keyboard(send)
  const firing = new Set<'mouse' | 'touch'>()
  let requested = false
  let captured = false
  let escapeSent = false
  let suppressUntil = 0

  function releaseMouse() {
    firing.clear()
    mouse(0, 0, 0)
  }

  return {
    down(code: string, menu: boolean, source = '') {
      if (code === 'Escape') {
        if (performance.now() < suppressUntil) return
        if (captured) {
          escapeSent = true
          send(true, keys.Escape)
          send(false, keys.Escape)
          return
        }
      }
      keyboardInput.down(code, menu, source)
    },
    up(code: string, source = '') {
      if (code === 'Escape') suppressUntil = 0
      keyboardInput.up(code, source)
    },
    move(dx: number) { mouse(Number(firing.size > 0), dx, 0) },
    fire(down: boolean, source: 'mouse' | 'touch' = 'mouse') {
      if (down) firing.add(source)
      else firing.delete(source)
      mouse(Number(firing.size > 0), 0, 0)
    },
    release() {
      keyboardInput.release()
      releaseMouse()
    },
    requestExit() { requested = true },
    lockChanged(locked: boolean, playing: boolean, menu: boolean) {
      if (locked) {
        captured = true
        requested = escapeSent = false
        suppressUntil = 0
        return
      }
      if (!captured) return
      captured = false
      releaseMouse()
      if (requested || escapeSent || !playing || menu) return
      // 잠금 해제 뒤에 같은 Esc가 도착할 수 있고, keyup도 생략될 수 있다.
      suppressUntil = performance.now() + 150
      send(true, keys.Escape)
      send(false, keys.Escape)
    },
  }
}
