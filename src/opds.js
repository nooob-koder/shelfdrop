import crypto from 'node:crypto';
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

function sanitizeDownloadFilename(title, fileExt = 'epub') {
  const ext = fileExt === 'mobi' ? 'mobi' : 'epub';
  const cleanedUtf8 = String(title || 'book')
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  const asciiSafe = cleanedUtf8
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    utf8: `${cleanedUtf8 || 'book'}.${ext}`,
    ascii: `${asciiSafe || 'book'}.${ext}`
  };
}

export function getRequestBaseUrl(req) {
  const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = (req.headers['x-forwarded-host'] || req.get('host') || 'localhost').split(',')[0].trim();
  return `${proto}://${host}`;
}

export async function opdsAuthMiddleware(req, res, next) {
  try {
    const settings = await store.getSettings();
    const envUser = config.opdsUser;
    const envPass = config.opdsPass;
    const uiPass = settings.opdsPasscode;

    if (!envUser && !envPass && !uiPass) {
      return next();
    }

    const header = req.headers.authorization || '';
    if (!header.startsWith('Basic ')) {
      res.setHeader('WWW-Authenticate', 'Basic realm="KinDrop OPDS"');
      return res.status(401).send('Authentication required for KinDrop OPDS');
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

    res.setHeader('WWW-Authenticate', 'Basic realm="KinDrop OPDS"');
    return res.status(401).send('Invalid OPDS credentials');
  } catch (err) {
    next(err);
  }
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
      const mime = book.mimeType || 'application/epub+zip';

      const itemType = book.itemType || (book.isNews ? 'news' : 'book');
      const categoryLabel =
        itemType === 'news' ? 'Morning Paper' : itemType === 'article' ? 'Article' : 'Book';

      return `  <entry>
    <id>urn:kindrop:book:${escapeXml(book.id)}</id>
    <title>${escapeXml(book.title)}</title>
    <updated>${escapeXml(book.updatedAt || updated)}</updated>
    <category term="${escapeXml(itemType)}" label="${escapeXml(categoryLabel)}"/>
    <author>
      <name>${escapeXml(authorName)}</name>
    </author>
    <summary type="text">${escapeXml(summary || 'Ready for Kindle')}</summary>
    ${book.language ? `<dc:language>${escapeXml(book.language)}</dc:language>` : ''}
    ${book.publisher ? `<dc:publisher>${escapeXml(book.publisher)}</dc:publisher>` : ''}
    ${coverUrl ? `<link rel="http://opds-spec.org/image" href="${escapeXml(coverUrl)}" type="${escapeXml(book.coverMime || 'image/jpeg')}"/>` : ''}
    ${coverUrl ? `<link rel="http://opds-spec.org/image/thumbnail" href="${escapeXml(coverUrl)}" type="${escapeXml(book.coverMime || 'image/jpeg')}"/>` : ''}
    <link rel="http://opds-spec.org/acquisition" href="${escapeXml(downloadUrl)}" type="${escapeXml(mime)}"${book.fileSize ? ` length="${book.fileSize}"` : ''}/>
  </entry>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"
      xmlns:dc="http://purl.org/dc/terms/"
      xmlns:opds="http://opds-spec.org/2010/catalog">
  <id>urn:kindrop:catalog</id>
  <title>KinDrop — Ready for Kindle</title>
  <subtitle>${books.length} ${books.length === 1 ? 'book' : 'books'} waiting in queue</subtitle>
  <updated>${escapeXml(updated)}</updated>
  <author>
    <name>KinDrop</name>
  </author>
  <link rel="self" href="${escapeXml(baseUrl)}/opds" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
  <link rel="start" href="${escapeXml(baseUrl)}/opds" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
${entries}
</feed>`;
}

export function createOpdsRouter() {
  const router = express.Router();
  router.use(opdsAuthMiddleware);

  router.get(['/', '/feed.xml'], async (req, res, next) => {
    try {
      console.log('[OPDS feed]', req.headers['user-agent'] || '');
      const baseUrl = getRequestBaseUrl(req);
      const available = await store.listAvailableBooks();
      const xml = buildOpdsFeedXml(available, baseUrl);
      res.setHeader('Content-Type', 'application/atom+xml;profile=opds-catalog;kind=acquisition;charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(xml);
    } catch (err) {
      next(err);
    }
  });

  router.get('/cover/:id', async (req, res) => {
    try {
      const book = await store.getBook(req.params.id);
      if (!book || !book.coverPath || book.fileDeleted) {
        return res.status(404).end();
      }

      if (!store.isConfigured()) {
        const mem = store.getMemoryFile(book.coverPath);
        if (!mem) return res.status(404).end();
        res.setHeader('Content-Type', mem.contentType || book.coverMime || 'image/jpeg');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        return res.send(mem.buffer);
      }

      const signedUrl = await store.createSignedDownloadUrl(book.coverPath, 120);
      const upstream = await fetch(signedUrl);
      if (!upstream.ok || !upstream.body) return res.status(404).end();

      res.setHeader('Content-Type', book.coverMime || upstream.headers.get('content-type') || 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      const buf = Buffer.from(await upstream.arrayBuffer());
      return res.send(buf);
    } catch {
      return res.status(404).end();
    }
  });

  const handleDownload = async (req, res) => {
    try {
      const book = await store.getBook(req.params.id);
      if (!book || !book.storagePath || book.fileDeleted) {
        return res.status(404).send('Book no longer available');
      }

      const { ascii: asciiName, utf8: utf8Name } = sanitizeDownloadFilename(book.title, book.fileExt);
      const mimeType = book.mimeType || 'application/epub+zip';
      res.setHeader('Content-Type', mimeType);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(utf8Name)}`
      );
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'no-store');

      if (req.method === 'HEAD') {
        if (book.fileSize) res.setHeader('Content-Length', String(book.fileSize));
        return res.status(200).end();
      }

      if (!store.isConfigured()) {
        const mem = store.getMemoryFile(book.storagePath);
        if (!mem) return res.status(404).send('Book file missing');
        res.setHeader('Content-Length', String(mem.buffer.length));
        res.status(200).write(mem.buffer);
        await store.markDelivered(book.id);
        return res.end();
      }

      const signedUrl = await store.createSignedDownloadUrl(book.storagePath, 300);
      const upstreamHeaders = {};
      if (req.headers.range) upstreamHeaders.Range = req.headers.range;

      const upstream = await fetch(signedUrl, { headers: upstreamHeaders });
      if (!upstream.ok || !upstream.body) {
        return res.status(upstream.status === 416 ? 416 : 404).send('Book file unavailable');
      }

      const contentLength = upstream.headers.get('content-length');
      const contentRange = upstream.headers.get('content-range');
      if (contentLength) res.setHeader('Content-Length', contentLength);
      if (contentRange) res.setHeader('Content-Range', contentRange);
      res.status(upstream.status);

      let aborted = false;
      req.on('close', () => {
        if (!res.writableFinished) aborted = true;
      });

      const reader = upstream.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (aborted) {
          await reader.cancel().catch(() => {});
          return res.end();
        }
        const ok = res.write(Buffer.from(value));
        if (!ok) {
          await new Promise((resolve) => res.once('drain', resolve));
        }
      }

      // Check whether this request reached the end of the file
      let reachedEnd = upstream.status === 200;
      if (upstream.status === 206 && contentRange) {
        const m = contentRange.match(/bytes \d+-(\d+)\/(\d+)/);
        if (m && Number(m[1]) >= Number(m[2]) - 1) {
          reachedEnd = true;
        }
      }

      if (!aborted && reachedEnd) {
        await store.markDelivered(book.id).catch(() => {});
      }

      return res.end();
    } catch (err) {
      console.error('OPDS download error:', err);
      if (!res.headersSent) {
        return res.status(500).send('Failed to stream book');
      }
      return res.end();
    }
  };

  router.head('/download/:id', handleDownload);
  router.get('/download/:id', handleDownload);

  return router;
}
