export const grids = [[80,25], [120,40], [160,50], [240,75], [320,100]]
export const themes = [['녹색','#73ff91'], ['호박색','#ffbe53'], ['흰색','#f3f3f3']]

function index(raw: string | null, count: number, fallback: number) {
  return raw && /^\d$/.test(raw) && Number(raw) < count ? Number(raw) : fallback
}

export function settings(grid: string | null, theme: string | null) {
  return { grid: index(grid, grids.length, 2), theme: index(theme, themes.length, 0) }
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
