import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config, ensureDataDirs } from './config.js';

const STATE_FILE = path.join(config.dataDir, 'state.json');

const DEFAULT_STATE = {
  settings: {
    opdsPasscode: '',
    autoDeleteAfterTransfer: true,
    autoDeleteDelaySeconds: config.autoDeleteSeconds
  },
  books: []
};

class BookStore {
  constructor() {
    ensureDataDirs();
    this.state = this.loadStateSync();
    this.cleanupTimers = new Map();
    this.sweepInterval = null;
    this.writeQueue = Promise.resolve();
  }

  loadStateSync() {
    try {
      const raw = fs.readFileSync(STATE_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      return {
        settings: {
          ...DEFAULT_STATE.settings,
          ...(parsed.settings || {})
        },
        books: Array.isArray(parsed.books) ? parsed.books : []
      };
    } catch {
      return structuredClone(DEFAULT_STATE);
    }
  }

  async persist() {
    this.writeQueue = this.writeQueue.then(async () => {
      ensureDataDirs();
      const tmpPath = `${STATE_FILE}.tmp`;
      await fsp.writeFile(tmpPath, JSON.stringify(this.state, null, 2), 'utf8');
      await fsp.rename(tmpPath, STATE_FILE);
    });
    return this.writeQueue;
  }

  getSettings() {
    const envProtected = Boolean(config.opdsPass || config.opdsUser);
    return {
      ...this.state.settings,
      envAuthActive: envProtected,
      authEnabled: envProtected || Boolean(this.state.settings.opdsPasscode)
    };
  }

  async updateSettings(patch) {
    const next = { ...this.state.settings };
    if (typeof patch.opdsPasscode === 'string') {
      next.opdsPasscode = patch.opdsPasscode.trim().slice(0, 64);
    }
    if (typeof patch.autoDeleteAfterTransfer === 'boolean') {
      next.autoDeleteAfterTransfer = patch.autoDeleteAfterTransfer;
    }
    if (typeof patch.autoDeleteDelaySeconds === 'number' && Number.isFinite(patch.autoDeleteDelaySeconds)) {
      next.autoDeleteDelaySeconds = Math.max(5, Math.min(3600, Math.round(patch.autoDeleteDelaySeconds)));
    }
    this.state.settings = next;
    await this.persist();
    return this.getSettings();
  }

  listBooks({ includeDrafts = false } = {}) {
    return this.state.books
      .filter((b) => includeDrafts || b.status !== 'draft')
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  }

  listQueuedBooks() {
    return this.state.books
      .filter((b) => b.status === 'queued' && b.epubPath)
      .sort((a, b) => new Date(b.queuedAt || b.createdAt).getTime() - new Date(a.queuedAt || a.createdAt).getTime());
  }

  getBook(id) {
    return this.state.books.find((b) => b.id === id) || null;
  }

  createId() {
    return crypto.randomUUID();
  }

  async addBook(book) {
    const now = new Date().toISOString();
    const record = {
      createdAt: now,
      updatedAt: now,
      downloadCount: 0,
      fileDeleted: false,
      ...book
    };
    this.state.books.unshift(record);
    await this.persist();
    return record;
  }

  async updateBook(id, patch) {
    const idx = this.state.books.findIndex((b) => b.id === id);
    if (idx === -1) return null;
    this.state.books[idx] = {
      ...this.state.books[idx],
      ...patch,
      updatedAt: new Date().toISOString()
    };
    await this.persist();
    return this.state.books[idx];
  }

  async safeUnlink(filePath) {
    if (!filePath) return;
    try {
      await fsp.unlink(filePath);
    } catch {
      // ignore missing file
    }
  }

  async purgeBookFiles(id, { removeRecord = false } = {}) {
    const book = this.getBook(id);
    if (!book) return false;

    const existingTimer = this.cleanupTimers.get(id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.cleanupTimers.delete(id);
    }

    await this.safeUnlink(book.rawPath);
    await this.safeUnlink(book.epubPath);
    await this.safeUnlink(book.coverPath);

    if (removeRecord) {
      this.state.books = this.state.books.filter((b) => b.id !== id);
      await this.persist();
    } else {
      await this.updateBook(id, {
        rawPath: '',
        epubPath: '',
        coverPath: '',
        fileDeleted: true,
        status: book.status === 'delivered' ? 'delivered' : 'deleted',
        deletedAt: new Date().toISOString()
      });
    }
    return true;
  }

  async markDelivered(id) {
    const book = this.getBook(id);
    if (!book) return null;

    const now = new Date().toISOString();
    const settings = this.state.settings;
    const delaySec = settings.autoDeleteAfterTransfer ? settings.autoDeleteDelaySeconds : 0;
    const deleteScheduledAt = settings.autoDeleteAfterTransfer
      ? new Date(Date.now() + delaySec * 1000).toISOString()
      : null;

    const updated = await this.updateBook(id, {
      status: 'delivered',
      deliveredAt: now,
      downloadCount: (book.downloadCount || 0) + 1,
      deleteScheduledAt
    });

    if (settings.autoDeleteAfterTransfer) {
      this.scheduleAutoDelete(id, delaySec * 1000);
    }

    return updated;
  }

  scheduleAutoDelete(id, delayMs) {
    const existing = this.cleanupTimers.get(id);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.cleanupTimers.delete(id);
      this.purgeBookFiles(id, { removeRecord: false }).catch(() => {});
    }, delayMs);

    if (typeof timer.unref === 'function') timer.unref();
    this.cleanupTimers.set(id, timer);
  }

  async clearHistory() {
    const toRemove = this.state.books.filter((b) => b.fileDeleted || b.status === 'deleted');
    for (const b of toRemove) {
      await this.purgeBookFiles(b.id, { removeRecord: true });
    }
    return toRemove.length;
  }

  async runSweep() {
    const now = Date.now();
    const draftCutoff = now - config.draftTtlMinutes * 60 * 1000;
    const queuedCutoff = now - config.queuedTtlHours * 3600 * 1000;
    const historyCutoff = now - 24 * 3600 * 1000;

    for (const book of [...this.state.books]) {
      const updatedMs = new Date(book.updatedAt).getTime();

      if (book.status === 'draft' && updatedMs < draftCutoff) {
        await this.purgeBookFiles(book.id, { removeRecord: true });
        continue;
      }

      if (book.status === 'delivered' && !book.fileDeleted && book.deleteScheduledAt) {
        if (new Date(book.deleteScheduledAt).getTime() <= now) {
          await this.purgeBookFiles(book.id, { removeRecord: false });
          continue;
        }
      }

      if (book.status === 'queued' && updatedMs < queuedCutoff) {
        await this.purgeBookFiles(book.id, { removeRecord: false });
        continue;
      }

      if (book.fileDeleted && book.deletedAt && new Date(book.deletedAt).getTime() < historyCutoff) {
        await this.purgeBookFiles(book.id, { removeRecord: true });
      }
    }
  }

  startSweeper() {
    if (this.sweepInterval) return;
    // Re-arm any pending auto-deletes after restart
    for (const book of this.state.books) {
      if (book.status === 'delivered' && !book.fileDeleted && book.deleteScheduledAt) {
        const remaining = Math.max(1000, new Date(book.deleteScheduledAt).getTime() - Date.now());
        this.scheduleAutoDelete(book.id, remaining);
      }
    }
    this.sweepInterval = setInterval(() => {
      this.runSweep().catch(() => {});
    }, 60 * 1000);
    if (typeof this.sweepInterval.unref === 'function') this.sweepInterval.unref();
  }
}

export const store = new BookStore();
