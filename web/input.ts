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
    down(code: string, menu: boolean) {
      const key = binding(code, menu)
      if (key === undefined || held.has(code)) return
      if (!active(key)) send(true, key)
      held.set(code, key)
    },
    up(code: string) {
      const key = held.get(code)
      if (key === undefined) return
      held.delete(code)
      if (!active(key)) send(false, key)
    },
    release() {
      for (const key of new Set(held.values())) send(false, key)
      held.clear()
    },
  }
}
