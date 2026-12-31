// 터치 모드에서 게임 화면을 그린 뒤 브라우저에서 실행한다.
export function checkTouchLayout() {
  const canvas = document.querySelector('#screen').getBoundingClientRect()
  const panel = document.querySelector('#weapons')
  checkTopBar()
  if (panel.hidden) document.querySelector('[data-action="weapon"]').click()
  if (panel.hidden || panel.querySelectorAll('button').length !== 7) throw Error('Weapon panel unavailable')
  const weapons = panel.getBoundingClientRect()
  const body = document.body.getBoundingClientRect()
  const style = document.defaultView.getComputedStyle(document.body)
  const left = parseFloat(style.paddingLeft), top = parseFloat(style.paddingTop)
  const width = body.width - left - parseFloat(style.paddingRight)
  const height = body.height - top - parseFloat(style.paddingBottom)
  const expected = Math.min(width, height * 4 / 3)
  const free = height - canvas.height
  const menuBottom = document.querySelector('.menu').getBoundingClientRect().bottom - body.top - top
  const above = matchMedia('(orientation: portrait)').matches
    ? Math.min(free, Math.max(menuBottom, free / 3))
    : free / 2
  if (Math.abs(canvas.left + canvas.width / 2 - body.left - left - width / 2) > 1 ||
      Math.abs(canvas.top - body.top - top - above) > 1 ||
      Math.abs(canvas.width - expected) > 2 || Math.abs(canvas.height - expected * .75) > 2)
    throw Error('Unexpected canvas size or position in the safe area')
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
  const controls = [...buttons, turn, document.querySelector('[data-action="stick"]')]
  for (const [i, control] of controls.entries()) {
    const r = control.getBoundingClientRect()
    if (r.left < 0 || r.right > innerWidth + 1 || r.top < 0 || r.bottom > innerHeight + 1)
      throw Error('Control outside viewport: ' + control.dataset.action)
    for (const other of controls.slice(i + 1)) {
      const c = other.getBoundingClientRect()
      if (r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top)
        throw Error('Overlapping controls: ' + control.dataset.action + ' / ' + other.dataset.action)
    }
  }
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
  }
  // 조작 버튼이 없는 오른쪽 화면은 드래그를 직접 받을 수 있어야 한다.
  for (const fraction of [.51, .75, .95]) {
    const x = canvas.left + canvas.width * fraction
    const y = canvas.top + canvas.height * .35
    const target = document.elementFromPoint(x, y)
    if (target !== document.querySelector('#screen') && !target?.closest('[data-action]'))
      throw Error('Drag area blocked')
  }
  return [innerWidth, innerHeight, buttons.length]
}

function checkTopBar() {
  const find = action => document.querySelector(`#pad [data-action="${action}"]`)
  const shown = element => element.getClientRects().length > 0
  const settings = document.querySelector('#settings'), gear = find('settings')
  const answersOpen = !document.querySelector('#answers').hidden
  if (!settings.hidden) gear.click()
  if (shown(document.querySelector('header'))) throw Error('Header visible in touch mode')
  for (const action of ['Backquote', 'BracketLeft', 'BracketRight', 'Backslash', 'PageUp'])
    if (shown(find(action))) throw Error('Closed settings show ' + action)
  for (const action of ['KeyY', 'KeyN', 'Enter'])
    if (shown(find(action)) !== answersOpen) throw Error('Menu answers visibility is wrong')
  const g = gear.getBoundingClientRect(), m = find('Escape').getBoundingClientRect()
  if (Math.abs(g.top - m.top) > 1 || g.left > innerWidth / 4 || m.right < innerWidth * 3 / 4)
    throw Error('Settings and Menu are not in the top corners')
  gear.click()
  if (settings.hidden || gear.getAttribute('aria-expanded') !== 'true') throw Error('Settings panel unavailable')
  const visible = [...document.querySelectorAll('#pad button, #pad [data-action]')].filter(shown)
  const panel = settings.getBoundingClientRect()
  for (const control of visible) {
    const r = control.getBoundingClientRect()
    if (r.left < 0 || r.top < 0 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1)
      throw Error('Control outside viewport with settings open: ' + control.dataset.action)
    if (settings.contains(control)) {
      if (r.width < 44 || r.height < 44 || control.scrollWidth > control.clientWidth + 1 ||
          document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) !== control)
        throw Error('Clipped, undersized or blocked setting: ' + control.textContent)
    } else if (r.left < panel.right && r.right > panel.left && r.top < panel.bottom && r.bottom > panel.top)
      throw Error('Settings panel overlaps ' + control.dataset.action)
  }
  gear.click()
}
