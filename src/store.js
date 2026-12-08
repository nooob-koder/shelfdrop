import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { config } from './config.js';

function mapBookFromDb(row) {
  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    originalFilename: row.original_filename,
    originalExt: row.original_ext,
    converted: Boolean(row.converted),
    fileExt: row.file_ext,
    mimeType: row.mime_type,
    storagePath: row.storage_path || '',
    coverPath: row.cover_path || '',
    coverMime: row.cover_mime || '',
    fileSize: Number(row.file_size || 0),
    title: row.title || '',
    authors: row.authors || '',
    comments: row.comments || '',
    publisher: row.publisher || '',
    publishedDate: row.published_date || '',
    language: row.language || '',
    tags: row.tags || '',
    isbn: row.isbn || '',
    series: row.series || '',
    seriesIndex: row.series_index || '',
    downloadCount: Number(row.download_count || 0),
    fileDeleted: Boolean(row.file_deleted),
    isNews: Boolean(row.is_news),
    itemType: row.item_type || (row.is_news ? 'news' : 'book'),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deliveredAt: row.delivered_at || null,
    deleteAfter: row.delete_after || null,
    deletedAt: row.deleted_at || null
  };
}

const DEFAULT_NEWS_TOPICS = ['india', 'delhi', 'world', 'tech', 'science', 'health', 'entertainment'];

