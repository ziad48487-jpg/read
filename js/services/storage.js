// Hybrid Shared-Server + IndexedDB Persistence Service
// Automatically syncs books, PDFs, progress, highlights, notes, settings & stats
// across all phones/tablets/PCs connected to serve.py, with seamless offline IndexedDB fallback.

const DB_NAME = 'folio_reader_db';
const DB_VERSION = 2;
const SETTINGS_LS_KEY = 'folio_reader_settings_v1';
const STATS_LS_KEY = 'folio_reader_stats_v1';

export const DEFAULT_SETTINGS = {
  theme: 'warm-dark', // pure-dark | warm-dark | sepia | soft-light
  readingMode: 'scroll', // scroll | paginated | pdf
  fontFamily: 'serif', // serif | sans | mono
  fontSize: 19,
  lineHeight: 1.8,
  maxWidth: 740,
  paddingX: 32,
  textAlign: 'start', // start | justify
  textDir: 'auto', // auto | ltr | rtl
  translation: {
    provider: 'mymemory', // mymemory | custom | external
    targetLang: 'ar',
    customEndpoint: '',
    customApiKey: '',
  },
};

class StorageService {
  constructor() {
    this.dbPromise = null;
    this.remoteEnabled = false;
    this.remoteChecked = false;
  }

