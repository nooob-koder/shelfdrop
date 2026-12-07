import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import JSZip from 'jszip';

const execFileAsync = promisify(execFile);

// Ensure offline test mode uses InMemoryBookStore
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.SUPABASE_SECRET_KEY;
process.env.AUTO_DELETE_SECONDS = '1';

const { createApp } = await import('../src/server.js');
const { generateNewspaperCoverPng } = await import('../src/newsDigest.js');
const { buildOpdsFeedXml } = await import('../src/opds.js');
const {
  assertSafePublicUrl,
  extractFirstHttpUrl,
  sanitizeArticleXhtml
} = await import('../src/epubHelpers.js');
const {
  parseAndConvertMobi,
  parseEpub,
  parseFilenameFallback,
  updateEpub
} = await import('../public/ebook.js');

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
});

async function makeSampleEpub() {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`
  );
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:1234</dc:identifier>
    <dc:title>Original Title</dc:title>
    <dc:creator>Original Author</dc:creator>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="ch1"/></spine>
</package>`
  );
  zip.file('OEBPS/ch1.xhtml', '<html><body><p>Hello Kindle</p></body></html>');
  return await zip.generateAsync({ type: 'uint8array' });
}

test('parseFilenameFallback cleans single-dash and Anna’s Archive filenames', () => {
  const res = parseFilenameFallback('Frank Herbert - Dune [z-lib.org].epub');
  assert.equal(res.author, 'Frank Herbert');
  assert.equal(res.title, 'Dune');

  const anna = parseFilenameFallback(
    'The Da Vinci Code -- Dan Brown -- 2006 -- chenjin5_com 万千书友聚集地 -- b3756c46525fac3389c400adc89e8adc -- Anna’s Archive.epub'
  );
  assert.equal(anna.title, 'The Da Vinci Code');
  assert.equal(anna.author, 'Dan Brown');
  assert.equal(anna.publishedDate, '2006');
  assert.equal(anna.publisher, '');

  const pubAndIsbn = parseFilenameFallback(
    'Dune -- Frank Herbert -- Chilton Books, 1965 -- 9780441172719 -- a1b2c3d4e5f60718293a4b5c6d7e8f90 -- Anna\'s Archive.epub'
  );
  assert.equal(pubAndIsbn.title, 'Dune');
  assert.equal(pubAndIsbn.author, 'Frank Herbert');
  assert.equal(pubAndIsbn.publisher, 'Chilton Books');
  assert.equal(pubAndIsbn.publishedDate, '1965');
  assert.equal(pubAndIsbn.isbn, '9780441172719');
});

test('parseEpub sanitizes messy internal OPF metadata using filename', async () => {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`
  );
  zip.file(
    'content.opf',
    `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:uuid:1</dc:identifier><dc:title>The Da Vinci Code -- Dan Brown -- Anna's Archive</dc:title><dc:creator>Unknown</dc:creator><dc:publisher>chenjin5_com</dc:publisher></metadata><manifest/><spine/></package>`
  );
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  const parsed = await parseEpub(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    'The Da Vinci Code -- Dan Brown -- 2006 -- Anna’s Archive.epub',
    JSZip
  );
  assert.equal(parsed.metadata.title, 'The Da Vinci Code');
  assert.equal(parsed.metadata.authors, 'Dan Brown');
  assert.equal(parsed.metadata.publisher, '');
  assert.equal(parsed.metadata.publishedDate, '2006');
});

test('pure-JS parseEpub and updateEpub embed metadata and cover cleanly', async () => {
  const epubBytes = await makeSampleEpub();
  const png1x1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  );

  const updated = await updateEpub(
    epubBytes.buffer.slice(epubBytes.byteOffset, epubBytes.byteOffset + epubBytes.byteLength),
    {
      title: 'Dune',
      authors: 'Frank Herbert',
      comments: 'Desert planet epic.',
      publisher: 'Chilton Books',
      publishedDate: '1965',
      isbn: '9780441172719',
      tags: 'Sci-Fi, Classic'
    },
    { bytes: new Uint8Array(png1x1), mime: 'image/png' },
    JSZip
  );

  const parsed = await parseEpub(
    updated.buffer.slice(updated.byteOffset, updated.byteOffset + updated.byteLength),
    'dune.epub',
    JSZip
  );
  assert.equal(parsed.metadata.title, 'Dune');
  assert.equal(parsed.metadata.authors, 'Frank Herbert');
  assert.equal(parsed.metadata.comments, 'Desert planet epic.');
  assert.equal(parsed.metadata.isbn, '9780441172719');
  assert.equal(parsed.coverMime, 'image/png');
  assert.ok(parsed.coverBytes && parsed.coverBytes.length > 0);
});

