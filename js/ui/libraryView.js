// Library Dashboard View
import { icons } from './icons.js?v=8';
import { escapeHtml } from '../utils/dom.js';
import {
  BOOK_CATEGORIES,
  estimateReadingMinutes,
  formatRelativeTime,
  getMonogram,
  pickCoverGradient,
} from '../utils/helpers.js';

export class LibraryView {
  constructor(container, callbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.state = {
      search: '',
      category: 'All',
      sortBy: 'lastRead', // lastRead | recent | title
    };
  }

  render({ books, progressMap, notesCountByBook, settings, readingStats = null, isSynced = false }) {
    const sorted = this._filterAndSort(books, progressMap);
    const continueCandidate = this._pickContinueBook(books, progressMap);

    const categories = ['All', ...BOOK_CATEGORIES];
    const hasStats = readingStats && (readingStats.todayMinutes > 0 || readingStats.streak > 0);

    this.container.innerHTML = `
      <div class="library-shell">
        <header class="library-header">
          <div class="library-header-inner">
            <div class="brand">
              <div class="brand-mark">${icons.bookOpen}</div>
              <div class="brand-text">
                <h1>Folio Reader</h1>
                <span>Personal Web Novel &amp; Tech Library</span>
              </div>
            </div>
            <div class="header-actions">
              ${
                hasStats
                  ? `<div class="stats-pill" title="Daily reading streak &amp; time today">
                      ${icons.flame}
                      <span>${readingStats.streak > 0 ? `${readingStats.streak}d` : ''}${readingStats.streak > 0 && readingStats.todayMinutes > 0 ? ' &middot; ' : ''}${readingStats.todayMinutes > 0 ? `${readingStats.todayMinutes}m today` : ''}</span>
                    </div>`
                  : ''
              }
              <button class="icon-btn" data-action="cycle-theme" title="Switch Theme (${escapeHtml(settings.theme)})">
                ${icons.sunMoon}
              </button>
              <button class="btn btn-primary" data-action="open-import">
                ${icons.plus}
                <span>Add Book</span>
              </button>
            </div>
          </div>
        </header>

        <main class="library-main">
          ${continueCandidate ? this._renderContinueHero(continueCandidate, progressMap[continueCandidate.id]) : ''}

          <section class="library-toolbar" aria-label="Library filters">
            <div class="category-pills">
              ${categories
                .map(
                  (cat) => `
                <button class="pill ${this.state.category === cat ? 'active' : ''}" data-category="${escapeHtml(cat)}">
                  ${escapeHtml(cat)}
                </button>`
                )
                .join('')}
            </div>

            <div class="toolbar-right">
              <div class="search-wrap">
                ${icons.search}
                <input
                  type="search"
                  class="input"
                  id="lib-search"
                  placeholder="Search titles, authors, tags..."
                  value="${escapeHtml(this.state.search)}"
                />
              </div>
              <select class="select" id="lib-sort" style="width:auto;padding-top:7px;padding-bottom:7px;font-size:0.84rem;" aria-label="Sort books">
                <option value="lastRead" ${this.state.sortBy === 'lastRead' ? 'selected' : ''}>Last Read</option>
                <option value="recent" ${this.state.sortBy === 'recent' ? 'selected' : ''}>Recently Added</option>
                <option value="title" ${this.state.sortBy === 'title' ? 'selected' : ''}>Title (A–Z)</option>
              </select>
            </div>
          </section>

          ${
            sorted.length > 0
              ? `<section class="books-grid">
                  ${sorted
                    .map((book) =>
                      this._renderBookCard(
                        book,
                        progressMap[book.id],
                        notesCountByBook[book.id] || 0
                      )
                    )
                    .join('')}
                </section>`
              : this._renderEmptyState(books.length > 0)
          }

          <footer class="library-footer-bar">
            <div style="display:flex;align-items:center;gap:8px;">
              ${
                isSynced
                  ? `<span style="width:8px;height:8px;border-radius:50%;background:var(--success);display:inline-block;"></span>
                     <span>Synced across all devices (Shared Library) &middot; ${books.length} book${books.length === 1 ? '' : 's'}</span>`
                  : `<span>Stored locally in IndexedDB &middot; ${books.length} book${books.length === 1 ? '' : 's'}</span>`
              }
            </div>
            <div class="footer-actions">
              <button class="btn btn-secondary btn-sm" data-action="load-samples">
                ${icons.sparkles} Load Sample Books
              </button>
              <button class="btn btn-secondary btn-sm" data-action="export-backup">
                ${icons.download} Export Backup JSON
              </button>
              <button class="btn btn-secondary btn-sm" data-action="trigger-import-backup">
                ${icons.upload} Import Backup JSON
              </button>
              <input type="file" id="backup-file-input" accept="application/json,.json" hidden />
            </div>
          </footer>
        </main>
      </div>
    `;

    this._bindEvents({ books, progressMap, notesCountByBook, settings, readingStats, isSynced });
  }