  async checkRemote() {
    if (this.remoteChecked) return this.remoteEnabled;
    this.remoteChecked = true;
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 1800);
      const res = await fetch('/api/health', { signal: controller.signal, cache: 'no-store' });
      clearTimeout(t);
      if (res.ok) {
        const data = await res.json();
        this.remoteEnabled = Boolean(data && data.ok);
      }
    } catch {
      this.remoteEnabled = false;
    }
    return this.remoteEnabled;
  }

  async _apiJson(url, options = {}) {
    const res = await fetch(url, {
      cache: 'no-store',
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Sync API error (${res.status})`);
    return res.json();
  }

  async open() {
    await this.checkRemote();
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains('books')) {
          db.createObjectStore('books', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('progress')) {
          db.createObjectStore('progress', { keyPath: 'bookId' });
        }
        if (!db.objectStoreNames.contains('notes')) {
          const noteStore = db.createObjectStore('notes', { keyPath: 'id' });
          noteStore.createIndex('bookId', 'bookId', { unique: false });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('files')) {
          db.createObjectStore('files', { keyPath: 'bookId' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return this.dbPromise;
  }

  async _tx(storeName, mode, fn) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const req = fn(store);
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error || (req && req.error));
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  }

  /**
   * One-time automatic migration: if this browser already has local books in IndexedDB
   * while the new shared server DB is empty, push local books + files + progress + notes up!
   */
  async migrateLocalToServerIfNeeded() {
    if (!this.remoteEnabled) return;
    try {
      const serverBooks = await this._apiJson('/api/books');
      if (Array.isArray(serverBooks) && serverBooks.length > 0) return;

      const localBooks = (await this._tx('books', 'readonly', (s) => s.getAll())) || [];
      if (localBooks.length === 0) return;

      const localProgress = (await this._tx('progress', 'readonly', (s) => s.getAll())) || [];
      const localNotes = (await this._tx('notes', 'readonly', (s) => s.getAll())) || [];

      for (const b of localBooks) {
        await this._apiJson(`/api/books/${encodeURIComponent(b.id)}`, {
          method: 'PUT',
          body: JSON.stringify(b),
        });
        if (b.isPdf) {
          const row = await this._tx('files', 'readonly', (s) => s.get(b.id));
          if (row?.blob) {
            await fetch(`/api/files/${encodeURIComponent(b.id)}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/pdf' },
              body: row.blob,
            });
          }
        }
      }
      for (const p of localProgress) {
        await this._apiJson(`/api/progress/${encodeURIComponent(p.bookId)}`, {
          method: 'PUT',
          body: JSON.stringify(p),
        });
      }
      for (const n of localNotes) {
        await this._apiJson(`/api/notes/${encodeURIComponent(n.id)}`, {
          method: 'PUT',
          body: JSON.stringify(n),
        });
      }
    } catch {
      // Non-fatal
    }
  }

  // ---- Books ----
  async getAllBooks() {
    if (this.remoteEnabled) {
      try {
        const list = await this._apiJson('/api/books');
        if (Array.isArray(list)) return list;
      } catch {}
    }
    return (await this._tx('books', 'readonly', (s) => s.getAll())) || [];
  }

  async getBook(bookId) {
    if (this.remoteEnabled) {
      try {
        return await this._apiJson(`/api/books/${encodeURIComponent(bookId)}`);
      } catch {}
    }
    return this._tx('books', 'readonly', (s) => s.get(bookId));
  }

  async saveBook(book) {
    const normalized = {
      ...book,
      updatedAt: Date.now(),
      createdAt: book.createdAt || Date.now(),
    };
    if (this.remoteEnabled) {
      await this._apiJson(`/api/books/${encodeURIComponent(normalized.id)}`, {
        method: 'PUT',
        body: JSON.stringify(normalized),
      });
    }
    await this._tx('books', 'readwrite', (s) => s.put(normalized));
    return normalized;
  }

  async deleteBook(bookId) {
    if (this.remoteEnabled) {
      await fetch(`/api/books/${encodeURIComponent(bookId)}`, { method: 'DELETE' });
    }
    await this._tx('books', 'readwrite', (s) => s.delete(bookId));
    await this._tx('progress', 'readwrite', (s) => s.delete(bookId));
    await this._tx('files', 'readwrite', (s) => s.delete(bookId));
    const notes = await this.getNotesByBook(bookId);
    for (const note of notes) {
      await this._tx('notes', 'readwrite', (s) => s.delete(note.id));
    }
  }

  // ---- Original Binary Files (PDFs synced across all devices!) ----
  async saveBookFile(bookId, blob) {
    if (!bookId || !blob) return;
    if (this.remoteEnabled) {
      const res = await fetch(`/api/files/${encodeURIComponent(bookId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/pdf' },
        body: blob,
      });
      if (!res.ok) throw new Error(`Failed to upload PDF file (${res.status})`);
    }
    try {
      await this._tx('files', 'readwrite', (s) => s.put({ bookId, blob, savedAt: Date.now() }));
    } catch {
      // Ignore mobile IndexedDB quota errors when server already stored it safely!
    }
  }

  async getBookFile(bookId) {
    if (this.remoteEnabled) {
      try {
        const res = await fetch(`/api/files/${encodeURIComponent(bookId)}`, { cache: 'no-store' });
        if (res.ok) return await res.blob();
      } catch {}
    }
    const row = await this._tx('files', 'readonly', (s) => s.get(bookId));
    return row ? row.blob : null;
  }

  // ---- Reading Progress ----
  async getAllProgress() {
    if (this.remoteEnabled) {
      try {
        const map = await this._apiJson('/api/progress');
        if (map && typeof map === 'object') return map;
      } catch {}
    }
    const rows = (await this._tx('progress', 'readonly', (s) => s.getAll())) || [];
    const map = {};
    for (const r of rows) map[r.bookId] = r;
    return map;
  }

  async getProgress(bookId) {
    if (this.remoteEnabled) {
      try {
        return await this._apiJson(`/api/progress/${encodeURIComponent(bookId)}`);
      } catch {}
    }
    return this._tx('progress', 'readonly', (s) => s.get(bookId));
  }

  async saveProgress(progress) {
    const record = {
      ...progress,
      lastReadAt: progress.lastReadAt || Date.now(),
    };
    if (this.remoteEnabled) {
      fetch(`/api/progress/${encodeURIComponent(record.bookId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(record),
        keepalive: true,
      }).catch(() => {});
    }
    await this._tx('progress', 'readwrite', (s) => s.put(record));
    return record;
  }

  // ---- Highlights & Notes ----
  async getAllNotes() {
    if (this.remoteEnabled) {
      try {
        const list = await this._apiJson('/api/notes');
        if (Array.isArray(list)) return list;
      } catch {}
    }
    return (await this._tx('notes', 'readonly', (s) => s.getAll())) || [];
  }

  async getNotesByBook(bookId) {
    if (this.remoteEnabled) {
      try {
        const list = await this._apiJson(`/api/notes?bookId=${encodeURIComponent(bookId)}`);
        if (Array.isArray(list)) return list;
      } catch {}
    }
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('notes', 'readonly');
      const idx = tx.objectStore('notes').index('bookId');
      const req = idx.getAll(bookId);
      req.onsuccess = () => {
        const list = (req.result || []).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async saveNote(note) {
    const record = {
      ...note,
      createdAt: note.createdAt || Date.now(),
    };
    if (this.remoteEnabled) {
      await this._apiJson(`/api/notes/${encodeURIComponent(record.id)}`, {
        method: 'PUT',
        body: JSON.stringify(record),
      });
    }
    await this._tx('notes', 'readwrite', (s) => s.put(record));
    return record;
  }

  async deleteNote(noteId) {
    if (this.remoteEnabled) {
      await fetch(`/api/notes/${encodeURIComponent(noteId)}`, { method: 'DELETE' });
    }
    await this._tx('notes', 'readwrite', (s) => s.delete(noteId));
  }

  // ---- Meta & Settings ----
  async getMeta(key) {
    if (this.remoteEnabled) {
      try {
        const res = await this._apiJson(`/api/meta/${encodeURIComponent(key)}`);
        if (res && 'value' in res) return res.value;
      } catch {}
    }
    const row = await this._tx('meta', 'readonly', (s) => s.get(key));
    return row ? row.value : null;
  }

  async setMeta(key, value) {
    if (this.remoteEnabled) {
      await this._apiJson(`/api/meta/${encodeURIComponent(key)}`, {
        method: 'PUT',
        body: JSON.stringify({ value }),
      }).catch(() => {});
    }
    await this._tx('meta', 'readwrite', (s) => s.put({ key, value }));
  }

  loadSettingsSync() {
    try {
      const raw = localStorage.getItem(SETTINGS_LS_KEY);
      if (!raw) return structuredClone(DEFAULT_SETTINGS);
      const parsed = JSON.parse(raw);
      if (parsed.textAlign === 'left') parsed.textAlign = 'start';
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        translation: {
          ...DEFAULT_SETTINGS.translation,
          ...(parsed.translation || {}),
        },
      };
    } catch {
      return structuredClone(DEFAULT_SETTINGS);
    }
  }

  async saveSettings(settings) {
    const merged = {
      ...DEFAULT_SETTINGS,
      ...settings,
      translation: {
        ...DEFAULT_SETTINGS.translation,
        ...(settings.translation || {}),
      },
    };
    try {
      localStorage.setItem(SETTINGS_LS_KEY, JSON.stringify(merged));
    } catch {}
    await this.setMeta('settings', merged);
    return merged;
  }

  // ---- Reading Stats (Daily Minutes & Streak) ----
  getReadingStats() {
    const today = new Date().toISOString().slice(0, 10);
    try {
      const raw = localStorage.getItem(STATS_LS_KEY);
      const data = raw ? JSON.parse(raw) : { dailySeconds: {}, totalSeconds: 0 };
      const daily = data.dailySeconds || {};
      const todayMinutes = Math.floor((daily[today] || 0) / 60);
      const totalMinutes = Math.floor((data.totalSeconds || 0) / 60);

      let streak = 0;
      const cursor = new Date();
      if (!daily[today]) cursor.setDate(cursor.getDate() - 1);
      while (true) {
        const key = cursor.toISOString().slice(0, 10);
        if ((daily[key] || 0) >= 30) {
          streak += 1;
          cursor.setDate(cursor.getDate() - 1);
        } else {
          break;
        }
      }
      return { todayMinutes, totalMinutes, streak };
    } catch {
      return { todayMinutes: 0, totalMinutes: 0, streak: 0 };
    }
  }

  recordReadingSeconds(seconds = 15) {
    if (!seconds || seconds <= 0) return;
    const today = new Date().toISOString().slice(0, 10);
    try {
      const raw = localStorage.getItem(STATS_LS_KEY);
      const data = raw ? JSON.parse(raw) : { dailySeconds: {}, totalSeconds: 0 };
      data.dailySeconds = data.dailySeconds || {};
      data.dailySeconds[today] = (data.dailySeconds[today] || 0) + seconds;
      data.totalSeconds = (data.totalSeconds || 0) + seconds;
      localStorage.setItem(STATS_LS_KEY, JSON.stringify(data));
      if (this.remoteEnabled) {
        this.setMeta('readingStats', data).catch(() => {});
      }
    } catch {}
  }

  async syncStatsFromRemote() {
    if (!this.remoteEnabled) return;
    try {
      const remote = await this.getMeta('readingStats');
      if (remote && remote.dailySeconds) {
        const raw = localStorage.getItem(STATS_LS_KEY);
        const local = raw ? JSON.parse(raw) : { dailySeconds: {}, totalSeconds: 0 };
        const mergedDaily = { ...(local.dailySeconds || {}) };
        for (const [day, sec] of Object.entries(remote.dailySeconds)) {
          mergedDaily[day] = Math.max(mergedDaily[day] || 0, sec || 0);
        }
        const merged = {
          dailySeconds: mergedDaily,
          totalSeconds: Math.max(local.totalSeconds || 0, remote.totalSeconds || 0),
        };
        localStorage.setItem(STATS_LS_KEY, JSON.stringify(merged));
      }
    } catch {}
  }

  // ---- Full JSON Backup Export / Import ----
  async exportBackup() {
    const [books, progressMap, notes] = await Promise.all([
      this.getAllBooks(),
      this.getAllProgress(),
      this.getAllNotes(),
    ]);
    const settings = this.loadSettingsSync();
    return {
      app: 'FolioReader',
      version: 1,
      exportedAt: new Date().toISOString(),
      settings,
      books,
      progress: Object.values(progressMap),
      notes,
    };
  }

  async importBackup(payload, { merge = true } = {}) {
    if (!payload || !Array.isArray(payload.books)) {
      throw new Error('Invalid backup file format.');
    }

    if (!merge) {
      const existing = await this.getAllBooks();
      for (const b of existing) await this.deleteBook(b.id);
    }

    for (const book of payload.books) {
      if (book && book.id && book.title && Array.isArray(book.chapters)) {
        await this.saveBook(book);
      }
    }

    if (Array.isArray(payload.progress)) {
      for (const prog of payload.progress) {
        if (prog && prog.bookId) await this.saveProgress(prog);
      }
    }

    if (Array.isArray(payload.notes)) {
      for (const note of payload.notes) {
        if (note && note.id && note.bookId) await this.saveNote(note);
      }
    }

    if (payload.settings) {
      await this.saveSettings(payload.settings);
    }

    return {
      booksCount: payload.books.length,
      notesCount: Array.isArray(payload.notes) ? payload.notes.length : 0,
    };
  }
}

export const storage = new StorageService();
