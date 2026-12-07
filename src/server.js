import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { buildWebArticleEpub } from './articleBuilder.js';
import { config } from './config.js';
import { extractFirstHttpUrl } from './epubHelpers.js';
import { buildKoreaderAutosyncLua } from './koreaderPatch.js';
import { fetchCoverBuffer, searchBookMetadata } from './metadataSearch.js';
import { buildMorningPaperEpub, NEWS_TOPICS } from './newsDigest.js';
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
    isNews: Boolean(book.isNews),
    itemType: book.itemType || (book.isNews ? 'news' : 'book'),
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

  async function generateAndQueueNews(overrides = {}) {
    const settings = await store.getSettings();
    const topics = Array.isArray(overrides.topics) ? overrides.topics : settings.newsTopics;
    const customQueries = Array.isArray(overrides.customQueries)
      ? overrides.customQueries
      : settings.newsCustomQueries;
    const includeImages =
      typeof overrides.includeImages === 'boolean'
        ? overrides.includeImages
        : settings.newsIncludeImages;
    const maxPerTopic =
      typeof overrides.maxPerTopic === 'number'
        ? overrides.maxPerTopic
        : settings.newsMaxPerTopic;

    const edition = await buildMorningPaperEpub({
      topics,
      customQueries,
      includeImages,
      maxPerTopic
    });

    const bookId = store.createId();
    const storagePath = `books/${bookId}.epub`;
    const coverPath = `covers/${bookId}.png`;

    await store.replacePreviousNewsEditions();
    await store.uploadBuffer(storagePath, edition.epubBytes, 'application/epub+zip');
    await store.uploadBuffer(coverPath, edition.coverPng, 'image/png');

    const book = await store.createBook({
      id: bookId,
      originalFilename: `${edition.title}.epub`,
      originalExt: 'NEWS',
      converted: false,
      fileExt: 'epub',
      mimeType: 'application/epub+zip',
      storagePath,
      coverPath,
      coverMime: 'image/png',
      fileSize: edition.epubBytes.byteLength,
      title: edition.title,
      authors: edition.authors,
      comments: edition.comments,
      tags: edition.tags,
      language: 'en',
      isNews: true,
      itemType: 'news'
    });

    await store.updateSettings({
      newsLastGeneratedAt: new Date().toISOString()
    });

    return {
      book: toPublicBook(book),
      totalArticles: edition.totalArticles,
      sectionCount: edition.sectionCount
    };
  }

  app.get('/api/news/config', async (req, res, next) => {
    try {
      const settings = await store.getSettings();
      res.json({
        topics: NEWS_TOPICS.map(({ id, label, description }) => ({ id, label, description })),
        settings
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/news/generate', async (req, res, next) => {
    try {
      const result = await generateAndQueueNews(req.body || {});
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/news/cron', async (req, res, next) => {
    try {
      const cronSecret = process.env.CRON_SECRET;
      if (cronSecret) {
        const auth = req.headers.authorization || '';
        if (auth !== `Bearer ${cronSecret}`) {
          return res.status(401).json({ error: 'Unauthorized cron call' });
        }
      }

      const settings = await store.getSettings();
      if (!settings.newsEnabled) {
        return res.json({ ok: true, skipped: 'Morning Paper disabled in preferences' });
      }

      const result = await generateAndQueueNews();
      return res.json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/articles', async (req, res, next) => {
    try {
      const body = req.body || {};
      const extractedUrl = extractFirstHttpUrl(body.url || body.text || '');
      if (!extractedUrl) {
        return res.status(400).json({ error: 'Please paste a valid article URL (https://...).' });
      }

      const article = await buildWebArticleEpub({
        url: extractedUrl,
        titleHint: typeof body.titleHint === 'string' ? body.titleHint.trim() : '',
        includeImages: body.includeImages !== false
      });

      const bookId = store.createId();
      const storagePath = `books/${bookId}.epub`;
      const coverPath = `covers/${bookId}.${article.coverAsset.ext}`;

      await store.uploadBuffer(storagePath, article.epubBytes, 'application/epub+zip');
      await store.uploadBuffer(coverPath, article.coverAsset.bytes, article.coverAsset.mime);

      const book = await store.createBook({
        id: bookId,
        originalFilename: `${article.title}.epub`,
        originalExt: 'WEB',
        converted: false,
        fileExt: 'epub',
        mimeType: 'application/epub+zip',
        storagePath,
        coverPath,
        coverMime: article.coverAsset.mime,
        fileSize: article.epubBytes.byteLength,
        title: article.title,
        authors: article.authors,
        publisher: article.publisher,
        comments: article.comments,
        tags: article.tags,
        language: 'en',
        isNews: false,
        itemType: 'article'
      });

      res.status(201).json({
        book: toPublicBook(book),
        wordCount: article.wordCount,
        readMinutes: article.readMinutes
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/koreader-patch', async (req, res, next) => {
    try {
      const settings = await store.getSettings();
      const baseUrl = getRequestBaseUrl(req);
      const lua = buildKoreaderAutosyncLua({
        baseUrl,
        opdsPasscode: settings.opdsPasscode || ''
      });
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="2-kindrop-autosync.lua"');
      res.setHeader('Cache-Control', 'no-store');
      res.send(lua);
    } catch (err) {
      next(err);
    }
  });

  // Fallback if Share Target hits server without SW intercept
  app.post('/share-target', express.urlencoded({ extended: false }), (req, res) => {
    const sharedUrl = extractFirstHttpUrl(req.body?.url || req.body?.text || '');
    if (sharedUrl) {
      const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
      return res.redirect(
        303,
        `/?articleUrl=${encodeURIComponent(sharedUrl)}&articleTitle=${encodeURIComponent(title)}`
      );
    }
    return res.redirect(303, '/?error=Please+reopen+KinDrop+and+pick+the+file+directly');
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
    console.log(`KinDrop listening on http://0.0.0.0:${config.port}`);
  });
}
