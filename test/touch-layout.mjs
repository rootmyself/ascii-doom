// 터치 모드에서 게임 화면을 그린 뒤 브라우저에서 실행한다.
export function checkTouchLayout() {
  const canvas = document.querySelector('canvas').getBoundingClientRect()
  const panel = document.querySelector('#weapons')
  if (panel.hidden) document.querySelector('[data-action="weapon"]').click()
  if (panel.hidden || panel.querySelectorAll('button').length !== 7) throw Error('Weapon panel unavailable')
  const weapons = panel.getBoundingClientRect()
  if (weapons.left < canvas.right && weapons.right > canvas.left &&
      weapons.top < canvas.bottom && weapons.bottom > canvas.bottom - canvas.height * 32 / 200)
    throw Error('Weapon panel covers status bar')
  const turn = document.querySelector('[data-action="turnStick"]')
  const fire = document.querySelector('[data-action="fire"]')
  function checkTurn() {
    const r = turn.getBoundingClientRect()
    const f = fire.getBoundingClientRect()
    if (r.width < 45 || r.left < 0 || r.bottom > innerHeight + 1 || r.right >= f.left ||
        r.bottom <= f.top || !turn.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)))
      throw Error('Turn stick unavailable beside Fire')
    for (const control of document.querySelectorAll('#pad button, [data-action="stick"], #weapons')) {
      const c = control.getBoundingClientRect()
      if (r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top)
        throw Error('Turn stick overlaps ' + control.textContent)
    }
    if (r.left < canvas.right && r.right > canvas.left && r.top < canvas.bottom && r.bottom > canvas.top &&
        (r.top < canvas.top + canvas.height / 20 || r.bottom > canvas.bottom - canvas.height * 32 / 200))
      throw Error('Turn stick covers messages or status bar')
  }
  checkTurn()
  const label = turn.querySelector('span')
  for (const stick of [turn, document.querySelector('[data-action="stick"]')]) {
    const r = stick.getBoundingClientRect()
    const x = r.left + r.width / 2, y = r.top + r.height / 2
    const send = (type, dx, dy) => stick.dispatchEvent(new PointerEvent(type, {
      bubbles: true, pointerType: 'touch', pointerId: 99, clientX: x + dx, clientY: y + dy,
    }))
    // 합성 이벤트는 브라우저가 관리하는 실제 포인터를 캡처할 수 없다.
    stick.setPointerCapture = () => {}
    try {
      send('pointerdown', 0, 0)
      for (const dx of [100, -100, 0]) {
        send('pointermove', dx, dx === 0 ? 100 : 0)
        const k = stick.querySelector('i').getBoundingClientRect()
        const distance = Math.hypot(k.left + k.width / 2 - x, k.top + k.height / 2 - y)
        if (distance + k.width / 2 > Math.min(r.width, r.height) / 2 || k.right > fire.getBoundingClientRect().left)
          throw Error('Knob exceeds stick boundary')
        if (dx && distance < 10) throw Error('Knob did not move')
        if (stick === turn && label && label.getBoundingClientRect().bottom >= k.top)
          throw Error('Turn label overlaps knob')
      }
    } finally {
      send('pointercancel', 0, 0)
      delete stick.setPointerCapture
    }
  }
  if (!label?.offsetWidth || label.textContent !== 'Turn') throw Error('Missing visible Turn label')
  const buttons = [...document.querySelectorAll('#pad button')].filter(b => b.offsetWidth)
  if (!buttons.length || !canvas.width) throw Error('Touch controls and game must be visible')
  for (const button of buttons) {
    const r = button.getBoundingClientRect()
    if (!panel.contains(button) && r.left < weapons.right && r.right > weapons.left &&
        r.top < weapons.bottom && r.bottom > weapons.top)
      throw Error('Weapon panel overlaps ' + button.textContent)
    if (button.matches('.movement button, .actions button') &&
        document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) !== button)
      throw Error('Blocked control: ' + button.textContent)
    if (panel.contains(button) && (button.offsetWidth < 45 || button.offsetHeight < 45 ||
        button.offsetLeft + button.offsetWidth > panel.clientWidth + 1))
      throw Error('Clipped or undersized weapon: ' + button.textContent)
    if (r.width < 44 || r.height < 44 || r.left < 0 || r.top < 0 ||
        r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || button.scrollWidth > button.clientWidth + 1)
      throw Error('Clipped or undersized target: ' + button.textContent)
    if (r.right > canvas.left && r.left < canvas.left + canvas.width / 2 &&
        r.top < canvas.top + canvas.height / 20 && r.bottom > canvas.top)
      throw Error('Game message covered by ' + button.textContent)
  }
  return [innerWidth, innerHeight, buttons.length]
}
