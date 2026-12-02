import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import {
  applyMetadataAndCover,
  checkCalibreAvailable,
  convertToEpub,
  extractMetadata
} from './calibre.js';
import { config, ensureDataDirs } from './config.js';
import { downloadCoverImage, searchBookMetadata } from './metadataSearch.js';
import { createOpdsRouter, getRequestBaseUrl } from './opds.js';
import { store } from './store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

ensureDataDirs();
store.startSweeper();

const upload = multer({
  dest: path.join(config.dataDir, 'tmp'),
  limits: {
    fileSize: config.maxUploadMb * 1024 * 1024
  }
});

function toPublicBook(book) {
  const hasCover = Boolean(book.coverPath) && !book.fileDeleted;
  return {
    id: book.id,
    status: book.status,
    originalFilename: book.originalFilename,
    originalExt: book.originalExt,
    converted: book.converted,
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
    epubSize: book.epubSize || 0,
    hasCover,
    coverUrl: hasCover ? `/api/books/${book.id}/cover?t=${encodeURIComponent(book.updatedAt)}` : '',
    downloadCount: book.downloadCount || 0,
    fileDeleted: Boolean(book.fileDeleted),
    createdAt: book.createdAt,
    updatedAt: book.updatedAt,
    queuedAt: book.queuedAt || null,
    deliveredAt: book.deliveredAt || null,
    deleteScheduledAt: book.deleteScheduledAt || null,
    deletedAt: book.deletedAt || null,
    suggestions: book.suggestions || []
  };
}

function decodeFilename(name) {
  if (!name) return 'book.epub';
  if (/[^\u0000-\u00ff]/.test(name)) return name;
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  return decoded.includes('\ufffd') ? name : decoded;
}

async function processUploadedFile(file) {
  const originalName = decodeFilename(file.originalname);
  const ext = path.extname(originalName).toLowerCase();

  if (!config.allowedExtensions.has(ext)) {
    await store.safeUnlink(file.path);
    const err = new Error(`Unsupported file type "${ext || 'unknown'}". Please upload EPUB, MOBI, AZW3, FB2, or TXT.`);
    err.status = 400;
    throw err;
  }

  const id = store.createId();
  const rawPath = path.join(config.dataDir, 'tmp', `${id}${ext}`);
  await fsp.rename(file.path, rawPath);

  const extractedCoverBase = path.join(config.dataDir, 'covers', `${id}.jpg`);
  const meta = await extractMetadata(rawPath, extractedCoverBase, originalName);
  const coverPath = meta.hasCover ? extractedCoverBase : '';
  const epubPath = path.join(config.dataDir, 'books', `${id}.epub`);
  const needsConvert = ext !== '.epub';

  try {
    if (needsConvert) {
      await convertToEpub(rawPath, epubPath);
      await store.safeUnlink(rawPath);
    } else {
      await fsp.rename(rawPath, epubPath);
    }
  } catch (convErr) {
    await store.safeUnlink(rawPath);
    await store.safeUnlink(epubPath);
    await store.safeUnlink(coverPath);
    const err = new Error(`Conversion failed: ${convErr.message}`);
    err.status = 500;
    throw err;
  }

  const stat = await fsp.stat(epubPath);
  const suggestions = await searchBookMetadata({
    title: meta.title,
    author: meta.authors,
    isbn: meta.isbn
  }).catch(() => []);

  const record = await store.addBook({
    id,
    status: 'draft',
    originalFilename: originalName,
    originalExt: ext.replace('.', '').toUpperCase(),
    converted: needsConvert,
    rawPath: '',
    epubPath,
    epubSize: stat.size,
    coverPath,
    coverMime: coverPath ? 'image/jpeg' : '',
    title: meta.title,
    authors: meta.authors,
    comments: meta.comments,
    publisher: meta.publisher,
    publishedDate: meta.publishedDate,
    language: meta.language,
    tags: meta.tags,
    isbn: meta.isbn,
    series: meta.series,
    seriesIndex: meta.seriesIndex,
    suggestions
  });

  return record;
}