test('pure-JS parseAndConvertMobi converts Calibre-generated MOBI to valid EPUB', async (t) => {
  const calibreBin = 'C:\\Program Files\\Calibre2\\ebook-convert.exe';
  try {
    await fs.access(calibreBin);
  } catch {
    t.skip('Local Calibre not installed for generating test MOBI fixture');
    return;
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'shelfdrop-mobi-'));
  try {
    const txtPath = path.join(tmpDir, 'story.txt');
    const mobiPath = path.join(tmpDir, 'Ursula Le Guin - Earthsea.mobi');
    await fs.writeFile(txtPath, 'Chapter 1\n\nIn the beginning there was magic.\n', 'utf8');
    await execFileAsync(
      calibreBin,
      [txtPath, mobiPath, '--title', 'Earthsea', '--authors', 'Ursula Le Guin'],
      { timeout: 60000 }
    );

    const mobiBuf = await fs.readFile(mobiPath);
    const ab = mobiBuf.buffer.slice(mobiBuf.byteOffset, mobiBuf.byteOffset + mobiBuf.byteLength);
    const res = await parseAndConvertMobi(ab, 'Ursula Le Guin - Earthsea.mobi', JSZip);

    assert.equal(res.passthroughMobi, false);
    assert.ok(res.epubBytes && res.epubBytes.length > 0);
    const parsed = await parseEpub(
      res.epubBytes.buffer.slice(res.epubBytes.byteOffset, res.epubBytes.byteOffset + res.epubBytes.byteLength),
      'earthsea.epub',
      JSZip
    );
    assert.match(parsed.metadata.title, /Earthsea/i);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('prepare -> upload -> commit -> OPDS download -> auto-delete lifecycle', async () => {
  const epubBytes = await makeSampleEpub();
  const png1x1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  );

  // 1. Prepare signed upload URLs
  const prepRes = await fetch(`${baseUrl}/api/books/prepare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileExt: 'epub', coverExt: 'png' })
  });
  assert.equal(prepRes.status, 200);
  const prep = await prepRes.json();

  // 2. Upload EPUB + cover to signed URLs
  const putBook = await fetch(prep.fileUpload.signedUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/epub+zip' },
    body: epubBytes
  });
  assert.equal(putBook.status, 200);

  const putCover = await fetch(prep.coverUpload.signedUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'image/png' },
    body: png1x1
  });
  assert.equal(putCover.status, 200);

  // 3. Commit metadata
  const commitRes = await fetch(`${baseUrl}/api/books/commit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: prep.bookId,
      originalFilename: 'piranesi.epub',
      originalExt: 'EPUB',
      converted: false,
      fileExt: 'epub',
      mimeType: 'application/epub+zip',
      storagePath: prep.fileUpload.path,
      coverPath: prep.coverUpload.path,
      coverMime: 'image/png',
      fileSize: epubBytes.byteLength,
      title: 'Piranesi — Special Edition',
      authors: 'Susanna Clarke'
    })
  });
  assert.equal(commitRes.status, 201);

  // 4. Verify OPDS XML feed
  const opdsRes = await fetch(`${baseUrl}/opds`);
  assert.equal(opdsRes.status, 200);
  const opdsXml = await opdsRes.text();
  assert.match(opdsXml, /KinDrop/);
  assert.match(opdsXml, /Piranesi/);
  assert.match(opdsXml, /<category term="book"/);
  assert.match(opdsXml, /Susanna Clarke/);

  // 5. HEAD does not delete
  const headRes = await fetch(`${baseUrl}/opds/download/${prep.bookId}`, { method: 'HEAD' });
  assert.equal(headRes.status, 200);

  // 6. GET downloads EPUB and schedules auto-delete (1s in test)
  const dlRes = await fetch(`${baseUrl}/opds/download/${prep.bookId}`);
  assert.equal(dlRes.status, 200);
  const dlBytes = Buffer.from(await dlRes.arrayBuffer());
  assert.equal(dlBytes.subarray(0, 2).toString('ascii'), 'PK');

  // 7. Wait >1s and trigger lazy sweep via GET /api/books
  await new Promise((r) => setTimeout(r, 1200));
  const listRes = await fetch(`${baseUrl}/api/books`);
  const { books } = await listRes.json();
  const target = books.find((b) => b.id === prep.bookId);
  assert.equal(target.status, 'delivered');
  assert.equal(target.fileDeleted, true);

  const afterDel = await fetch(`${baseUrl}/opds/download/${prep.bookId}`);
  assert.equal(afterDel.status, 404);
});

test('OPDS passcode protection enforces Basic Auth', async () => {
  await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ opdsPasscode: 'kindle42' })
  });

  const unauth = await fetch(`${baseUrl}/opds`);
  assert.equal(unauth.status, 401);

  const auth = await fetch(`${baseUrl}/opds`, {
    headers: {
      Authorization: `Basic ${Buffer.from('kindle:kindle42').toString('base64')}`
    }
  });
  assert.equal(auth.status, 200);

  await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ opdsPasscode: '' })
  });
});