  _pickContinueBook(books, progressMap) {
    if (!books.length) return null;
    const withProgress = books
      .filter((b) => progressMap[b.id] && progressMap[b.id].lastReadAt)
      .sort((a, b) => (progressMap[b.id].lastReadAt || 0) - (progressMap[a.id].lastReadAt || 0));
    return withProgress[0] || books[0];
  }

  _filterAndSort(books, progressMap) {
    const q = this.state.search.trim().toLowerCase();
    const filtered = books.filter((book) => {
      if (this.state.category !== 'All' && book.category !== this.state.category) {
        return false;
      }
      if (!q) return true;
      const haystack = [book.title, book.author, book.category, ...(book.tags || [])]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });

    return filtered.sort((a, b) => {
      if (this.state.sortBy === 'title') {
        return a.title.localeCompare(b.title);
      }
      if (this.state.sortBy === 'recent') {
        return (b.createdAt || 0) - (a.createdAt || 0);
      }
      const aTime = progressMap[a.id]?.lastReadAt || a.updatedAt || a.createdAt || 0;
      const bTime = progressMap[b.id]?.lastReadAt || b.updatedAt || b.createdAt || 0;
      return bTime - aTime;
    });
  }

  _renderContinueHero(book, prog) {
    const pct = Math.round(prog?.overallProgress || 0);
    const chIdx = prog?.chapterIndex || 0;
    const ch = book.chapters[chIdx] || book.chapters[0];
    const gradient = book.coverGradient || pickCoverGradient(book.title);
    const hasStarted = Boolean(prog && prog.lastReadAt);

    return `
      <section class="hero-continue" aria-label="Continue reading">
        <div class="hero-cover" style="background:${gradient};">
          ${book.coverImage ? `<img src="${book.coverImage}" alt="" />` : `
            <span class="cover-monogram">${escapeHtml(getMonogram(book.title))}</span>
            <span class="cover-spine-tag">${escapeHtml(book.category || 'Book')}</span>
          `}
        </div>
        <div>
          <div class="hero-label">
            ${icons.bookOpen}
            <span>${hasStarted ? 'Continue Reading' : 'Ready To Read'}</span>
          </div>
          <h2 class="hero-title">${escapeHtml(book.title)}</h2>
          <div class="hero-meta">
            <span>${escapeHtml(ch ? ch.title : 'Chapter 1')}</span>
            <span>&middot;</span>
            <span>${book.chapters.length} chapter${book.chapters.length === 1 ? '' : 's'}</span>
            <span>&middot;</span>
            <span>${hasStarted ? `Read ${formatRelativeTime(prog.lastReadAt)}` : `~${estimateReadingMinutes(book.chapters)} min read`}</span>
          </div>
          <div class="hero-progress-wrap">
            <div class="progress-track">
              <div class="progress-fill" style="width:${pct}%"></div>
            </div>
            <strong>${pct}%</strong>
          </div>
        </div>
        <button class="btn btn-primary hero-cta" data-open-book="${escapeHtml(book.id)}">
          ${hasStarted ? 'Continue Reading' : 'Start Reading'}
          ${icons.chevronRight}
        </button>
      </section>
    `;
  }