class SupabaseBookStore {
  constructor() {
    this.client = createClient(config.supabaseUrl, config.supabaseServiceKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false
      }
    });
    this.bucket = config.supabaseBucket;
  }

  isConfigured() {
    return true;
  }

  createId() {
    return crypto.randomUUID();
  }

  async getSettings() {
    const { data, error } = await this.client
      .from('shelfdrop_settings')
      .select('*')
      .eq('id', 1)
      .maybeSingle();

    if (error) throw new Error(error.message);

    const row = data || {
      opds_passcode: '',
      auto_delete_after_transfer: true,
      auto_delete_delay_seconds: config.autoDeleteSeconds,
      news_enabled: true,
      news_topics: DEFAULT_NEWS_TOPICS,
      news_custom_queries: [],
      news_include_images: true,
      news_max_per_topic: 4,
      news_last_generated_at: null,
      clean_book_formatting: true
    };

    const envAuthActive = Boolean(config.opdsPass || config.opdsUser);
    return {
      opdsPasscode: row.opds_passcode || '',
      autoDeleteAfterTransfer: row.auto_delete_after_transfer !== false,
      autoDeleteDelaySeconds: Number(row.auto_delete_delay_seconds ?? config.autoDeleteSeconds),
      newsEnabled: row.news_enabled !== false,
      newsTopics: Array.isArray(row.news_topics) ? row.news_topics : DEFAULT_NEWS_TOPICS,
      newsCustomQueries: Array.isArray(row.news_custom_queries) ? row.news_custom_queries : [],
      newsIncludeImages: row.news_include_images !== false,
      newsMaxPerTopic: Number(row.news_max_per_topic ?? 4),
      newsLastGeneratedAt: row.news_last_generated_at || null,
      cleanBookFormatting: row.clean_book_formatting !== false,
      envAuthActive,
      authEnabled: envAuthActive || Boolean(row.opds_passcode)
    };
  }

  async updateSettings(patch) {
    const current = await this.getSettings();
    const next = {
      id: 1,
      opds_passcode:
        typeof patch.opdsPasscode === 'string'
          ? patch.opdsPasscode.trim().slice(0, 64)
          : current.opdsPasscode,
      auto_delete_after_transfer:
        typeof patch.autoDeleteAfterTransfer === 'boolean'
          ? patch.autoDeleteAfterTransfer
          : current.autoDeleteAfterTransfer,
      auto_delete_delay_seconds:
        typeof patch.autoDeleteDelaySeconds === 'number' && Number.isFinite(patch.autoDeleteDelaySeconds)
          ? Math.max(0, Math.min(604800, Math.round(patch.autoDeleteDelaySeconds)))
          : current.autoDeleteDelaySeconds,
      news_enabled:
        typeof patch.newsEnabled === 'boolean' ? patch.newsEnabled : current.newsEnabled,
      news_topics: Array.isArray(patch.newsTopics)
        ? patch.newsTopics.map((t) => String(t).trim()).filter(Boolean).slice(0, 12)
        : current.newsTopics,
      news_custom_queries: Array.isArray(patch.newsCustomQueries)
        ? patch.newsCustomQueries.map((q) => String(q).trim()).filter(Boolean).slice(0, 8)
        : current.newsCustomQueries,
      news_include_images:
        typeof patch.newsIncludeImages === 'boolean'
          ? patch.newsIncludeImages
          : current.newsIncludeImages,
      news_max_per_topic:
        typeof patch.newsMaxPerTopic === 'number' && Number.isFinite(patch.newsMaxPerTopic)
          ? Math.max(1, Math.min(8, Math.round(patch.newsMaxPerTopic)))
          : current.newsMaxPerTopic,
      news_last_generated_at:
        typeof patch.newsLastGeneratedAt === 'string'
          ? patch.newsLastGeneratedAt
          : current.newsLastGeneratedAt,
      clean_book_formatting:
        typeof patch.cleanBookFormatting === 'boolean'
          ? patch.cleanBookFormatting
          : current.cleanBookFormatting,
      updated_at: new Date().toISOString()
    };

    const { error } = await this.client
      .from('shelfdrop_settings')
      .upsert(next, { onConflict: 'id' });

    if (error) throw new Error(error.message);
    return this.getSettings();
  }

  async removeStorageFiles(paths) {
    const valid = paths.filter(Boolean);
    if (valid.length === 0) return;
    await this.client.storage.from(this.bucket).remove(valid).catch(() => {});
  }

  async sweepExpired() {
    const nowIso = new Date().toISOString();
    const staleQueuedIso = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();

    const { data: expired } = await this.client
      .from('shelfdrop_books')
      .select('*')
      .eq('file_deleted', false)
      .or(`delete_after.lte.${nowIso},and(status.eq.queued,created_at.lt.${staleQueuedIso})`);

    if (expired && expired.length > 0) {
      const paths = [];
      for (const row of expired) {
        if (row.storage_path) paths.push(row.storage_path);
        if (row.cover_path) paths.push(row.cover_path);
      }
      await this.removeStorageFiles(paths);

      for (const row of expired) {
        await this.client
          .from('shelfdrop_books')
          .update({
            file_deleted: true,
            storage_path: '',
            cover_path: '',
            deleted_at: nowIso,
            status: row.status === 'delivered' ? 'delivered' : 'deleted',
            updated_at: nowIso
          })
          .eq('id', row.id);
      }
    }

    // Purge old zero-byte history records older than 24h
    const oldHistoryIso = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    await this.client
      .from('shelfdrop_books')
      .delete()
      .eq('file_deleted', true)
      .lt('deleted_at', oldHistoryIso);
  }

  async listBooks() {
    await this.sweepExpired().catch(() => {});
    const { data, error } = await this.client
      .from('shelfdrop_books')
      .select('*')
      .order('updated_at', { ascending: false })
      .limit(50);
    if (error) throw new Error(error.message);
    return (data || []).map(mapBookFromDb);
  }

  async listAvailableBooks() {
    await this.sweepExpired().catch(() => {});
    const { data, error } = await this.client
      .from('shelfdrop_books')
      .select('*')
      .eq('file_deleted', false)
      .in('status', ['queued', 'delivered'])
      .order('updated_at', { ascending: false })
      .limit(50);
    if (error) throw new Error(error.message);
    return (data || []).map(mapBookFromDb);
  }

  async getBook(id) {
    const { data, error } = await this.client
      .from('shelfdrop_books')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return mapBookFromDb(data);
  }

  async createUploadUrls({ bookId, fileExt, coverExt }) {
    const storagePath = `books/${bookId}.${fileExt}`;
    const { data: fileData, error: fileErr } = await this.client.storage
      .from(this.bucket)
      .createSignedUploadUrl(storagePath, { upsert: true });

    if (fileErr) throw new Error(fileErr.message);

    let coverUpload = null;
    if (coverExt) {
      const coverPath = `covers/${bookId}.${coverExt}`;
      const { data: covData, error: covErr } = await this.client.storage
        .from(this.bucket)
        .createSignedUploadUrl(coverPath, { upsert: true });
      if (covErr) throw new Error(covErr.message);
      coverUpload = {
        path: coverPath,
        signedUrl: covData.signedUrl,
        token: covData.token
      };
    }

    return {
      bookId,
      fileUpload: {
        path: storagePath,
        signedUrl: fileData.signedUrl,
        token: fileData.token
      },
      coverUpload
    };
  }

  async createBook(book) {
    const now = new Date().toISOString();
    const row = {
      id: book.id || this.createId(),
      status: 'queued',
      original_filename: book.originalFilename || 'book.epub',
      original_ext: book.originalExt || 'EPUB',
      converted: Boolean(book.converted),
      file_ext: book.fileExt || 'epub',
      mime_type: book.mimeType || 'application/epub+zip',
      storage_path: book.storagePath,
      cover_path: book.coverPath || '',
      cover_mime: book.coverMime || '',
      file_size: Number(book.fileSize || 0),
      title: book.title || 'Untitled Book',
      authors: book.authors || '',
      comments: book.comments || '',
      publisher: book.publisher || '',
      published_date: book.publishedDate || '',
      language: book.language || '',
      tags: book.tags || '',
      isbn: book.isbn || '',
      series: book.series || '',
      series_index: book.seriesIndex || '',
      download_count: 0,
      file_deleted: false,
      is_news: Boolean(book.isNews || book.itemType === 'news'),
      item_type: book.itemType || (book.isNews ? 'news' : 'book'),
      created_at: now,
      updated_at: now
    };

    const { data, error } = await this.client
      .from('shelfdrop_books')
      .upsert(row, { onConflict: 'id' })
      .select('*')
      .single();

    if (error) throw new Error(error.message);
    return mapBookFromDb(data);
  }

  async updateBook(id, patch) {
    const existing = await this.getBook(id);
    if (!existing) return null;

    if (patch.replaceCoverPath && existing.coverPath && existing.coverPath !== patch.replaceCoverPath) {
      await this.removeStorageFiles([existing.coverPath]);
    }
    if (patch.replaceStoragePath && existing.storagePath && existing.storagePath !== patch.replaceStoragePath) {
      await this.removeStorageFiles([existing.storagePath]);
    }

    const updateRow = {
      updated_at: new Date().toISOString()
    };
    const fieldMap = {
      title: 'title',
      authors: 'authors',
      comments: 'comments',
      publisher: 'publisher',
      publishedDate: 'published_date',
      language: 'language',
      tags: 'tags',
      isbn: 'isbn',
      series: 'series',
      seriesIndex: 'series_index',
      coverPath: 'cover_path',
      coverMime: 'cover_mime',
      storagePath: 'storage_path',
      fileSize: 'file_size'
    };

    for (const [k, col] of Object.entries(fieldMap)) {
      if (patch[k] !== undefined) updateRow[col] = patch[k];
    }

    const { data, error } = await this.client
      .from('shelfdrop_books')
      .update(updateRow)
      .eq('id', id)
      .select('*')
      .single();

    if (error) throw new Error(error.message);
    return mapBookFromDb(data);
  }

  async uploadBuffer(objectPath, buffer, contentType) {
    const { error } = await this.client.storage
      .from(this.bucket)
      .upload(objectPath, buffer, {
        contentType,
        upsert: true
      });
    if (error) throw new Error(error.message);
  }

  async replacePreviousNewsEditions() {
    const { data: oldEditions } = await this.client
      .from('shelfdrop_books')
      .select('id, storage_path, cover_path')
      .eq('is_news', true)
      .eq('status', 'queued')
      .eq('file_deleted', false);

    if (oldEditions && oldEditions.length > 0) {
      const paths = [];
      for (const row of oldEditions) {
        if (row.storage_path) paths.push(row.storage_path);
        if (row.cover_path) paths.push(row.cover_path);
      }
      await this.removeStorageFiles(paths);
      await this.client
        .from('shelfdrop_books')
        .delete()
        .in('id', oldEditions.map((r) => r.id));
    }
  }

  async createSignedDownloadUrl(objectPath, expiresInSeconds = 120) {
    const { data, error } = await this.client.storage
      .from(this.bucket)
      .createSignedUrl(objectPath, expiresInSeconds);
    if (error) throw new Error(error.message);
    return data.signedUrl;
  }

  async markDelivered(id) {
    const book = await this.getBook(id);
    if (!book || book.fileDeleted) return book;

    const settings = await this.getSettings();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (!settings.autoDeleteAfterTransfer) {
      const { data, error } = await this.client
        .from('shelfdrop_books')
        .update({
          status: 'delivered',
          delivered_at: nowIso,
          download_count: (book.downloadCount || 0) + 1,
          delete_after: null,
          updated_at: nowIso
        })
        .eq('id', id)
        .select('*')
        .single();
      if (error) throw new Error(error.message);
      return mapBookFromDb(data);
    }

    if (settings.autoDeleteDelaySeconds === 0) {
      await this.removeStorageFiles([book.storagePath, book.coverPath]);
      const { data, error } = await this.client
        .from('shelfdrop_books')
        .update({
          status: 'delivered',
          delivered_at: nowIso,
          download_count: (book.downloadCount || 0) + 1,
          file_deleted: true,
          storage_path: '',
          cover_path: '',
          delete_after: nowIso,
          deleted_at: nowIso,
          updated_at: nowIso
        })
        .eq('id', id)
        .select('*')
        .single();
      if (error) throw new Error(error.message);
      return mapBookFromDb(data);
    }

    const deleteAfter = new Date(nowMs + settings.autoDeleteDelaySeconds * 1000).toISOString();
    const { data, error } = await this.client
      .from('shelfdrop_books')
      .update({
        status: 'delivered',
        delivered_at: nowIso,
        download_count: (book.downloadCount || 0) + 1,
        delete_after: deleteAfter,
        updated_at: nowIso
      })
      .eq('id', id)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return mapBookFromDb(data);
  }

  async deleteBook(id) {
    const book = await this.getBook(id);
    if (!book) return false;
    await this.removeStorageFiles([book.storagePath, book.coverPath]);
    const { error } = await this.client.from('shelfdrop_books').delete().eq('id', id);
    if (error) throw new Error(error.message);
    return true;
  }

  async clearHistory() {
    const { data } = await this.client
      .from('shelfdrop_books')
      .delete()
      .eq('file_deleted', true)
      .select('id');
    return data?.length || 0;
  }
}