export function createApp() {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '2mb' }));

  // OPDS catalog for KOReader
  app.use('/opds', createOpdsRouter());

  // Health & info
  app.get('/api/health', async (req, res) => {
    const calibre = await checkCalibreAvailable();
    const baseUrl = getRequestBaseUrl(req);
    const settings = store.getSettings();
    const queuedCount = store.listQueuedBooks().length;
    res.json({
      ok: true,
      calibre,
      queuedCount,
      opdsUrl: `${baseUrl}/opds`,
      settings
    });
  });

  // Settings
  app.get('/api/settings', (req, res) => {
    res.json({
      settings: store.getSettings(),
      opdsUrl: `${getRequestBaseUrl(req)}/opds`
    });
  });

  app.put('/api/settings', async (req, res) => {
    const settings = await store.updateSettings(req.body || {});
    res.json({ settings });
  });

  // List books (queue + recent deliveries)
  app.get('/api/books', (req, res) => {
    const includeDrafts = req.query.includeDrafts === '1';
    const books = store.listBooks({ includeDrafts }).map(toPublicBook);
    res.json({ books });
  });

  app.get('/api/books/:id', (req, res) => {
    const book = store.getBook(req.params.id);
    if (!book) return res.status(404).json({ error: 'Book not found' });
    res.json({ book: toPublicBook(book) });
  });

  // Serve book cover for PWA preview
  app.get('/api/books/:id/cover', async (req, res) => {
    const book = store.getBook(req.params.id);
    if (!book || !book.coverPath || book.fileDeleted) {
      return res.status(404).end();
    }
    try {
      await fsp.access(book.coverPath);
      res.setHeader('Content-Type', book.coverMime || 'image/jpeg');
      res.setHeader('Cache-Control', 'no-store');
      fs.createReadStream(book.coverPath).pipe(res);
    } catch {
      res.status(404).end();
    }
  });

  // Upload ebook (creates a draft ready for cover & metadata review)
  app.post('/api/upload', upload.single('file'), async (req, res, next) => {
    if (!req.file) {
      return res.status(400).json({ error: 'No ebook file provided' });
    }
    try {
      const book = await processUploadedFile(req.file);
      res.status(201).json({ book: toPublicBook(book) });
    } catch (err) {
      next(err);
    }
  });

  // Android Web Share Target (shares file straight into draft review)
  app.post('/share-target', upload.single('file'), async (req, res) => {
    if (!req.file) {
      return res.redirect(303, '/?error=no-file');
    }
    try {
      const book = await processUploadedFile(req.file);
      return res.redirect(303, `/?draft=${encodeURIComponent(book.id)}`);
    } catch (err) {
      return res.redirect(303, `/?error=${encodeURIComponent(err.message || 'upload-failed')}`);
    }
  });

  // Search Google Books & Open Library metadata
  app.get('/api/metadata/search', async (req, res) => {
    const results = await searchBookMetadata({
      title: String(req.query.title || ''),
      author: String(req.query.author || ''),
      isbn: String(req.query.isbn || ''),
      query: String(req.query.q || '')
    });
    res.json({ results });
  });

  // Upload custom cover image from phone gallery
  app.post('/api/books/:id/cover', upload.single('cover'), async (req, res) => {
    const book = store.getBook(req.params.id);
    if (!book || book.fileDeleted) {
      if (req.file) await store.safeUnlink(req.file.path);
      return res.status(404).json({ error: 'Book not found' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'No cover image provided' });
    }

    const mime = (req.file.mimetype || '').toLowerCase();
    if (!mime.startsWith('image/')) {
      await store.safeUnlink(req.file.path);
      return res.status(400).json({ error: 'File must be an image' });
    }

    const ext = mime.includes('png') ? '.png' : '.jpg';
    const destPath = path.join(config.dataDir, 'covers', `${book.id}-custom${ext}`);
    await store.safeUnlink(book.coverPath);
    await fsp.rename(req.file.path, destPath);

    const updated = await store.updateBook(book.id, {
      coverPath: destPath,
      coverMime: ext === '.png' ? 'image/png' : 'image/jpeg'
    });
    res.json({ book: toPublicBook(updated) });
  });

  // Finalize metadata + cover, embed into EPUB, and queue for KOReader
  app.post('/api/books/:id/finalize', async (req, res, next) => {
    const book = store.getBook(req.params.id);
    if (!book || book.fileDeleted || !book.epubPath) {
      return res.status(404).json({ error: 'Book not found or already deleted' });
    }

    const body = req.body || {};
    let coverPath = book.coverPath;
    let coverMime = book.coverMime;

    try {
      if (body.selectedCoverUrl && typeof body.selectedCoverUrl === 'string') {
        const downloaded = await downloadCoverImage(
          body.selectedCoverUrl,
          path.join(config.dataDir, 'covers', `${book.id}-fetched`)
        );
        if (book.coverPath && book.coverPath !== downloaded.path) {
          await store.safeUnlink(book.coverPath);
        }
        coverPath = downloaded.path;
        coverMime = downloaded.contentType;
      } else if (body.removeCover === true) {
        await store.safeUnlink(book.coverPath);
        coverPath = '';
        coverMime = '';
      }

      const nextMeta = {
        title: typeof body.title === 'string' ? body.title.trim() : book.title,
        authors: typeof body.authors === 'string' ? body.authors.trim() : book.authors,
        comments: typeof body.comments === 'string' ? body.comments.trim() : book.comments,
        publisher: typeof body.publisher === 'string' ? body.publisher.trim() : book.publisher,
        publishedDate: typeof body.publishedDate === 'string' ? body.publishedDate.trim() : book.publishedDate,
        language: typeof body.language === 'string' ? body.language.trim() : book.language,
        tags: typeof body.tags === 'string' ? body.tags.trim() : book.tags,
        isbn: typeof body.isbn === 'string' ? body.isbn.trim() : book.isbn,
        series: typeof body.series === 'string' ? body.series.trim() : book.series,
        seriesIndex: typeof body.seriesIndex === 'string' ? body.seriesIndex.trim() : book.seriesIndex
      };

      if (!nextMeta.title) {
        nextMeta.title = book.title || 'Untitled Book';
      }

      await applyMetadataAndCover(book.epubPath, nextMeta, coverPath);
      const stat = await fsp.stat(book.epubPath);

      const updated = await store.updateBook(book.id, {
        ...nextMeta,
        coverPath,
        coverMime,
        epubSize: stat.size,
        status: 'queued',
        queuedAt: book.queuedAt || new Date().toISOString(),
        suggestions: []
      });

      res.json({ book: toPublicBook(updated) });
    } catch (err) {
      next(err);
    }
  });

  // Delete a book & its files immediately
  app.delete('/api/books/:id', async (req, res) => {
    const ok = await store.purgeBookFiles(req.params.id, { removeRecord: true });
    if (!ok) return res.status(404).json({ error: 'Book not found' });
    res.json({ ok: true });
  });

  // Clear already-delivered history items
  app.post('/api/books/clear-history', async (req, res) => {
    const cleared = await store.clearHistory();
    res.json({ ok: true, cleared });
  });

  // Serve static PWA frontend
  app.use(express.static(PUBLIC_DIR, {
    setHeaders(res, filePath) {
      if (filePath.endsWith('sw.js')) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    }
  }));

  // Fallback to SPA index
  app.get('*', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  // Error handler
  app.use((err, req, res, _next) => {
    const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? `File exceeds ${config.maxUploadMb} MB limit`
        : err.message || 'Internal server error';
    res.status(status).json({ error: message });
  });

  return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = createApp();
  app.listen(config.port, '0.0.0.0', () => {
    console.log(`ShelfDrop listening on http://0.0.0.0:${config.port}`);
  });
}
