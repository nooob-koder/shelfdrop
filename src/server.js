import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config } from './config.js';
import { fetchCoverBuffer, searchBookMetadata } from './metadataSearch.js';
import { createOpdsRouter, getRequestBaseUrl } from './opds.js';
import { store } from './store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

function toPublicBook(book) {
  const hasCover = Boolean(book.coverPath) && !book.fileDeleted;
  return {
    id: book.id,
    status: book.status,
    originalFilename: book.originalFilename,
    originalExt: book.originalExt,
    converted: book.converted,
    fileExt: book.fileExt,
    mimeType: book.mimeType,
    title: book.title || '',
    authors: book.authors || '',
    comments: book.comments || '',
    publisher: book.publisher || '',
    publishedDate: book.publishedDate || '',
    language: book.language || '',
    tags: book.tags || '',
    isbn: book.isbn || '',
    series: book.series || '',
    seriesIndex: book.seriesIndex || '',
    fileSize: book.fileSize || 0,
    hasCover,
    coverUrl: hasCover ? `/api/books/${book.id}/cover?t=${encodeURIComponent(book.updatedAt)}` : '',
    downloadCount: book.downloadCount || 0,
    fileDeleted: Boolean(book.fileDeleted),
    createdAt: book.createdAt,
    updatedAt: book.updatedAt,
    deliveredAt: book.deliveredAt || null,
    deleteAfter: book.deleteAfter || null,
    deletedAt: book.deletedAt || null
  };
}

