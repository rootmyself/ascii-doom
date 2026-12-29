import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

import {
  downloadWad,
  extractDoom1Wad,
} from '../scripts/fetch-wad.mjs';
import { makeTempDir, wadBytes } from './helpers.mjs';

function tarHeader({ name, size, sizeField, type = '0' }) {
  const header = Buffer.alloc(512);
  header.write(name.slice(0, 100), 0, 'utf8');
  header.write('0000644\0', 100, 'ascii');
  header.write('0000000\0', 108, 'ascii');
  header.write('0000000\0', 116, 'ascii');
  const sizeText = sizeField ?? `${size.toString(8).padStart(11, '0')}\0`;
  header.write(sizeText.slice(0, 12), 124, 'ascii');
  header.write('00000000000\0', 136, 'ascii');
  header.fill(0x20, 148, 156);
  header.write(type, 156, 'ascii');
  header.write('ustar\0', 257, 'ascii');
  header.write('00', 263, 'ascii');
  let sum = 0;
  for (const b of header) sum += b;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return header;
}

function makeTar(entries) {
  const parts = [];
  for (const entry of entries) {
    const data = entry.data ?? Buffer.alloc(0);
    parts.push(tarHeader({ ...entry, size: entry.size ?? data.length }));
    if (data.length > 0) {
      parts.push(data);
      const pad = (512 - (data.length % 512)) % 512;
      if (pad > 0) parts.push(Buffer.alloc(pad));
    }
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

test('fetch-wad tar parser rejects a negative size field', () => {
  const tar = makeTar([{ name: 'doom1.wad', size: 0, sizeField: '-0000000001', data: Buffer.alloc(0) }]);
  assert.throws(() => extractDoom1Wad(gzipSync(tar)), /negative.*size|size.*negative/i);
});

test('fetch-wad tar parser rejects invalid and out-of-bounds sizes', () => {
  const invalid = makeTar([{ name: 'doom1.wad', size: 0, sizeField: '0000000009', data: Buffer.alloc(0) }]);
  assert.throws(() => extractDoom1Wad(gzipSync(invalid)), /invalid size/i);

  const oob = makeTar([{ name: 'doom1.wad', size: 4, data: Buffer.from('abcd') }]);
  oob.write('0000010000\0', 124, 'ascii'); // 4096 bytes, past the archive end
  assert.throws(() => extractDoom1Wad(gzipSync(oob)), /out of bounds/i);
});

test('fetch-wad tar parser accepts a root-level doom1.wad entry', () => {
  const content = Buffer.from('root level wad payload');
  const tar = makeTar([{ name: 'doom1.wad', data: content }]);
  const extracted = extractDoom1Wad(gzipSync(tar));
  assert.ok(extracted);
  assert.deepEqual(extracted, content);
});

test('fetch-wad rejects archives over the compressed or inflated size caps', () => {
  const tar = makeTar([{ name: 'doom1.wad', data: Buffer.from('x') }]);
  const gz = gzipSync(tar);
  assert.throws(() => extractDoom1Wad(gz, { maxCompressedBytes: gz.length - 1 }), /compressed.*exceeds/i);
  assert.throws(() => extractDoom1Wad(gz, { maxInflatedBytes: 256 }), /inflated.*exceeds/i);
});

test('fetch-wad stalled body hits the injectable deadline without internet', { timeout: 5000 }, async () => {
  const tmp = makeTempDir('ad-fetch-stall-');
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/gzip' });
    res.write(Buffer.from([0x1f, 0x8b, 0x08, 0x00]));
    // Never end the response: the client must hit its deadline.
  });
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const dest = join(tmp.dir, 'out.wad');
    const started = Date.now();
    await assert.rejects(
      downloadWad({ url: `http://127.0.0.1:${port}/stall`, dest, deadlineMs: 250 }),
      /timed out/i,
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 5000, `deadline took too long: ${elapsed} ms`);
    assert.equal(existsSync(dest), false, 'no destination file should be written on timeout');
    assert.deepEqual(readdirSync(tmp.dir), []);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    tmp.cleanup();
  }
});

test('fetch-wad removes its temporary destination file when rename fails', async () => {
  const tmp = makeTempDir('ad-fetch-rename-');
  const tar = makeTar([{ name: 'doom1.wad', data: wadBytes }]);
  const archive = gzipSync(tar);
  const server = http.createServer((req, res) => {
    res.writeHead(200, {
      'content-type': 'application/gzip',
      'content-length': String(archive.length),
    });
    res.end(archive);
  });
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const dest = join(tmp.dir, 'dest-is-a-directory');
    mkdirSync(dest);
    await assert.rejects(
      downloadWad({ url: `http://127.0.0.1:${port}/wad.tar.gz`, dest, deadlineMs: 10_000 }),
      (err) => {
        // Download, decompression and digest verification succeed; the
        // failure must be the final rename onto an existing directory.
        assert.equal(err.syscall, 'rename', `expected rename failure, got: ${err.message}`);
        assert.ok(['EISDIR', 'ENOTDIR', 'EEXIST', 'EPERM'].includes(err.code), `unexpected error code ${err.code}`);
        return true;
      },
    );
    const leftovers = readdirSync(tmp.dir).filter((name) => name.includes('.tmp-'));
    assert.deepEqual(leftovers, [], 'temporary destination file was not removed');
    assert.deepEqual(readdirSync(tmp.dir), ['dest-is-a-directory']);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    tmp.cleanup();
  }
});