class InMemoryBookStore {
  constructor() {
    this.settings = {
      opdsPasscode: '',
      autoDeleteAfterTransfer: true,
      autoDeleteDelaySeconds: config.autoDeleteSeconds,
      newsEnabled: true,
      newsTopics: [...DEFAULT_NEWS_TOPICS],
      newsCustomQueries: [],
      newsIncludeImages: true,
      newsMaxPerTopic: 4,
      newsLastGeneratedAt: null,
      cleanBookFormatting: true
    };
    this.books = new Map();
    this.files = new Map();
  }

  isConfigured() {
    return false;
  }

  createId() {
    return crypto.randomUUID();
  }

  async getSettings() {
    const envAuthActive = Boolean(config.opdsPass || config.opdsUser);
    return {
      ...this.settings,
      envAuthActive,
      authEnabled: envAuthActive || Boolean(this.settings.opdsPasscode)
    };
  }

  async updateSettings(patch) {
    if (typeof patch.opdsPasscode === 'string') {
      this.settings.opdsPasscode = patch.opdsPasscode.trim().slice(0, 64);
    }
    if (typeof patch.autoDeleteAfterTransfer === 'boolean') {
      this.settings.autoDeleteAfterTransfer = patch.autoDeleteAfterTransfer;
    }
    if (typeof patch.autoDeleteDelaySeconds === 'number' && Number.isFinite(patch.autoDeleteDelaySeconds)) {
      this.settings.autoDeleteDelaySeconds = Math.max(0, Math.min(604800, Math.round(patch.autoDeleteDelaySeconds)));
    }
    if (typeof patch.newsEnabled === 'boolean') this.settings.newsEnabled = patch.newsEnabled;
    if (Array.isArray(patch.newsTopics)) this.settings.newsTopics = patch.newsTopics;
    if (Array.isArray(patch.newsCustomQueries)) this.settings.newsCustomQueries = patch.newsCustomQueries;
    if (typeof patch.newsIncludeImages === 'boolean') this.settings.newsIncludeImages = patch.newsIncludeImages;
    if (typeof patch.newsMaxPerTopic === 'number' && Number.isFinite(patch.newsMaxPerTopic)) {
      this.settings.newsMaxPerTopic = Math.max(1, Math.min(8, Math.round(patch.newsMaxPerTopic)));
    }
    if (typeof patch.newsLastGeneratedAt === 'string') {
      this.settings.newsLastGeneratedAt = patch.newsLastGeneratedAt;
    }
    if (typeof patch.cleanBookFormatting === 'boolean') {
      this.settings.cleanBookFormatting = patch.cleanBookFormatting;
    }
    return this.getSettings();
  }

