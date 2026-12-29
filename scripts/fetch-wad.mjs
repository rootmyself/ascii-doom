#!/usr/bin/env node
// Downloads the shareware DOOM1.WAD v1.9 and verifies its size and digests.
// Usage:
//   node scripts/fetch-wad.mjs            download to wad/doom1.wad if absent/invalid
//   node scripts/fetch-wad.mjs --check F  verify only, exit non-zero on mismatch
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const SIZE = 4196020;
const MD5 = 'f0cefca49926d00903cf57551d901abe';
const SHA256 = '1d7d43be501e67d927e415e0b8f3e29c3bf33075e859721816f652a526cac771';
// Debian's packaged shareware WAD tarball; long-standing HTTPS mirror.
const SOURCE_URL =
  'https://deb.debian.org/debian/pool/non-free/d/doom-wad-shareware/doom-wad-shareware_1.9.fixed.orig.tar.gz';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_DEST = join(ROOT, 'wad', 'doom1.wad');

function verify(buf) {
  const errors = [];
  const md5 = createHash('md5').update(buf).digest('hex');
  const sha256 = createHash('sha256').update(buf).digest('hex');
  if (buf.length !== SIZE) errors.push(`size ${buf.length} != expected ${SIZE}`);
  if (md5 !== MD5) errors.push(`MD5 ${md5} != expected ${MD5}`);
  if (sha256 !== SHA256) errors.push(`SHA-256 ${sha256} != expected ${SHA256}`);
  return { ok: errors.length === 0, errors, md5, sha256 };
}

function checkFile(file, quiet = false) {
  if (!existsSync(file)) {
    if (!quiet) console.error(`error: WAD not found: ${file}`);
    return false;
  }
  const buf = readFileSync(file);
  const result = verify(buf);
  if (!result.ok) {
    console.error(`error: WAD verification failed: ${file}`);
    for (const e of result.errors) console.error(`  ${e}`);
    if (buf.length === SIZE && result.md5 === MD5 && result.sha256 !== SHA256) {
      console.error('  size and MD5 match but SHA-256 differs; stopping without changing expected values.');
    }
    return false;
  }
  return true;
}

// Minimal ustar reader: finds the regular-file entry whose basename is doom1.wad.
function extractDoom1Wad(tarGz) {
  const tar = gunzipSync(tarGz);
  let offset = 0;
  let longName = null;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const nameField = header.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '');
    const sizeField = header.subarray(124, 136).toString('ascii').replace(/\0.*$/s, '').trim();
    const size = parseInt(sizeField || '0', 8);
    const type = String.fromCharCode(header[156]);
    const fullName = longName ?? (prefix ? `${prefix}/${nameField}` : nameField);
    longName = null;
    const dataStart = offset + 512;
    const data = tar.subarray(dataStart, dataStart + size);
    if (type === 'L') {
      longName = data.toString('utf8').replace(/\0.*$/s, '');
    } else if ((type === '0' || type === '\0') && fullName.toLowerCase().endsWith('/doom1.wad')) {
      return Buffer.from(data);
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return null;
}

async function download(dest) {
  const tmp = mkdtempSync(join(tmpdir(), 'doom-wad-'));
  try {
    const archivePath = join(tmp, 'shareware.tar.gz');
    console.log(`downloading ${SOURCE_URL}`);
    const res = await fetch(SOURCE_URL, { redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    writeFileSync(archivePath, Buffer.from(await res.arrayBuffer()));
    const wad = extractDoom1Wad(readFileSync(archivePath));
    if (!wad) throw new Error('doom1.wad not found inside source archive');
    const result = verify(wad);
    if (!result.ok) {
      for (const e of result.errors) console.error(`  ${e}`);
      if (wad.length === SIZE && result.md5 === MD5 && result.sha256 !== SHA256) {
        console.error('size and MD5 match but SHA-256 differs; stopping without changing expected values.');
      }
      throw new Error('downloaded WAD failed verification');
    }
    mkdirSync(dirname(dest), { recursive: true });
    const tmpDest = `${dest}.tmp-${process.pid}`;
    writeFileSync(tmpDest, wad);
    renameSync(tmpDest, dest);
    console.log(`wrote ${dest} (${wad.length} bytes, sha256 ${result.sha256})`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
if (args[0] === '--check') {
  if (args.length !== 2) {
    console.error('usage: node scripts/fetch-wad.mjs --check <path>');
    process.exit(2);
  }
  const file = resolve(args[1]);
  if (!checkFile(file)) process.exit(1);
  console.log(`ok: ${file}`);
  process.exit(0);
} else if (args.length !== 0) {
  console.error('usage: node scripts/fetch-wad.mjs [--check <path>]');
  process.exit(2);
}

if (checkFile(DEFAULT_DEST, true)) {
  console.log(`ok: ${DEFAULT_DEST} already present and valid`);
  process.exit(0);
}
try {
  await download(DEFAULT_DEST);
} catch (err) {
  console.error(`error: ${err.message}`);
  process.exit(1);
}
