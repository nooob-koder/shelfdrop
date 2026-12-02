import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'shelfdrop-test-'));
process.env.DATA_DIR = path.join(tmpRoot, 'data');
process.env.AUTO_DELETE_SECONDS = '1';

const { config } = await import('../src/config.js');
const { createApp } = await import('../src/server.js');
const { parseFilenameFallback } = await import('../src/calibre.js');

let server;
let baseUrl;

test.before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

test('parseFilenameFallback cleans author and title', () => {
  const res = parseFilenameFallback('Frank Herbert - Dune [z-lib.org].mobi');
  assert.equal(res.author, 'Frank Herbert');
  assert.equal(res.title, 'Dune');
});

test('health endpoint detects Calibre CLI', async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.calibre.available, true);
});

test('end-to-end MOBI -> EPUB conversion, cover embedding, OPDS download, and auto-delete', async () => {
  // Generate a real MOBI file using Calibre
  const srcTxt = path.join(tmpRoot, 'sample.txt');
  const srcMobi = path.join(tmpRoot, 'Ursula Le Guin - Sample Tale.mobi');
  await fs.writeFile(srcTxt, 'Chapter 1\n\nOnce upon a time in Earthsea.\n', 'utf8');
  await execFileAsync(config.ebookConvertBin, [srcTxt, srcMobi], { timeout: 60000 });

  // 1. Upload MOBI
  const mobiBuf = await fs.readFile(srcMobi);
  const uploadForm = new FormData();
  uploadForm.append('file', new Blob([mobiBuf], { type: 'application/x-mobipocket-ebook' }), 'Ursula Le Guin - Sample Tale.mobi');

  const uploadRes = await fetch(`${baseUrl}/api/upload`, { method: 'POST', body: uploadForm });
  assert.equal(uploadRes.status, 201);
  const { book: draft } = await uploadRes.json();
  assert.equal(draft.status, 'draft');
  assert.equal(draft.converted, true);
  assert.equal(draft.originalExt, 'MOBI');

  // 2. Upload custom 1x1 PNG cover
  const png1x1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  );
  const coverForm = new FormData();
  coverForm.append('cover', new Blob([png1x1], { type: 'image/png' }), 'cover.png');
  const coverRes = await fetch(`${baseUrl}/api/books/${draft.id}/cover`, {
    method: 'POST',
    body: coverForm
  });
  assert.equal(coverRes.status, 200);
  const { book: withCover } = await coverRes.json();
  assert.equal(withCover.hasCover, true);

  // 3. Finalize metadata & queue for Kindle
  const finRes = await fetch(`${baseUrl}/api/books/${draft.id}/finalize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'A Wizard of Earthsea',
      authors: 'Ursula K. Le Guin',
      comments: 'Classic fantasy novel.',
      tags: 'Fantasy'
    })
  });
  assert.equal(finRes.status, 200);
  const { book: queued } = await finRes.json();
  assert.equal(queued.status, 'queued');
  assert.equal(queued.title, 'A Wizard of Earthsea');

  // 4. Verify OPDS feed lists the book & cover
  const opdsRes = await fetch(`${baseUrl}/opds`);
  assert.equal(opdsRes.status, 200);
  const opdsXml = await opdsRes.text();
  assert.match(opdsXml, /A Wizard of Earthsea/);
  assert.match(opdsXml, /Ursula K\. Le Guin/);
  assert.match(opdsXml, new RegExp(`/opds/download/${draft.id}`));
  assert.match(opdsXml, new RegExp(`/opds/cover/${draft.id}`));

  // 5. Verify HEAD request does NOT delete or mark delivered
  const headRes = await fetch(`${baseUrl}/opds/download/${draft.id}`, { method: 'HEAD' });
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('content-type'), 'application/epub+zip');

  const checkAfterHead = await (await fetch(`${baseUrl}/api/books/${draft.id}`)).json();
  assert.equal(checkAfterHead.book.status, 'queued');

  // 6. Download EPUB via OPDS
  const dlRes = await fetch(`${baseUrl}/opds/download/${draft.id}`);
  assert.equal(dlRes.status, 200);
  const epubBytes = Buffer.from(await dlRes.arrayBuffer());
  assert.equal(epubBytes.subarray(0, 2).toString('ascii'), 'PK'); // valid ZIP/EPUB signature

  // 7. Verify auto-delete fires after configured 1s grace window
  await new Promise((r) => setTimeout(r, 1600));
  const afterDelete = await (await fetch(`${baseUrl}/api/books/${draft.id}`)).json();
  assert.equal(afterDelete.book.status, 'delivered');
  assert.equal(afterDelete.book.fileDeleted, true);

  const opdsAfter = await (await fetch(`${baseUrl}/opds/download/${draft.id}`)).status;
  assert.equal(opdsAfter, 404);
});

test('OPDS passcode protection works when configured', async () => {
  const setRes = await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ opdsPasscode: 'secret99' })
  });
  assert.equal(setRes.status, 200);

  const unauth = await fetch(`${baseUrl}/opds`);
  assert.equal(unauth.status, 401);

  const auth = await fetch(`${baseUrl}/opds`, {
    headers: {
      Authorization: `Basic ${Buffer.from('kindle:secret99').toString('base64')}`
    }
  });
  assert.equal(auth.status, 200);

  // Reset passcode
  await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ opdsPasscode: '' })
  });
});