  async sweepExpired() {
    const now = Date.now();
    for (const [id, b] of this.books.entries()) {
      if (!b.fileDeleted && b.deleteAfter && new Date(b.deleteAfter).getTime() <= now) {
        this.files.delete(b.storagePath);
        this.files.delete(b.coverPath);
        b.fileDeleted = true;
        b.storagePath = '';
        b.coverPath = '';
        b.deletedAt = new Date().toISOString();
        b.updatedAt = b.deletedAt;
      }
    }
  }

  async listBooks() {
    await this.sweepExpired();
    return [...this.books.values()].sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );
  }

  async listAvailableBooks() {
    await this.sweepExpired();
    return [...this.books.values()]
      .filter((b) => !b.fileDeleted && (b.status === 'queued' || b.status === 'delivered'))
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  }

  async getBook(id) {
    return this.books.get(id) || null;
  }

  async createBook(book) {
    const now = new Date().toISOString();
    const record = {
      id: book.id || this.createId(),
      status: 'queued',
      originalFilename: book.originalFilename || 'book.epub',
      originalExt: book.originalExt || 'EPUB',
      converted: Boolean(book.converted),
      fileExt: book.fileExt || 'epub',
      mimeType: book.mimeType || 'application/epub+zip',
      storagePath: book.storagePath || '',
      coverPath: book.coverPath || '',
      coverMime: book.coverMime || '',
      fileSize: Number(book.fileSize || 0),
      title: book.title || 'Untitled Book',
      authors: book.authors || '',
      comments: book.comments || '',
      publisher: book.publisher || '',
      publishedDate: book.publishedDate || '',
      language: book.language || '',
      tags: book.tags || '',
      isbn: book.isbn || '',
      series: book.series || '',
      seriesIndex: book.seriesIndex || '',
      downloadCount: 0,
      fileDeleted: false,
      isNews: Boolean(book.isNews || book.itemType === 'news'),
      itemType: book.itemType || (book.isNews ? 'news' : 'book'),
      createdAt: now,
      updatedAt: now,
      deliveredAt: null,
      deleteAfter: null,
      deletedAt: null
    };
    this.books.set(record.id, record);
    return record;
  }

  async updateBook(id, patch) {
    const existing = this.books.get(id);
    if (!existing) return null;
    Object.assign(existing, patch, { updatedAt: new Date().toISOString() });
    return existing;
  }

  putMemoryFile(pathKey, buffer, contentType) {
    this.files.set(pathKey, { buffer, contentType });
  }

  async uploadBuffer(objectPath, buffer, contentType) {
    this.putMemoryFile(objectPath, Buffer.from(buffer), contentType);
  }

  async replacePreviousNewsEditions() {
    for (const [id, b] of this.books.entries()) {
      if (b.isNews && b.status === 'queued' && !b.fileDeleted) {
        this.files.delete(b.storagePath);
        this.files.delete(b.coverPath);
        this.books.delete(id);
      }
    }
  }

  getMemoryFile(pathKey) {
    return this.files.get(pathKey) || null;
  }

  async markDelivered(id) {
    const b = this.books.get(id);
    if (!b || b.fileDeleted) return b;
    const now = Date.now();
    b.status = 'delivered';
    b.deliveredAt = new Date(now).toISOString();
    b.downloadCount = (b.downloadCount || 0) + 1;
    b.updatedAt = b.deliveredAt;

    if (this.settings.autoDeleteAfterTransfer) {
      if (this.settings.autoDeleteDelaySeconds === 0) {
        this.files.delete(b.storagePath);
        this.files.delete(b.coverPath);
        b.fileDeleted = true;
        b.storagePath = '';
        b.coverPath = '';
        b.deletedAt = b.deliveredAt;
        b.deleteAfter = b.deliveredAt;
      } else {
        b.deleteAfter = new Date(now + this.settings.autoDeleteDelaySeconds * 1000).toISOString();
      }
    }
    return b;
  }

  async deleteBook(id) {
    const b = this.books.get(id);
    if (!b) return false;
    this.files.delete(b.storagePath);
    this.files.delete(b.coverPath);
    this.books.delete(id);
    return true;
  }

  async clearHistory() {
    let count = 0;
    for (const [id, b] of this.books.entries()) {
      if (b.fileDeleted) {
        this.books.delete(id);
        count++;
      }
    }
    return count;
  }
}

export const store = config.supabaseServiceKey
  ? new SupabaseBookStore()
  : new InMemoryBookStore();
