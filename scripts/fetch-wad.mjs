#!/usr/bin/env node
// Downloads the shareware DOOM1.WAD v1.9 and verifies its size and digests.
// Usage:
//   node scripts/fetch-wad.mjs            download to wad/doom1.wad if absent/invalid
//   node scripts/fetch-wad.mjs --check F  verify only, exit non-zero on mismatch
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

export const SIZE = 4196020;
export const MD5 = 'f0cefca49926d00903cf57551d901abe';
export const SHA256 = '1d7d43be501e67d927e415e0b8f3e29c3bf33075e859721816f652a526cac771';
// Debian's packaged shareware WAD tarball; long-standing HTTPS mirror.
export const SOURCE_URL =
  'https://deb.debian.org/debian/pool/non-free/d/doom-wad-shareware/doom-wad-shareware_1.9.fixed.orig.tar.gz';
export const DEFAULT_DEADLINE_MS = 30_000;
export const MAX_COMPRESSED_BYTES = 8 * 1024 * 1024;
export const MAX_INFLATED_BYTES = 8 * 1024 * 1024;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_DEST = join(ROOT, 'wad', 'doom1.wad');

export function verify(buf) {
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

function parseTarNumber(field, label) {
  // ustar numeric fields are NUL/space terminated octal ASCII.
  const raw = Buffer.from(field);
  if (raw.length > 0 && (raw[0] & 0x80) !== 0) {
    throw new Error(`invalid ${label} field in tar header (negative/base-256 encoding)`);
  }
  let text = raw.toString('ascii');
  const nul = text.indexOf('\0');
  if (nul !== -1) text = text.slice(0, nul);
  text = text.trim();
  if (text === '') return 0;
  if (text.startsWith('-')) throw new Error(`negative ${label} field in tar header`);
  if (!/^[0-7]+$/.test(text)) throw new Error(`invalid ${label} field in tar header`);
  const value = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(value)) throw new Error(`${label} field in tar header is out of range`);
  return value;
}

// Minimal ustar reader: finds a regular file named doom1.wad at the archive
// root or inside a directory. All sizes are bounds-checked before use.
export function extractDoom1Wad(
  tarGz,
  { maxCompressedBytes = MAX_COMPRESSED_BYTES, maxInflatedBytes = MAX_INFLATED_BYTES } = {},
) {
  if (tarGz.length > maxCompressedBytes) {
    throw new Error(`compressed archive exceeds limit (${maxCompressedBytes} bytes)`);
  }
  let tar;
  try {
    tar = gunzipSync(tarGz, { maxOutputLength: maxInflatedBytes });
  } catch (err) {
    if (err && (err.code === 'ERR_BUFFER_TOO_LARGE' || /larger than/i.test(err.message))) {
      throw new Error(`inflated archive exceeds limit (${maxInflatedBytes} bytes)`);
    }
    throw new Error(`could not decompress archive: ${err.message}`);
  }
  if (tar.length > maxInflatedBytes) {
    throw new Error(`inflated archive exceeds limit (${maxInflatedBytes} bytes)`);
  }

  let offset = 0;
  let longName = null;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const nameField = header.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '');
    const size = parseTarNumber(header.subarray(124, 136), 'size');
    const type = String.fromCharCode(header[156]);
    const fullName = longName ?? (prefix ? `${prefix}/${nameField}` : nameField);
    longName = null;

    const dataStart = offset + 512;
    if (size > tar.length - dataStart) {
      throw new Error(`tar entry size ${size} is out of bounds for ${JSON.stringify(fullName)}`);
    }
    if (size > maxInflatedBytes) {
      throw new Error(`tar entry size ${size} exceeds limit (${maxInflatedBytes} bytes)`);
    }
    const padded = Math.ceil(size / 512) * 512;
    if (padded > tar.length - dataStart) {
      throw new Error(`tar entry padding is out of bounds for ${JSON.stringify(fullName)}`);
    }
    const data = tar.subarray(dataStart, dataStart + size);

    if (type === 'L') {
      longName = data.toString('utf8').replace(/\0.*$/s, '');
    } else if (type === '0' || type === '\0') {
      const lower = fullName.toLowerCase();
      if (lower === 'doom1.wad' || lower.endsWith('/doom1.wad')) {
        return Buffer.from(data);
      }
    }
    offset = dataStart + padded;
  }
  return null;
}

function cleanupTemporary(path) {
  try {
    rmSync(path, { force: true });
  } catch {
    // ignore cleanup errors
  }
}

export async function downloadWad({
  url = SOURCE_URL,
  dest = DEFAULT_DEST,
  deadlineMs = DEFAULT_DEADLINE_MS,
  maxCompressedBytes = MAX_COMPRESSED_BYTES,
  maxInflatedBytes = MAX_INFLATED_BYTES,
} = {}) {
  if (!(deadlineMs > 0)) throw new Error('download deadline must be positive');
  const tmp = mkdtempSync(join(tmpdir(), 'doom-wad-'));
  const controller = new AbortController();
  let timedOut = false;
  const deadlineError = () => new Error(`download timed out after ${deadlineMs} ms`);
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, deadlineMs);
  try {
    console.log(`downloading ${url}`);
    let res;
    try {
      res = await fetch(url, { redirect: 'follow', signal: controller.signal });
    } catch (err) {
      if (timedOut) throw deadlineError();
      throw err;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    const contentLength = Number(res.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > maxCompressedBytes) {
      throw new Error(`compressed archive exceeds limit (${maxCompressedBytes} bytes)`);
    }
    if (!res.body) throw new Error('response has no body');
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        let result;
        try {
          result = await reader.read();
        } catch (err) {
          if (timedOut) throw deadlineError();
          throw err;
        }
        if (result.done) break;
        total += result.value.length;
        if (total > maxCompressedBytes) {
          try {
            await reader.cancel();
          } catch {
            // ignore cancel errors
          }
          throw new Error(`compressed archive exceeds limit (${maxCompressedBytes} bytes)`);
        }
        chunks.push(Buffer.from(result.value));
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }
    if (timedOut) throw deadlineError();
    const archive = Buffer.concat(chunks, total);
    const wad = extractDoom1Wad(archive, { maxCompressedBytes, maxInflatedBytes });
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
    const tmpDest = `${dest}.tmp-${process.pid}-${Date.now()}`;
    try {
      writeFileSync(tmpDest, wad);
      renameSync(tmpDest, dest);
    } catch (err) {
      cleanupTemporary(tmpDest);
      throw err;
    }
    console.log(`wrote ${dest} (${wad.length} bytes, sha256 ${result.sha256})`);
    return { dest, size: wad.length, sha256: result.sha256 };
  } finally {
    clearTimeout(timer);
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function main(args) {
  if (args[0] === '--check') {
    if (args.length !== 2) {
      console.error('usage: node scripts/fetch-wad.mjs --check <path>');
      return 2;
    }
    const file = resolve(args[1]);
    if (!checkFile(file)) return 1;
    console.log(`ok: ${file}`);
    return 0;
  }
  if (args.length !== 0) {
    console.error('usage: node scripts/fetch-wad.mjs [--check <path>]');
    return 2;
  }
  if (checkFile(DEFAULT_DEST, true)) {
    console.log(`ok: ${DEFAULT_DEST} already present and valid`);
    return 0;
  }
  try {
    await downloadWad();
    return 0;
  } catch (err) {
    console.error(`error: ${err.message}`);
    return 1;
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.exit(await main(process.argv.slice(2)));
}