export function createApp() {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '2mb' }));

  // OPDS catalog for KOReader
  app.use('/opds', createOpdsRouter());

  app.get('/api/health', async (req, res, next) => {
    try {
      const settings = await store.getSettings();
      const available = await store.listAvailableBooks();
      const baseUrl = getRequestBaseUrl(req);
      res.json({
        ok: true,
        mode: store.isConfigured() ? 'vercel-supabase' : 'memory-test',
        supabaseConfigured: store.isConfigured(),
        queuedCount: available.filter((b) => b.status === 'queued').length,
        opdsUrl: `${baseUrl}/opds`,
        settings
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/settings', async (req, res, next) => {
    try {
      res.json({
        settings: await store.getSettings(),
        opdsUrl: `${getRequestBaseUrl(req)}/opds`
      });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/settings', async (req, res, next) => {
    try {
      const settings = await store.updateSettings(req.body || {});
      res.json({ settings });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/books', async (req, res, next) => {
    try {
      const books = await store.listBooks();
      res.json({ books: books.map(toPublicBook) });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/books/:id', async (req, res, next) => {
    try {
      const book = await store.getBook(req.params.id);
      if (!book) return res.status(404).json({ error: 'Book not found' });
      res.json({ book: toPublicBook(book) });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/books/:id/cover', async (req, res) => {
    try {
      const book = await store.getBook(req.params.id);
      if (!book || !book.coverPath || book.fileDeleted) {
        return res.status(404).end();
      }
      if (!store.isConfigured()) {
        const mem = store.getMemoryFile(book.coverPath);
        if (!mem) return res.status(404).end();
        res.setHeader('Content-Type', mem.contentType || book.coverMime || 'image/jpeg');
        res.setHeader('Cache-Control', 'no-store');
        return res.send(mem.buffer);
      }

      const signedUrl = await store.createSignedDownloadUrl(book.coverPath, 120);
      const upstream = await fetch(signedUrl);
      if (!upstream.ok) return res.status(404).end();
      res.setHeader('Content-Type', book.coverMime || upstream.headers.get('content-type') || 'image/jpeg');
      res.setHeader('Cache-Control', 'no-store');
      const buf = Buffer.from(await upstream.arrayBuffer());
      return res.send(buf);
    } catch {
      return res.status(404).end();
    }
  });

  // Step 1 of browser upload: mint signed Supabase Storage upload URLs
  app.post('/api/books/prepare', async (req, res, next) => {
    try {
      const body = req.body || {};
      const bookId = typeof body.bookId === 'string' && body.bookId ? body.bookId : store.createId();
      const fileExt = body.fileExt === 'mobi' ? 'mobi' : 'epub';
      const coverExt =
        body.coverExt === 'png'
          ? 'png'
          : body.coverExt === 'webp'
            ? 'webp'
            : body.coverExt === 'jpg'
              ? 'jpg'
              : '';

      if (!store.isConfigured()) {
        const baseUrl = getRequestBaseUrl(req);
        return res.json({
          bookId,
          fileUpload: {
            path: `books/${bookId}.${fileExt}`,
            signedUrl: `${baseUrl}/api/mock-upload/book/${bookId}.${fileExt}`,
            token: 'mock'
          },
          coverUpload: coverExt
            ? {
                path: `covers/${bookId}.${coverExt}`,
                signedUrl: `${baseUrl}/api/mock-upload/cover/${bookId}.${coverExt}`,
                token: 'mock'
              }
            : null
        });
      }

      const prepared = await store.createUploadUrls({ bookId, fileExt, coverExt });
      return res.json(prepared);
    } catch (err) {
      next(err);
    }
  });

  // In-memory mock upload endpoint used only when SUPABASE_SERVICE_ROLE_KEY is unset (offline tests)
  if (!store.isConfigured()) {
    app.put(
      '/api/mock-upload/:kind/:filename',
      express.raw({ type: '*/*', limit: '50mb' }),
      (req, res) => {
        const folder = req.params.kind === 'cover' ? 'covers' : 'books';
        const objectPath = `${folder}/${req.params.filename}`;
        store.putMemoryFile(
          objectPath,
          Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
          req.headers['content-type'] || 'application/octet-stream'
        );
        res.status(200).json({ ok: true });
      }
    );
  }

  // Step 2 of upload: record queued book metadata in Postgres
  app.post('/api/books/commit', async (req, res, next) => {
    try {
      const body = req.body || {};
      if (!body.storagePath) {
        return res.status(400).json({ error: 'Missing storagePath' });
      }
      const book = await store.createBook({
        id: body.id,
        originalFilename: body.originalFilename,
        originalExt: body.originalExt,
        converted: body.converted,
        fileExt: body.fileExt,
        mimeType: body.mimeType,
        storagePath: body.storagePath,
        coverPath: body.coverPath || '',
        coverMime: body.coverMime || '',
        fileSize: body.fileSize,
        title: body.title,
        authors: body.authors,
        comments: body.comments,
        publisher: body.publisher,
        publishedDate: body.publishedDate,
        language: body.language,
        tags: body.tags,
        isbn: body.isbn,
        series: body.series,
        seriesIndex: body.seriesIndex
      });
      res.status(201).json({ book: toPublicBook(book) });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/books/:id', async (req, res, next) => {
    try {
      const body = req.body || {};
      const updated = await store.updateBook(req.params.id, body);
      if (!updated) return res.status(404).json({ error: 'Book not found' });
      res.json({ book: toPublicBook(updated) });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/books/:id', async (req, res, next) => {
    try {
      const ok = await store.deleteBook(req.params.id);
      if (!ok) return res.status(404).json({ error: 'Book not found' });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/books/clear-history', async (req, res, next) => {
    try {
      const cleared = await store.clearHistory();
      res.json({ ok: true, cleared });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/metadata/search', async (req, res) => {
    const results = await searchBookMetadata({
      title: String(req.query.title || ''),
      author: String(req.query.author || ''),
      isbn: String(req.query.isbn || ''),
      query: String(req.query.q || '')
    });
    res.json({ results });
  });

  app.get('/api/fetch-cover', async (req, res, next) => {
    try {
      const url = String(req.query.url || '');
      if (!url) return res.status(400).json({ error: 'Missing url parameter' });
      const { buffer, contentType } = await fetchCoverBuffer(url);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.send(buffer);
    } catch (err) {
      next(err);
    }
  });

  // Fallback if Share Target hits server without SW intercept
  app.post('/share-target', (req, res) => {
    res.redirect(303, '/?error=Please+reopen+ShelfDrop+and+pick+the+file+directly');
  });

  // Static fallback when running locally (Vercel serves public/ via CDN)
  app.use(
    express.static(PUBLIC_DIR, {
      setHeaders(res, filePath) {
        if (filePath.endsWith('sw.js')) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      }
    })
  );

  app.get('*', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  app.use((err, req, res, _next) => {
    const status = err.status || 500;
    res.status(status).json({ error: err.message || 'Internal server error' });
  });

  return app;
}

const defaultApp = createApp();
export default defaultApp;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  defaultApp.listen(config.port, '0.0.0.0', () => {
    console.log(`ShelfDrop listening on http://0.0.0.0:${config.port}`);
  });
}
