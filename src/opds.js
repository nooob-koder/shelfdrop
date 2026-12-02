import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import express from 'express';
import { config } from './config.js';
import { store } from './store.js';

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function sanitizeDownloadFilename(title) {
  const cleaned = String(title || 'book')
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return `${cleaned || 'book'}.epub`;
}

export function getRequestBaseUrl(req) {
  const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = (req.headers['x-forwarded-host'] || req.get('host') || 'localhost').split(',')[0].trim();
  return `${proto}://${host}`;
}

export function opdsAuthMiddleware(req, res, next) {
  const settings = store.getSettings();
  const envUser = config.opdsUser;
  const envPass = config.opdsPass;
  const uiPass = settings.opdsPasscode;

  if (!envUser && !envPass && !uiPass) {
    return next();
  }

  const header = req.headers.authorization || '';
  if (!header.startsWith('Basic ')) {
    res.setHeader('WWW-Authenticate', 'Basic realm="ShelfDrop OPDS"');
    return res.status(401).send('Authentication required for ShelfDrop OPDS');
  }

  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const sep = decoded.indexOf(':');
  const user = sep >= 0 ? decoded.slice(0, sep) : '';
  const pass = sep >= 0 ? decoded.slice(sep + 1) : '';

  if (envUser || envPass) {
    const userOk = envUser ? safeEqual(user, envUser) : true;
    const passOk = envPass ? safeEqual(pass, envPass) : true;
    if (userOk && passOk) return next();
  } else if (uiPass && safeEqual(pass, uiPass)) {
    return next();
  }

  res.setHeader('WWW-Authenticate', 'Basic realm="ShelfDrop OPDS"');
  return res.status(401).send('Invalid OPDS credentials');
}

export function buildOpdsFeedXml(books, baseUrl) {
  const updated = books[0]?.updatedAt || new Date().toISOString();

  const entries = books
    .map((book) => {
      const downloadUrl = `${baseUrl}/opds/download/${encodeURIComponent(book.id)}`;
      const coverUrl = book.coverPath ? `${baseUrl}/opds/cover/${encodeURIComponent(book.id)}` : '';
      const authorName = book.authors || 'Unknown Author';
      const summaryParts = [];
      if (book.publisher) summaryParts.push(book.publisher);
      if (book.publishedDate) summaryParts.push(book.publishedDate);
      if (book.comments) summaryParts.push(book.comments);
      const summary = summaryParts.join(' • ');

      return `  <entry>
    <id>urn:shelfdrop:book:${escapeXml(book.id)}</id>
    <title>${escapeXml(book.title)}</title>
    <updated>${escapeXml(book.updatedAt || updated)}</updated>
    <author>
      <name>${escapeXml(authorName)}</name>
    </author>
    <summary type="text">${escapeXml(summary || 'Ready for Kindle')}</summary>
    ${book.language ? `<dc:language>${escapeXml(book.language)}</dc:language>` : ''}
    ${book.publisher ? `<dc:publisher>${escapeXml(book.publisher)}</dc:publisher>` : ''}
    ${coverUrl ? `<link rel="http://opds-spec.org/image" href="${escapeXml(coverUrl)}" type="${escapeXml(book.coverMime || 'image/jpeg')}"/>` : ''}
    ${coverUrl ? `<link rel="http://opds-spec.org/image/thumbnail" href="${escapeXml(coverUrl)}" type="${escapeXml(book.coverMime || 'image/jpeg')}"/>` : ''}
    <link rel="http://opds-spec.org/acquisition" href="${escapeXml(downloadUrl)}" type="application/epub+zip"${book.epubSize ? ` length="${book.epubSize}"` : ''}/>
  </entry>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"
      xmlns:dc="http://purl.org/dc/terms/"
      xmlns:opds="http://opds-spec.org/2010/catalog">
  <id>urn:shelfdrop:catalog</id>
  <title>ShelfDrop — Ready for Kindle</title>
  <subtitle>${books.length} ${books.length === 1 ? 'book' : 'books'} waiting in queue</subtitle>
  <updated>${escapeXml(updated)}</updated>
  <author>
    <name>ShelfDrop</name>
  </author>
  <link rel="self" href="${escapeXml(baseUrl)}/opds" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
  <link rel="start" href="${escapeXml(baseUrl)}/opds" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
${entries}
</feed>`;
}

export function createOpdsRouter() {
  const router = express.Router();
  router.use(opdsAuthMiddleware);

  router.get(['/', '/feed.xml'], (req, res) => {
    const baseUrl = getRequestBaseUrl(req);
    // Include queued books and recently delivered books still in their grace window
    const available = store.listBooks().filter((b) => !b.fileDeleted && b.epubPath && (b.status === 'queued' || b.status === 'delivered'));
    const xml = buildOpdsFeedXml(available, baseUrl);
    res.setHeader('Content-Type', 'application/atom+xml;profile=opds-catalog;kind=acquisition;charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(xml);
  });

  router.get('/cover/:id', async (req, res) => {
    const book = store.getBook(req.params.id);
    if (!book || !book.coverPath || book.fileDeleted) {
      return res.status(404).end();
    }
    try {
      await fsp.access(book.coverPath);
      res.setHeader('Content-Type', book.coverMime || 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      fs.createReadStream(book.coverPath).pipe(res);
    } catch {
      res.status(404).end();
    }
  });

  const handleDownload = async (req, res) => {
    const book = store.getBook(req.params.id);
    if (!book || !book.epubPath || book.fileDeleted) {
      return res.status(404).send('Book no longer available');
    }

    let stat;
    try {
      stat = await fsp.stat(book.epubPath);
    } catch {
      return res.status(404).send('Book file missing');
    }

    const fileName = sanitizeDownloadFilename(book.title);
    res.setHeader('Content-Type', 'application/epub+zip');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');

    if (req.method === 'HEAD') {
      res.setHeader('Content-Length', String(stat.size));
      return res.status(200).end();
    }

    const range = req.headers.range;
    let start = 0;
    let end = stat.size - 1;
    let statusCode = 200;

    if (range) {
      const match = range.match(/^bytes=(\d*)-(\d*)$/);
      if (!match) {
        res.setHeader('Content-Range', `bytes */${stat.size}`);
        return res.status(416).end();
      }
      start = match[1] ? Number.parseInt(match[1], 10) : 0;
      end = match[2] ? Number.parseInt(match[2], 10) : stat.size - 1;
      if (start >= stat.size || end >= stat.size || start > end) {
        res.setHeader('Content-Range', `bytes */${stat.size}`);
        return res.status(416).end();
      }
      statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
    }

    const chunkSize = end - start + 1;
    res.setHeader('Content-Length', String(chunkSize));
    res.status(statusCode);

    let aborted = false;
    req.on('close', () => {
      if (!res.writableFinished) aborted = true;
    });

    const stream = fs.createReadStream(book.epubPath, { start, end });
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
    });

    res.on('finish', () => {
      // Only mark as delivered when the end of the file was reached without client abort
      if (!aborted && end >= stat.size - 1) {
        store.markDelivered(book.id).catch(() => {});
      }
    });

    stream.pipe(res);
  };

  router.head('/download/:id', handleDownload);
  router.get('/download/:id', handleDownload);

  return router;
}
