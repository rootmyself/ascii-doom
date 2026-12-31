export interface Engine {
  HEAPU8: Uint8Array
  FS: {writeFile(path: string, bytes: Uint8Array): void}
  _malloc(size: number): number
  _free(ptr: number): void
  stringToUTF8(text: string, ptr: number, length: number): void
  UTF8ToString(ptr: number): string
  _ad_start(count: number, argv: number): number
  _ad_tick(): number
  _ad_message(): number
  _ad_state(): number
  _ad_framebuffer(): number
  _ad_marks(): number
  _ad_palette(): number
  _ad_key(down: number, key: number): number
  _ad_mouse(buttons: number, dx: number, dy: number): void
  _ad_audio_render(frames: number): number
  _ad_audio_reset(): void
}

export function message(m: Engine) {
  return m.UTF8ToString(m._ad_message())
}

type Env = { BASE_URL?: string; VITE_DEFAULT_WAD?: string }
const env = (import.meta as ImportMeta & { env?: Env }).env

const knownWads = new Set([
  'doom.wad', 'doom1.wad', 'doom2.wad', 'tnt.wad', 'plutonia.wad',
  'freedoom1.wad', 'freedoom2.wad', 'freedm.wad', 'chex.wad', 'hacx.wad',
])

export function resolveDefaultWad(name = env?.VITE_DEFAULT_WAD) {
  const lower = (name ?? 'doom1.wad').toLowerCase()
  return knownWads.has(lower) ? lower : 'doom1.wad'
}

const defaultWadName = resolveDefaultWad()

export function gameUrl(path: string, base = env?.BASE_URL ?? '/') {
  return base.replace(/\/?$/, '/') + path.replace(/^\/+/, '')
}

async function defaultWad() {
  try {
    const response = await fetch(gameUrl(`wad/${defaultWadName}`))
    if (!response.ok || response.headers.get('content-type')?.includes('text/html')) throw Error()
    return await response.arrayBuffer()
  } catch {
    throw Error(defaultWadName === 'doom1.wad'
      ? 'Could not load the default WAD. Run npm run fetch-wad and restart.'
      : `Could not load the default WAD (${defaultWadName}). Check your connection and reload the page.`)
  }
}

export function wadPath(name = 'doom1.wad') {
  const lower = name.toLowerCase()
  return knownWads.has(lower) ? '/' + lower : '/game.wad'
}

// 실패한 모듈 URL은 브라우저가 계속 거부할 수 있어 성공한 주소를 재사용한다.
let attempt = 0

export async function start(file?: File) {
  const name = file ? file.name : defaultWadName
  const bytes = file ? await file.arrayBuffer() : await defaultWad()
  let m: Engine
  try {
    const url = gameUrl('build/engine/doom.mjs') + (attempt ? `?retry=${attempt}` : '')
    const module = await import(/* @vite-ignore */ url)
    m = await module.default()
  } catch {
    attempt++
    const hint = (env?.BASE_URL ?? '/') === '/'
      ? 'Run npm run build:engine and restart.'
      : 'Check your connection and reload the page.'
    throw Error('Could not load the engine. ' + hint)
  }
  const path = wadPath(name)
  m.FS.writeFile(path, new Uint8Array(bytes))
  const args = ['doom', '-iwad', path]
  const argv = m._malloc(args.length * 4)
  const strings = args.map(arg => {
    const ptr = m._malloc(arg.length + 1)
    m.stringToUTF8(arg, ptr, arg.length + 1)
    return ptr
  })
  new Uint32Array(m.HEAPU8.buffer, argv, args.length).set(strings)
  const status = m._ad_start(args.length, argv)
  strings.forEach(ptr => m._free(ptr))
  m._free(argv)
  if (status) throw Error('Could not start the WAD. ' + message(m))
  return m
}
