// Main Application Controller
import { storage } from './services/storage.js?v=9';
import { createSampleBooks } from './data/samples.js';
import { LibraryView } from './ui/libraryView.js?v=9';
import { ReaderView } from './ui/readerView.js?v=8';
import { openImportModal } from './ui/importModal.js?v=5';
import { BOOK_CATEGORIES, pickCoverGradient } from './utils/helpers.js';
import { escapeHtml } from './utils/dom.js';
import { icons } from './ui/icons.js?v=8';

const THEME_ORDER = ['pure-dark', 'warm-dark', 'sepia', 'soft-light'];
const FONT_MAP = {
  serif: 'var(--font-serif)',
  sans: 'var(--font-sans)',
  mono: 'var(--font-mono)',
};

class FolioApp {
  constructor() {
    this.appRoot = document.getElementById('app');
    this.modalRoot = document.getElementById('modal-root');
    this.toastRoot = document.getElementById('toast-root');

    this.settings = storage.loadSettingsSync();
    this.books = [];
    this.progressMap = {};
    this.notesCountByBook = {};
    this.activeBookId = null;

    this.libraryView = new LibraryView(this.appRoot, {
      onOpenBook: (bookId) => this.openBook(bookId),
      onOpenImport: (opts) => this.showImportModal(opts),
      onEditBook: (bookId) => this.showEditBookModal(bookId),
      onDeleteBook: (bookId) => this.deleteBook(bookId),
      onCycleTheme: () => this.cycleTheme(),
      onLoadSamples: () => this.loadSampleBooks(true),
      onExportBackup: () => this.exportBackup(),
      onImportBackup: (file) => this.importBackup(file),
    });

    this.readerView = new ReaderView(this.appRoot, this.modalRoot, {
      onBackToLibrary: () => this.openLibrary(),
      onSaveProgress: (prog) => this.saveProgress(prog),
      onUpdateSettings: (next) => this.updateSettings(next),
      onSaveNote: (note) => this.saveNote(note),
      onDeleteNote: (noteId) => this.deleteNote(noteId),
      onAddChapterToCurrentBook: (bookId) => this.showImportModal({ appendToBookId: bookId }),
      onReadingTick: (secs) => storage.recordReadingSeconds(secs),
      onToast: (msg, actions) => this.toast(msg, actions),
    });
  }

  async init() {
    this.applySettingsToDocument(this.settings);
    await storage.open();
    await storage.migrateLocalToServerIfNeeded();
    await storage.syncStatsFromRemote();

    // Sync settings from shared server / IndexedDB if available
    const savedSettings = await storage.getMeta('settings');
    if (savedSettings) {
      this.settings = await storage.saveSettings(savedSettings);
      this.applySettingsToDocument(this.settings);
    }

    // Seed sample books on very first launch
    const seeded = await storage.getMeta('samplesSeeded');
    const existingBooks = await storage.getAllBooks();
    if (!seeded && existingBooks.length === 0) {
      await this.loadSampleBooks(false);
      await storage.setMeta('samplesSeeded', true);
    }

    await this.refreshLibraryData();

    // Auto-sync when returning to the tab (e.g. after adding a book on your phone!)
    document.addEventListener('visibilitychange', async () => {
      if (document.visibilityState === 'visible' && !this.activeBookId && storage.remoteEnabled) {
        await this.refreshLibraryData();
        this.renderLibrary();
      }
    });

    window.addEventListener('hashchange', () => this.routeFromHash());
    await this.routeFromHash();
  }

  async refreshLibraryData() {
    const [books, progressMap, allNotes] = await Promise.all([
      storage.getAllBooks(),
      storage.getAllProgress(),
      storage.getAllNotes(),
    ]);
    this.books = books;
    this.progressMap = progressMap;
    this.notesCountByBook = {};
    for (const n of allNotes) {
      this.notesCountByBook[n.bookId] = (this.notesCountByBook[n.bookId] || 0) + 1;
    }
  }

  applySettingsToDocument(settings) {
    const root = document.documentElement;
    root.setAttribute('data-theme', settings.theme || 'warm-dark');
    root.style.setProperty('--reader-font', FONT_MAP[settings.fontFamily] || FONT_MAP.serif);
    root.style.setProperty('--reader-size', `${settings.fontSize || 19}px`);
    root.style.setProperty('--reader-line-height', String(settings.lineHeight || 1.8));
    root.style.setProperty('--reader-max-width', `${settings.maxWidth || 740}px`);
    root.style.setProperty('--reader-pad-x', `${settings.paddingX || 32}px`);
    root.style.setProperty('--reader-align', settings.textAlign === 'left' ? 'start' : settings.textAlign || 'start');
  }

  async updateSettings(nextSettings) {
    this.settings = await storage.saveSettings(nextSettings);
    this.applySettingsToDocument(this.settings);
  }

