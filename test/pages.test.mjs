import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { ROOT, makeTempDir } from './helpers.mjs'

const VITE = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js')

function build(outDir, { base, defaultWad } = {}) {
  const env = { ...process.env }
  delete env.VITE_DEFAULT_WAD
  if (defaultWad !== undefined) env.VITE_DEFAULT_WAD = defaultWad
  const args = [VITE, 'build', '--outDir', outDir, '--emptyOutDir']
  if (base !== undefined) args.push(`--base=${base}`)
  execFileSync(process.execPath, args, { cwd: ROOT, env, stdio: 'pipe' })
}

function bundleScripts(dir) {
  return readdirSync(dir, { recursive: true })
    .filter(file => /assets[/\\].*\.js$/.test(file))
    .map(file => readFileSync(join(dir, file), 'utf8'))
    .join('\n')
}

test('Pages build serves engine and Freedoom under /ascii-doom/ without 404', async t => {
  const temp = makeTempDir('ascii-pages-')
  t.after(temp.cleanup)
  build(temp.dir, { base: '/ascii-doom/', defaultWad: 'freedoom1.wad' })
  const files = readdirSync(temp.dir, { recursive: true })
  assert.ok(files.includes('build/engine/doom.mjs'))
  assert.ok(files.includes('build/engine/doom.wasm'))
  const html = readFileSync(join(temp.dir, 'index.html'), 'utf8')
  assert.match(html, /\/ascii-doom\/assets\//)
  const script = bundleScripts(temp.dir)
  assert.match(script, /BASE_URL:[`"']\/ascii-doom\/[`"']/)
  assert.match(script, /VITE_DEFAULT_WAD:[`"']freedoom1\.wad[`"']/)
  assert.match(script, /build\/engine\/doom\.mjs/)
  assert.match(script, /wad\//)

  mkdirSync(join(temp.dir, 'wad'), { recursive: true })
  writeFileSync(join(temp.dir, 'wad', 'freedoom1.wad'), 'IWAD-placeholder')
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' }
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]
    if (!path.startsWith('/ascii-doom/')) return res.writeHead(404).end()
    const rel = path.slice('/ascii-doom/'.length) || 'index.html'
    try {
      const body = readFileSync(join(temp.dir, rel))
      res.writeHead(200, { 'content-type': types[extname(rel)] ?? 'application/octet-stream' }).end(body)
    } catch {
      res.writeHead(404).end()
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const origin = `http://127.0.0.1:${server.address().port}`
  const get = async url => {
    const response = await fetch(url)
    await response.arrayBuffer()
    return response.status
  }
  assert.equal(await get(`${origin}/ascii-doom/`), 200)
  const assets = [...html.matchAll(/(?:src|href)="(\/ascii-doom\/[^"]+)"/g)].map(match => match[1])
  assert.ok(assets.length >= 2)
  for (const asset of assets) assert.equal(await get(origin + asset), 200, asset)
  for (const url of ['/ascii-doom/build/engine/doom.mjs', '/ascii-doom/build/engine/doom.wasm', '/ascii-doom/wad/freedoom1.wad'])
    assert.equal(await get(origin + url), 200, url)
})

test('local build keeps root URLs and doom1.wad as default', t => {
  const temp = makeTempDir('ascii-local-')
  t.after(temp.cleanup)
  build(temp.dir)
  const script = bundleScripts(temp.dir)
  assert.match(script, /BASE_URL:[`"']\/[`"']/)
  assert.match(script, /build\/engine\/doom\.mjs/)
  assert.doesNotMatch(script, /VITE_DEFAULT_WAD:[`"']freedoom1\.wad[`"']/)
})
