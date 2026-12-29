export const grids = [[80,25], [120,40], [160,50], [240,75], [320,100], [320,150], [320,200]]
export const originalTheme = '원색'
export const themes = [['원색','#f3f3f3'], ['녹색','#73ff91'], ['호박색','#ffbe53'], ['흰색','#f3f3f3']]

function index(raw: string | null, count: number, fallback: number) {
  return raw && /^\d$/.test(raw) && Number(raw) < count ? Number(raw) : fallback
}

// 예전에는 테마가 녹색·호박색·흰색 세 개뿐이라 0·1·2가 저장됐다. 같은 색 이름으로 옮긴다.
const legacyThemes = ['녹색', '호박색', '흰색']

function themeIndex(raw: string | null) {
  if (!raw) return 0
  const byName = themes.findIndex(([name]) => name === raw)
  if (byName >= 0) return byName
  if (/^\d$/.test(raw) && Number(raw) < legacyThemes.length) {
    return themes.findIndex(([name]) => name === legacyThemes[Number(raw)])
  }
  return 0
}

export function settings(grid: string | null, theme: string | null) {
  return { grid: index(grid, grids.length, 3), theme: themeIndex(theme) }
}

export function clock() {
  let last: number | undefined
  let remainder = 0
  return (now: number) => {
    remainder += (now - (last ?? now)) * 35
    last = now
    const due = Math.floor(remainder / 1000)
    remainder %= 1000
    return Math.min(4, due)
  }
}