  async cycleTheme() {
    const idx = THEME_ORDER.indexOf(this.settings.theme);
    const nextTheme = THEME_ORDER[(idx + 1) % THEME_ORDER.length];
    await this.updateSettings({ ...this.settings, theme: nextTheme });
    if (!this.activeBookId) {
      this.renderLibrary();
    }
    this.toast(`Theme: ${nextTheme.replace('-', ' ')}`);
  }

  async routeFromHash() {
    const match = window.location.hash.match(/^#book\/(.+)$/);
    if (match) {
      const bookId = decodeURIComponent(match[1]);
      let exists = this.books.some((b) => b.id === bookId);
      if (!exists) {
        await this.refreshLibraryData();
        exists = this.books.some((b) => b.id === bookId);
      }
      if (exists) {
        await this.mountBook(bookId);
        return;
      }
    }
    this.activeBookId = null;
    this.readerView.unmount();
    await this.refreshLibraryData();
    this.renderLibrary();
  }

  renderLibrary() {
    document.title = 'Folio — Personal Novel & Book Reader';
    this.libraryView.render({
      books: this.books,
      progressMap: this.progressMap,
      notesCountByBook: this.notesCountByBook,
      settings: this.settings,
      readingStats: storage.getReadingStats(),
      isSynced: storage.remoteEnabled,
    });
  }

  openBook(bookId) {
    const targetHash = `#book/${encodeURIComponent(bookId)}`;
    if (window.location.hash === targetHash) {
      this.mountBook(bookId);
    } else {
      window.location.hash = targetHash;
    }
  }

  openLibrary() {
    if (window.location.hash) {
      window.location.hash = '';
    } else {
      this.activeBookId = null;
      this.readerView.unmount();
      this.renderLibrary();
    }
  }

  async mountBook(bookId) {
    const [book, progress, notes] = await Promise.all([
      storage.getBook(bookId),
      storage.getProgress(bookId),
      storage.getNotesByBook(bookId),
    ]);
    if (!book) {
      this.openLibrary();
      return;
    }
    const pdfBlob = book.isPdf ? await storage.getBookFile(bookId) : null;
    this.activeBookId = bookId;
    document.title = `${book.title} — Folio Reader`;
    this.readerView.mount({
      book,
      progress,
      notes,
      settings: this.settings,
      pdfBlob,
    });
  }

  async saveProgress(prog) {
    const saved = await storage.saveProgress(prog);
    this.progressMap[prog.bookId] = saved;
  }

  async saveNote(note) {
    await storage.saveNote(note);
    await this.refreshLibraryData();
    if (this.activeBookId === note.bookId) {
      const notes = await storage.getNotesByBook(note.bookId);
      this.readerView.updateBookAndNotes({ notes });
    }
  }

  async deleteNote(noteId) {
    await storage.deleteNote(noteId);
    await this.refreshLibraryData();
    if (this.activeBookId) {
      const notes = await storage.getNotesByBook(this.activeBookId);
      this.readerView.updateBookAndNotes({ notes });
    }
    this.toast('Note deleted.');
  }

  showImportModal({ appendToBookId = null } = {}) {
    openImportModal({
      modalRoot: this.modalRoot,
      books: this.books,
      appendToBookId,
      onSaveBook: async (book) => {
        const { _pdfFile, ...bookMeta } = book;
        await storage.saveBook(bookMeta);
        if (_pdfFile) {
          await storage.saveBookFile(bookMeta.id, _pdfFile);
        }
        await this.refreshLibraryData();
        this.toast(`Added "${bookMeta.title}" (${bookMeta.chapters.length} ch.)`, [
          { label: 'Read Now', onClick: () => this.openBook(bookMeta.id) },
        ]);
        if (!this.activeBookId) this.renderLibrary();
      },
      onAppendChapters: async (bookId, newChapters) => {
        const book = await storage.getBook(bookId);
        if (!book) return;
        const updated = {
          ...book,
          chapters: [...book.chapters, ...newChapters],
        };
        await storage.saveBook(updated);
        await this.refreshLibraryData();
        this.toast(`Added ${newChapters.length} chapter${newChapters.length === 1 ? '' : 's'} to "${book.title}".`);
        if (this.activeBookId === bookId) {
          this.readerView.updateBookAndNotes({ book: updated });
        } else if (!this.activeBookId) {
          this.renderLibrary();
        }
      },
      onLoadSamples: () => this.loadSampleBooks(true),
      onToast: (msg) => this.toast(msg),
    });
  }

  async loadSampleBooks(showToast = true) {
    const samples = createSampleBooks();
    for (const book of samples) {
      await storage.saveBook(book);
    }
    await this.refreshLibraryData();
    if (!this.activeBookId) this.renderLibrary();
    if (showToast) {
      this.toast('Loaded sample web novel & technical book.');
    }
  }

  showEditBookModal(bookId) {
    const book = this.books.find((b) => b.id === bookId);
    if (!book) return;
    const close = () => {
      this.modalRoot.innerHTML = '';
    };
    this.modalRoot.innerHTML = `
      <div class="modal-backdrop" id="edit-book-backdrop">
        <div class="modal-panel" style="max-width:480px;" role="dialog" aria-modal="true" aria-label="Edit Book">
          <div class="modal-header">
            <h2>Edit Book Details</h2>
            <button class="icon-btn" id="edit-book-close">${icons.close}</button>
          </div>
          <div class="modal-body">
            <div class="field">
              <label for="eb-title">Title</label>
              <input class="input" id="eb-title" value="${escapeHtml(book.title)}" />
            </div>
            <div class="field-row">
              <div class="field">
                <label for="eb-author">Author</label>
                <input class="input" id="eb-author" value="${escapeHtml(book.author || '')}" />
              </div>
              <div class="field">
                <label for="eb-category">Category</label>
                <select class="select" id="eb-category">
                  ${BOOK_CATEGORIES.map(
                    (c) => `<option value="${escapeHtml(c)}" ${book.category === c ? 'selected' : ''}>${escapeHtml(c)}</option>`
                  ).join('')}
                </select>
              </div>
            </div>
            <div class="field" style="margin-bottom:0;">
              <label for="eb-tags">Tags (comma separated)</label>
              <input class="input" id="eb-tags" value="${escapeHtml((book.tags || []).join(', '))}" />
            </div>
          </div>
          <div class="modal-footer">
            <button class="btn btn-secondary" id="eb-cancel">Cancel</button>
            <button class="btn btn-primary" id="eb-save">Save Changes</button>
          </div>
        </div>
      </div>
    `;
    this.modalRoot.querySelector('#edit-book-close')?.addEventListener('click', close);
    this.modalRoot.querySelector('#eb-cancel')?.addEventListener('click', close);
    this.modalRoot.querySelector('#edit-book-backdrop')?.addEventListener('click', (e) => {
      if (e.target.id === 'edit-book-backdrop') close();
    });
    this.modalRoot.querySelector('#eb-save')?.addEventListener('click', async () => {
      const title = this.modalRoot.querySelector('#eb-title')?.value.trim() || book.title;
      const author = this.modalRoot.querySelector('#eb-author')?.value.trim() || 'Unknown Author';
      const category = this.modalRoot.querySelector('#eb-category')?.value || book.category;
      const tags = (this.modalRoot.querySelector('#eb-tags')?.value || '')
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      const updated = {
        ...book,
        title,
        author,
        category,
        tags,
        coverGradient: book.coverGradient || pickCoverGradient(title),
      };
      await storage.saveBook(updated);
      await this.refreshLibraryData();
      this.renderLibrary();
      close();
      this.toast(`Updated "${title}".`);
    });
  }

  async deleteBook(bookId) {
    const book = this.books.find((b) => b.id === bookId);
    if (!book) return;
    if (!window.confirm(`Delete "${book.title}" and all its saved notes & progress?`)) {
      return;
    }
    await storage.deleteBook(bookId);
    await this.refreshLibraryData();
    this.renderLibrary();
    this.toast(`Deleted "${book.title}".`);
  }

  async exportBackup() {
    const payload = await storage.exportBackup();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `folio-reader-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    this.toast(`Exported backup (${payload.books.length} books).`);
  }

  async importBackup(file) {
    try {
      const text = await file.text();
      const payload = JSON.parse(text);
      const res = await storage.importBackup(payload, { merge: true });
      this.settings = storage.loadSettingsSync();
      this.applySettingsToDocument(this.settings);
      await this.refreshLibraryData();
      this.renderLibrary();
      this.toast(`Imported ${res.booksCount} book(s) & ${res.notesCount} note(s).`);
    } catch (err) {
      this.toast(`Backup import failed: ${err.message}`);
    }
  }

  toast(message, actions = []) {
    const el = document.createElement('div');
    el.className = 'toast';

    const textSpan = document.createElement('span');
    textSpan.textContent = message;
    el.appendChild(textSpan);

    if (actions.length > 0) {
      const wrap = document.createElement('div');
      wrap.className = 'toast-actions';
      for (const act of actions) {
        const btn = document.createElement('button');
        btn.className = 'btn btn-primary btn-sm';
        btn.textContent = act.label;
        btn.addEventListener('click', () => {
          act.onClick();
          el.remove();
        });
        wrap.appendChild(btn);
      }
      el.appendChild(wrap);
    }

    this.toastRoot.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 200ms ease';
      setTimeout(() => el.remove(), 220);
    }, 4200);
  }
}

const app = new FolioApp();
app.init().catch((err) => {
  console.error('Failed to initialize Folio Reader:', err);
  const root = document.getElementById('app');
  if (root) {
    root.innerHTML = `<div style="padding:32px;max-width:560px;margin:40px auto;font-family:sans-serif;">
      <h2>Failed to start Folio Reader</h2>
      <p>${err.message}</p>
    </div>`;
  }
});