test('cleanup grace window accepts 10m, 1h, 24h, and 7d (604800s)', async () => {
  for (const seconds of [600, 3600, 86400, 604800]) {
    const res = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoDeleteDelaySeconds: seconds })
    });
    assert.equal(res.status, 200);
    const { settings } = await res.json();
    assert.equal(settings.autoDeleteDelaySeconds, seconds);
  }
});

test('news config, cover generator, cron secret, and KOReader auto-sync Lua patch work', async () => {
  const cfgRes = await fetch(`${baseUrl}/api/news/config`);
  assert.equal(cfgRes.status, 200);
  const cfg = await cfgRes.json();
  assert.equal(cfg.topics.length, 7);
  assert.ok(cfg.topics.some((t) => t.id === 'delhi'));

  const coverPng = generateNewspaperCoverPng();
  assert.equal(coverPng.subarray(0, 4).toString('hex'), '89504e47');

  await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ opdsPasscode: '2586' })
  });

  const luaRes = await fetch(`${baseUrl}/api/koreader-patch`);
  assert.equal(luaRes.status, 200);
  const lua = await luaRes.text();
  assert.match(lua, /OPDS_URL = "http:\/\/127\.0\.0\.1:\d+\/opds"/);
  assert.match(lua, /BOOKS_DIR = "\/mnt\/us\/documents\/Books"/);
  assert.match(lua, /NEWS_DIR = "\/mnt\/us\/documents\/Books\/KinDrop"/);
  assert.match(lua, /ARTICLES_DIR = "\/mnt\/us\/documents\/Books\/Articles"/);
  assert.match(lua, /local gettext = require\("gettext"\)/);
  assert.doesNotMatch(lua, /local _,/);
  assert.match(lua, /Basic /);
  assert.match(lua, /onNetworkConnected/);

  await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ opdsPasscode: '' })
  });

  process.env.CRON_SECRET = 'test-secret-123';
  const unauthCron = await fetch(`${baseUrl}/api/news/cron`);
  assert.equal(unauthCron.status, 401);
  delete process.env.CRON_SECRET;
});

test('web article helpers, OPDS article category, SSRF protection, and share-target redirect', async () => {
  assert.equal(
    extractFirstHttpUrl('Great read: https://example.com/posts/hello-world?a=1#top'),
    'https://example.com/posts/hello-world?a=1#top'
  );
  assert.equal(extractFirstHttpUrl('no link here'), '');

  assert.throws(() => assertSafePublicUrl('http://127.0.0.1/secret'), /Private or local network URLs/);
  assert.throws(() => assertSafePublicUrl('http://localhost:3000/test'), /Private or local network URLs/);

  const sanitized = sanitizeArticleXhtml(
    '<div><p>Lead text</p><img src="/img/photo.jpg" alt="Chart &amp; Graph"><script>alert(1)</script></div>',
    'https://example.com/article',
    { preserveImages: true }
  );
  assert.match(sanitized.xhtml, /Lead text/);
  assert.doesNotMatch(sanitized.xhtml, /<script/);
  assert.match(sanitized.xhtml, /__KINDROP_IMG_0__/);
  assert.equal(sanitized.imageRefs.length, 1);
  assert.equal(sanitized.imageRefs[0].url, 'https://example.com/img/photo.jpg');
  assert.equal(sanitized.imageRefs[0].token, '__KINDROP_IMG_0__');

  const ssrfRes = await fetch(`${baseUrl}/api/articles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'http://127.0.0.1/test' })
  });
  assert.equal(ssrfRes.status, 400);

  const shareRes = await fetch(`${baseUrl}/share-target`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      title: 'Shared Read',
      text: 'Check this out https://example.com/story'
    }),
    redirect: 'manual'
  });
  assert.equal(shareRes.status, 303);
  const redirectLocation = shareRes.headers.get('location') || '';
  assert.match(redirectLocation, /articleUrl=https%3A%2F%2Fexample\.com%2Fstory/);
  assert.match(redirectLocation, /articleTitle=Shared\+Read|articleTitle=Shared%20Read/);

  const opdsXml = buildOpdsFeedXml(
    [
      {
        id: 'art-1',
        title: 'How E-Ink Works',
        authors: 'example.com',
        language: 'en',
        mimeType: 'application/epub+zip',
        fileExt: 'epub',
        fileSize: 1234,
        itemType: 'article',
        isNews: false,
        createdAt: '2026-12-07T00:00:00.000Z',
        updatedAt: '2026-12-07T00:00:00.000Z'
      }
    ],
    baseUrl
  );
  assert.match(opdsXml, /<category term="article" label="Article"\/>/);
});