  _renderBookCard(book, prog, notesCount) {
    const pct = Math.round(prog?.overallProgress || 0);
    const chIdx = prog?.chapterIndex || 0;
    const lastReadText = prog?.lastReadAt ? formatRelativeTime(prog.lastReadAt) : 'Not started';
    const gradient = book.coverGradient || pickCoverGradient(book.title);
    const extraTags = (book.tags || []).slice(0, 2);

    return `
      <article class="book-card">
        <div class="book-card-top" data-open-book="${escapeHtml(book.id)}">
          <div class="book-cover" style="background:${gradient};">
            ${book.coverImage ? `<img src="${book.coverImage}" alt="" />` : `
              <span class="cover-monogram">${escapeHtml(getMonogram(book.title))}</span>
              <span class="cover-spine-tag">${escapeHtml((book.category || 'Book').split(' ')[0])}</span>
            `}
          </div>
          <div class="book-info">
            <h3 class="book-title" title="${escapeHtml(book.title)}">${escapeHtml(book.title)}</h3>
            <div class="book-author">${escapeHtml(book.author || 'Unknown Author')}</div>
            <div class="book-tags">
              <span class="tag">${escapeHtml(book.category || 'Other')}</span>
              ${extraTags.map((t) => `<span class="tag tag-muted">${escapeHtml(t)}</span>`).join('')}
            </div>
          </div>
        </div>

        <div class="book-card-body">
          <div class="book-stats">
            <span>Ch. ${chIdx + 1}/${book.chapters.length}${notesCount ? ` &middot; ${notesCount} note${notesCount === 1 ? '' : 's'}` : ''}</span>
            <span>${lastReadText}</span>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <div class="progress-track">
              <div class="progress-fill" style="width:${pct}%"></div>
            </div>
            <span style="font-size:0.74rem;font-weight:600;color:var(--text-secondary);min-width:32px;text-align:right;">${pct}%</span>
          </div>
        </div>

        <div class="book-card-footer">
          <button class="btn btn-secondary btn-sm" data-open-book="${escapeHtml(book.id)}">
            ${prog?.lastReadAt ? 'Continue' : 'Read'}
          </button>
          <div class="book-card-actions">
            <button class="icon-btn" data-edit-book="${escapeHtml(book.id)}" title="Edit Book Info">
              ${icons.edit}
            </button>
            <button class="icon-btn" data-append-chapter="${escapeHtml(book.id)}" title="Add Chapter to Book">
              ${icons.filePlus}
            </button>
            <button class="icon-btn" data-delete-book="${escapeHtml(book.id)}" title="Delete Book">
              ${icons.trash}
            </button>
          </div>
        </div>
      </article>
    `;
  }

  _renderEmptyState(hasAnyBooks) {
    if (hasAnyBooks) {
      return `
        <div class="empty-state">
          <h3>No books match your filter</h3>
          <p>Try clearing your search query or selecting a different category.</p>
          <button class="btn btn-secondary" data-action="reset-filters">Clear Filters</button>
        </div>
      `;
    }
    return `
      <div class="empty-state">
        <h3>Your personal library is empty</h3>
        <p>Import a .pdf, .epub, .txt, or .md file, paste web novel chapters directly, or load the built-in sample books to test right away.</p>
        <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
          <button class="btn btn-primary" data-action="open-import">${icons.plus} Add Book</button>
          <button class="btn btn-secondary" data-action="load-samples">${icons.sparkles} Load Sample Books</button>
        </div>
      </div>
    `;
  }

  _bindEvents(data) {
    const root = this.container;

    root.querySelectorAll('[data-open-book]').forEach((el) => {
      el.addEventListener('click', () => this.callbacks.onOpenBook(el.dataset.openBook));
    });

    root.querySelectorAll('[data-edit-book]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks.onEditBook(el.dataset.editBook);
      });
    });

    root.querySelectorAll('[data-append-chapter]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks.onOpenImport({ appendToBookId: el.dataset.appendChapter });
      });
    });

    root.querySelectorAll('[data-delete-book]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks.onDeleteBook(el.dataset.deleteBook);
      });
    });

    root.querySelectorAll('[data-category]').forEach((el) => {
      el.addEventListener('click', () => {
        this.state.category = el.dataset.category;
        this.render(data);
      });
    });

    const searchInput = root.querySelector('#lib-search');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        this.state.search = e.target.value;
        this.render(data);
        const refreshed = this.container.querySelector('#lib-search');
        if (refreshed) {
          refreshed.focus();
          refreshed.setSelectionRange(refreshed.value.length, refreshed.value.length);
        }
      });
    }

    const sortSelect = root.querySelector('#lib-sort');
    if (sortSelect) {
      sortSelect.addEventListener('change', (e) => {
        this.state.sortBy = e.target.value;
        this.render(data);
      });
    }

    root.querySelector('[data-action="open-import"]')?.addEventListener('click', () => {
      this.callbacks.onOpenImport();
    });

    root.querySelector('[data-action="cycle-theme"]')?.addEventListener('click', () => {
      this.callbacks.onCycleTheme();
    });

    root.querySelector('[data-action="load-samples"]')?.addEventListener('click', () => {
      this.callbacks.onLoadSamples();
    });

    root.querySelector('[data-action="export-backup"]')?.addEventListener('click', () => {
      this.callbacks.onExportBackup();
    });

    const backupInput = root.querySelector('#backup-file-input');
    root.querySelector('[data-action="trigger-import-backup"]')?.addEventListener('click', () => {
      backupInput?.click();
    });
    backupInput?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) this.callbacks.onImportBackup(file);
    });

    root.querySelector('[data-action="reset-filters"]')?.addEventListener('click', () => {
      this.state.search = '';
      this.state.category = 'All';
      this.render(data);
    });
  }
}
