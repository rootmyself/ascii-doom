export const grids = [[80,25], [120,40], [160,50], [240,75]]
export const originalTheme = 'Original'
export const themes = [[originalTheme,'#f3f3f3'], ['Green','#73ff91'], ['Amber','#ffbe53'], ['White','#f3f3f3']]

function index(raw: string | null, count: number, fallback: number) {
  return raw && /^\d$/.test(raw) && Number(raw) < count ? Number(raw) : fallback
}

// 예전에는 테마가 녹색·호박색·흰색 세 개뿐이라 0·1·2가 저장됐다. 같은 색 이름으로 옮긴다.
const legacyThemes = new Map([
  ['0', 'Green'], ['1', 'Amber'], ['2', 'White'],
  ['원색', originalTheme], ['녹색', 'Green'], ['호박색', 'Amber'], ['흰색', 'White'],
])

function themeIndex(raw: string | null) {
  if (!raw) return 0
  const theme = legacyThemes.get(raw) ?? raw
  return Math.max(0, themes.findIndex(([name]) => name === theme))
}

export function settings(grid: string | null, theme: string | null, mode: string | null = null) {
  return { grid: index(grid, grids.length, 3), theme: themeIndex(theme), mode: mode === 'pixel' ? 'pixel' : 'ascii' }
}

// Sound is on by default; only the explicitly stored "1" mutes it.
export function mutedSetting(raw: string | null) {
  return raw === '1'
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
