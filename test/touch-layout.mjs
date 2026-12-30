// 터치 모드에서 게임 화면을 그린 뒤 브라우저에서 실행한다.
export function checkTouchLayout() {
  const canvas = document.querySelector('canvas').getBoundingClientRect()
  const buttons = [...document.querySelectorAll('#pad button')].filter(b => b.offsetWidth)
  if (!buttons.length || !canvas.width) throw Error('Touch controls and game must be visible')
  for (const button of buttons) {
    const r = button.getBoundingClientRect()
    if (r.width < 44 || r.height < 44 || r.left < 0 || r.top < 0 ||
        r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || button.scrollWidth > button.clientWidth + 1)
      throw Error('Clipped or undersized target: ' + button.textContent)
    if (r.right > canvas.left && r.left < canvas.left + canvas.width / 2 &&
        r.top < canvas.top + canvas.height / 20 && r.bottom > canvas.top)
      throw Error('Game message covered by ' + button.textContent)
  }
  return [innerWidth, innerHeight, buttons.length]
}
