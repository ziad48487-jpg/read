// Reader View Engine: Vertical Scroll + Paginated Book Mode + Native PDF + Auto-Scroll + Search
import { icons } from './icons.js?v=8';
import {
  applyHighlightsToElement,
  detectDirection,
  escapeHtml,
  renderChapterHtml,
} from '../utils/dom.js';
import { clamp, countWords, debounce, generateId } from '../utils/helpers.js';
import {
  renderAppearanceDrawer,
  renderNotesDrawer,
  renderSearchDrawer,
  renderTocDrawer,
} from './readerPanels.js?v=8';
import { SelectionHelper } from './selectionHelper.js?v=6';
import { loadPdfJs, PDF_DOC_OPTIONS } from '../services/parser.js?v=5';

const COLUMN_GAP = 64;

export class ReaderView {
  constructor(container, modalRoot, callbacks) {
    this.container = container;
    this.modalRoot = modalRoot;
    this.callbacks = callbacks;

    this.book = null;
    this.pdfBlob = null;
    this.pdfDoc = null;
    this.pdfjs = null;
    this.pdfPageNum = 1;
    this.pdfZoom = window.innerWidth <= 768 ? 1.0 : 1.05;
    this.pdfThemeTint = true;
    this.pdfLayout = 'continuous'; // continuous | single
    this.pdfHighlightMode = false;
    this.pdfHighlightColor = 'yellow';
    this.pdfRenderTask = null;
    this.pdfObserver = null;
    this.pdfRenderedPages = new Set();

    // Auto-scroll state
    this.autoScrollActive = false;
    this.autoScrollPaused = false;
    this.autoScrollSpeed = 1.0; // 0.4 .. 3.0
    this.autoScrollRaf = null;
    this.autoScrollLastTs = 0;

    // Reading session timer
    this.sessionTimer = null;

    this.notes = [];
    this.settings = null;
    this.chapterIndex = 0;
    this.currentDir = 'ltr';

    // Paginated state
    this.pageIndex = 0;
    this.totalPages = 1;
    this.pageStepPx = 0;

    // UI state
    this.distractionFree = false;
    this.activeDrawer = null; // null | 'toc' | 'notes' | 'appearance'
    this.drawerMount = null;
    this.resumeBannerTimer = null;

    this.selectionHelper = new SelectionHelper({
      getReaderContentEl: () =>
        this.container.querySelector('.reader-content') ||
        this.container.querySelector('.pdf-viewer-shell'),
      getSettings: () => this.settings,
      onUpdateSettings: (next) => this._handleSettingsChange(next),
      onSaveHighlight: (payload) => this._saveHighlight(payload),
      onQuickHighlight: (payload) =>
        this._saveHighlight({
          quote: payload.quote,
          note: '',
          tag: 'Highlight',
          color: payload.color || 'yellow',
        }),
      onToast: (msg) => this.callbacks.onToast(msg),
      modalRoot: this.modalRoot,
    });

    this._debouncedSave = debounce(() => this.persistProgressNow(), 300);
    this._onScroll = this._handleScroll.bind(this);
    this._onResize = debounce(() => this._recalculatePagination(true), 140);
    this._onKeyDown = this._handleKeyDown.bind(this);
    this._onBeforeUnload = () => this.persistProgressNow();
  }

  mount({ book, progress, notes, settings, pdfBlob = null }) {
    this.unmount();

    this.book = book;
    this.pdfBlob = pdfBlob;
    this.pdfDoc = null;
    this.pdfPageNum = clamp(progress?.pdfPage || 1, 1, Math.max(1, book.pdfPageCount || 1));
    this.notes = notes || [];
    this.settings = { ...settings };

    // If this book is NOT a PDF (or has no stored PDF binary), fall back from 'pdf' mode to 'scroll'
    if (this.settings.readingMode === 'pdf' && !this.pdfBlob) {
      this.settings.readingMode = 'scroll';
    }
    // Always open PDF books in Original PDF view by default so Arabic/complex typography renders 100% faithfully
    if (this.pdfBlob) {
      this.settings.readingMode = 'pdf';
    }

    this.chapterIndex = clamp(progress?.chapterIndex || 0, 0, Math.max(0, book.chapters.length - 1));
    this.pageIndex = progress?.pageIndex || 0;

    this._renderShell();
    this._renderChapter({
      restoreProgress: progress || null,
      showResumeBanner: Boolean(
        progress &&
          (progress.chapterIndex > 0 ||
            (progress.scrollRatio || 0) > 0.04 ||
            (progress.pageIndex || 0) > 0 ||
            (progress.pdfPage || 1) > 1)
      ),
    });

    window.addEventListener('scroll', this._onScroll, { passive: true });
    window.addEventListener('resize', this._onResize);
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('beforeunload', this._onBeforeUnload);
    this.selectionHelper.attach();

    // Track active reading minutes every 15s while tab is visible
    clearInterval(this.sessionTimer);
    this.sessionTimer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        this.callbacks.onReadingTick?.(15);
      }
    }, 15_000);
  }

  unmount() {
    this.stopAutoScroll();
    clearInterval(this.sessionTimer);
    this.sessionTimer = null;
    this._debouncedSave.cancel();
    clearTimeout(this.resumeBannerTimer);
    if (this.pdfObserver) {
      this.pdfObserver.disconnect();
      this.pdfObserver = null;
    }
    this.pdfRenderedPages.clear();
    if (this.pdfRenderTask) {
      try { this.pdfRenderTask.cancel(); } catch {}
      this.pdfRenderTask = null;
    }
    if (this.pdfDoc) {
      try { this.pdfDoc.destroy(); } catch {}
      this.pdfDoc = null;
    }
    window.removeEventListener('scroll', this._onScroll);
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('beforeunload', this._onBeforeUnload);
    this.selectionHelper.detach();
    this._closeDrawer();
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  updateBookAndNotes({ book, notes }) {
    if (book) this.book = book;
    if (notes) this.notes = notes;
    this._applyChapterHighlights();
    this._refreshAllPdfHighlights();
    if (this.activeDrawer === 'notes') this._openDrawer('notes');
    if (this.activeDrawer === 'toc') this._openDrawer('toc');
  }

  _renderShell() {
    const ch = this.book.chapters[this.chapterIndex] || { title: 'Empty', content: '' };
    const mode = this.settings.readingMode;

    this.container.innerHTML = `
      <div class="reader-shell ${this.distractionFree ? 'distraction-free' : ''}" id="reader-shell">
        <div class="reader-progress-bar">
          <div class="reader-progress-bar-fill" id="reader-top-progress"></div>
        </div>

        <header class="reader-topbar">
          <div class="topbar-left">
            <button class="icon-btn" id="btn-back-lib" title="Back to Library (Esc)">
              ${icons.arrowLeft}
            </button>
            <button class="icon-btn" id="btn-open-toc" title="Chapters (T)">
              ${icons.list}
            </button>
          </div>

          <div class="topbar-center">
            <div class="topbar-book-title">${escapeHtml(this.book.title)}</div>
            <div class="topbar-chapter-sub" id="topbar-chapter-sub">
              Ch. ${this.chapterIndex + 1}/${this.book.chapters.length} &middot; ${escapeHtml(ch.title)}
            </div>
          </div>

          <div class="topbar-right">
            <div class="mode-toggle-pill" role="group" aria-label="Reading mode">
              <button class="mode-toggle-btn ${mode === 'scroll' ? 'active' : ''}" data-mode="scroll">Scroll</button>
              <button class="mode-toggle-btn ${mode === 'paginated' ? 'active' : ''}" data-mode="paginated">Pages</button>
              ${
                this.pdfBlob
                  ? `<button class="mode-toggle-btn ${mode === 'pdf' ? 'active' : ''}" data-mode="pdf">PDF</button>`
                  : ''
              }
            </div>
            <button class="icon-btn" id="btn-open-search" title="Search Inside Book (/)">
              ${icons.search}
            </button>
            <button class="icon-btn" id="btn-autoscroll" title="Auto-Scroll (Hands-Free)">
              ${icons.play}
            </button>
            <button class="icon-btn" id="btn-open-notes" title="Notes & Bookmarks (N)">
              ${icons.bookmark}
            </button>
            <button class="icon-btn" id="btn-open-appearance" title="Appearance & Typography (A)">
              ${icons.type}
            </button>
            <button class="icon-btn" id="btn-toggle-focus" title="Distraction-Free / Fullscreen (F)">
              ${this.distractionFree ? icons.minimize : icons.maximize}
            </button>
          </div>
        </header>

        <button class="focus-exit-fab" id="btn-exit-focus" title="Exit Distraction-Free Mode (F / Esc)">
          ${icons.minimize} <span>Show Controls</span>
        </button>

        <div id="resume-banner-slot"></div>
        <div id="reader-body-slot"></div>
        <div id="autoscroll-slot"></div>

        <nav class="mobile-reader-dock" aria-label="Mobile reader controls">
          <button class="dock-btn" id="dock-toc">
            ${icons.list}<span>Chapters</span>
          </button>
          <button class="dock-btn" id="dock-mode">
            ${icons.scroll}<span id="dock-mode-label">${mode === 'pdf' ? 'PDF' : mode === 'paginated' ? 'Pages' : 'Scroll'}</span>
          </button>
          <button class="dock-btn" id="dock-notes">
            ${icons.bookmark}<span>Notes</span>
          </button>
          <button class="dock-btn" id="dock-style">
            ${icons.type}<span>Style</span>
          </button>
          <button class="dock-btn" id="dock-focus">
            ${icons.maximize}<span>Focus</span>
          </button>
        </nav>

        <div id="reader-drawer-slot"></div>
      </div>
    `;

    this.drawerMount = this.container.querySelector('#reader-drawer-slot');

    this.container.querySelector('#btn-back-lib')?.addEventListener('click', () => {
      this.persistProgressNow();
      this.callbacks.onBackToLibrary();
    });
    this.container.querySelector('#btn-open-toc')?.addEventListener('click', () => this._openDrawer('toc'));
    this.container.querySelector('#btn-open-search')?.addEventListener('click', () => this._openDrawer('search'));
    this.container.querySelector('#btn-autoscroll')?.addEventListener('click', () => this.toggleAutoScroll());
    this.container.querySelector('#btn-open-notes')?.addEventListener('click', () => this._openDrawer('notes'));
    this.container.querySelector('#btn-open-appearance')?.addEventListener('click', () => this._openDrawer('appearance'));
    this.container.querySelector('#btn-toggle-focus')?.addEventListener('click', () => this.toggleDistractionFree());
    this.container.querySelector('#btn-exit-focus')?.addEventListener('click', () => this.toggleDistractionFree(false));

    // Mobile Bottom Dock bindings
    this.container.querySelector('#dock-toc')?.addEventListener('click', () => this._openDrawer('toc'));
    this.container.querySelector('#dock-notes')?.addEventListener('click', () => this._openDrawer('notes'));
    this.container.querySelector('#dock-style')?.addEventListener('click', () => this._openDrawer('appearance'));
    this.container.querySelector('#dock-focus')?.addEventListener('click', () => this.toggleDistractionFree());
    this.container.querySelector('#dock-mode')?.addEventListener('click', () => {
      const modes = this.pdfBlob ? ['pdf', 'scroll', 'paginated'] : ['scroll', 'paginated'];
      const curIdx = modes.indexOf(this.settings.readingMode);
      const nextMode = modes[(curIdx + 1) % modes.length];
      this._handleSettingsChange({ ...this.settings, readingMode: nextMode });
      this.callbacks.onToast(
        nextMode === 'pdf' ? 'Mode: Original PDF' : nextMode === 'paginated' ? 'Mode: Book Pages' : 'Mode: Vertical Scroll'
      );
    });

    this.container.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.mode === this.settings.readingMode) return;
        this._handleSettingsChange({ ...this.settings, readingMode: btn.dataset.mode });
      });
    });
  }

  _renderChapter({ restoreProgress = null, showResumeBanner = false, goToLastPage = false } = {}) {
    const bodySlot = this.container.querySelector('#reader-body-slot');
    if (!bodySlot) return;

    const ch = this.book.chapters[this.chapterIndex];
    if (!ch) return;

    const sub = this.container.querySelector('#topbar-chapter-sub');
    if (sub) {
      sub.textContent = `Ch. ${this.chapterIndex + 1}/${this.book.chapters.length} · ${ch.title}`;
    }

    const dir =
      this.settings.textDir === 'auto' ? detectDirection(ch.content) : this.settings.textDir;
    this.currentDir = dir;
    const articleHtml = renderChapterHtml(ch.content);
    const hasPrev = this.chapterIndex > 0;
    const hasNext = this.chapterIndex < this.book.chapters.length - 1;

    if (this.settings.readingMode === 'pdf' && this.pdfBlob) {
      this._renderPdfCanvasView(bodySlot, restoreProgress);
      if (showResumeBanner && restoreProgress) {
        this._showResumeBanner(restoreProgress);
      }
      return;
    }

    if (this.settings.readingMode === 'paginated') {
      bodySlot.innerHTML = `
        <div class="reader-paginated-shell" id="paginated-shell">
          <div class="paginated-stage" id="paginated-stage">
            <button class="page-edge-zone prev" id="edge-prev" aria-label="Previous page">${icons.chevronLeft}</button>
            <div class="paginated-viewport" id="paginated-viewport">
              <div class="paginated-track" id="paginated-track" dir="${dir}">
                <header class="chapter-header">
                  <div class="chapter-kicker">Chapter ${this.chapterIndex + 1} of ${this.book.chapters.length}</div>
                  <h1 class="chapter-title">${escapeHtml(ch.title)}</h1>
                </header>
                <article class="reader-content" id="reader-article">${articleHtml}</article>
              </div>
            </div>
            <button class="page-edge-zone next" id="edge-next" aria-label="Next page">${icons.chevronRight}</button>
          </div>

          <footer class="paginated-footer">
            <button class="btn btn-ghost btn-sm" id="page-prev-btn">
              ${icons.chevronLeft} Prev
            </button>
            <div class="paginated-slider-wrap">
              <span id="page-indicator" style="white-space:nowrap;">Page 1 / 1</span>
              <input type="range" id="page-slider" min="0" max="0" value="0" aria-label="Jump to page" />
            </div>
            <button class="btn btn-ghost btn-sm" id="page-next-btn">
              Next ${icons.chevronRight}
            </button>
          </footer>
        </div>
      `;

      this._applyChapterHighlights();
      this._bindPaginatedControls();

      requestAnimationFrame(() => {
        this._recalculatePagination(false);
        if (goToLastPage) {
          this.goToPage(this.totalPages - 1, false);
        } else if (restoreProgress) {
          const targetPage =
            typeof restoreProgress.pageIndex === 'number' && restoreProgress.pageIndex > 0
              ? restoreProgress.pageIndex
              : Math.round((restoreProgress.scrollRatio || 0) * Math.max(0, this.totalPages - 1));
          this.goToPage(clamp(targetPage, 0, this.totalPages - 1), false);
        } else {
          this.goToPage(0, false);
        }
        this._updateTopProgressBar();
        this.persistProgressNow();
      });
    } else {
      const legacyPdfNotice =
        !this.pdfBlob && (this.book.tags || []).includes('PDF')
          ? `<div style="margin-bottom:20px;padding:12px 14px;border-radius:10px;background:var(--accent-soft);border:1px solid var(--border-strong);font-size:0.86rem;line-height:1.6;" dir="rtl">
              <strong>ملحوظة:</strong> هذا الملف تم رفعه قبل إضافة وضع عرض صفحات الـ PDF الأصلية. احذفه من المكتبة وارفعه مرة أخرى ليظهر بالخط العربي الأصلي السليم 100%.
            </div>`
          : this.pdfBlob && this.book.hasGarbledTextLayer
            ? `<div style="margin-bottom:20px;padding:12px 14px;border-radius:10px;background:var(--accent-soft);border:1px solid var(--border-strong);font-size:0.86rem;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;" dir="rtl">
                <span>هذا الملف يستخدم ترميز خطوط غير قياسي في طبقة النص. لقراءة العربي بشكل سليم 100% استخدم وضع صفحات الـ PDF الأصلية.</span>
                <button class="btn btn-primary btn-sm" id="switch-to-pdf-btn">عرض صفحات PDF الأصلية</button>
              </div>`
            : '';

      const chWords = countWords(ch.content || '');
      const chMins = Math.max(1, Math.round(chWords / 220));

      bodySlot.innerHTML = `
        <main class="reader-scroll-container" id="reader-scroll-main">
          <div class="reader-article-wrap" dir="${dir}">
            ${legacyPdfNotice}
            <header class="chapter-header">
              <div class="chapter-kicker">Chapter ${this.chapterIndex + 1} of ${this.book.chapters.length} &middot; ~${chMins} min read</div>
              <h1 class="chapter-title">${escapeHtml(ch.title)}</h1>
            </header>

            <article class="reader-content" id="reader-article">${articleHtml}</article>

            <nav class="chapter-footer-nav" aria-label="Chapter navigation">
              <button class="btn btn-secondary" id="ch-prev-btn" ${hasPrev ? '' : 'disabled'}>
                ${icons.chevronLeft} Previous Chapter
              </button>
              <button class="btn btn-ghost btn-sm" id="ch-toc-inline">
                ${icons.list} All Chapters
              </button>
              <button class="btn btn-primary" id="ch-next-btn" ${hasNext ? '' : 'disabled'}>
                Next Chapter ${icons.chevronRight}
              </button>
            </nav>
          </div>
        </main>
      `;

      this._applyChapterHighlights();
      // Mobile tap-center to toggle distraction-free reading chrome smoothly
      bodySlot.querySelector('#reader-article')?.addEventListener('click', (e) => {
        if (window.innerWidth > 768) return;
        if (e.target.closest('a, button, mark')) return;
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed) return;
        this.toggleDistractionFree();
      });
      bodySlot.querySelector('#switch-to-pdf-btn')?.addEventListener('click', () => {
        this._handleSettingsChange({ ...this.settings, readingMode: 'pdf' });
      });
      bodySlot.querySelector('#ch-prev-btn')?.addEventListener('click', () => this.goToChapter(this.chapterIndex - 1));
      bodySlot.querySelector('#ch-next-btn')?.addEventListener('click', () => this.goToChapter(this.chapterIndex + 1));
      bodySlot.querySelector('#ch-toc-inline')?.addEventListener('click', () => this._openDrawer('toc'));

      requestAnimationFrame(() => {
        if (restoreProgress && (restoreProgress.scrollRatio || 0) > 0) {
          const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
          window.scrollTo({ top: Math.round(restoreProgress.scrollRatio * maxScroll), behavior: 'instant' });
        } else {
          window.scrollTo({ top: 0, behavior: 'instant' });
        }
        this._updateTopProgressBar();
        this.persistProgressNow();
      });
    }

    if (showResumeBanner && restoreProgress) {
      this._showResumeBanner(restoreProgress);
    }
  }

  _applyChapterHighlights() {
    const article = this.container.querySelector('#reader-article');
    if (!article) return;
    const chapterNotes = this.notes.filter((n) => n.chapterIndex === this.chapterIndex);
    applyHighlightsToElement(article, chapterNotes);
    article.querySelectorAll('.reader-highlight-mark').forEach((mark) => {
      mark.addEventListener('click', () => this._openDrawer('notes'));
    });
  }

  _showResumeBanner(prog) {
    const slot = this.container.querySelector('#resume-banner-slot');
    if (!slot) return;
    const pct = Math.round(prog.overallProgress || 0);
    const label =
      this.settings.readingMode === 'pdf'
        ? `Page ${this.pdfPageNum}`
        : `Ch. ${this.chapterIndex + 1}`;
    slot.innerHTML = `
      <div class="resume-banner" role="status">
        <span class="resume-banner-dot"></span>
        <span>Resumed at <strong>${label}</strong> &middot; ${pct}%</span>
        <button class="btn btn-secondary btn-sm" id="resume-start-top">Start from top</button>
        <button class="icon-btn" style="width:26px;height:26px;" id="resume-dismiss" aria-label="Dismiss">${icons.close}</button>
      </div>
    `;

    const dismiss = () => {
      slot.innerHTML = '';
      clearTimeout(this.resumeBannerTimer);
    };

    slot.querySelector('#resume-dismiss')?.addEventListener('click', dismiss);
    slot.querySelector('#resume-start-top')?.addEventListener('click', () => {
      dismiss();
      if (this.settings.readingMode === 'pdf') {
        this.goToPdfPage(1);
      } else if (this.settings.readingMode === 'paginated') {
        this.goToPage(0, true);
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });

    clearTimeout(this.resumeBannerTimer);
    this.resumeBannerTimer = setTimeout(dismiss, 6500);
  }

  // ---- Paginated Mode Engine ----
  _bindPaginatedControls() {
    const prev = () => this.stepPage(-1);
    const next = () => this.stepPage(1);

    this.container.querySelector('#edge-prev')?.addEventListener('click', prev);
    this.container.querySelector('#edge-next')?.addEventListener('click', next);
    this.container.querySelector('#page-prev-btn')?.addEventListener('click', prev);
    this.container.querySelector('#page-next-btn')?.addEventListener('click', next);

    const slider = this.container.querySelector('#page-slider');
    slider?.addEventListener('input', (e) => {
      this.goToPage(Number(e.target.value), true);
    });

    // Touch swipe left/right on mobile
    const stage = this.container.querySelector('#paginated-stage');
    if (stage) {
      let startX = 0;
      let startY = 0;
      stage.addEventListener(
        'touchstart',
        (e) => {
          if (e.touches.length !== 1) return;
          startX = e.touches[0].clientX;
          startY = e.touches[0].clientY;
        },
        { passive: true }
      );
      stage.addEventListener(
        'touchend',
        (e) => {
          if (e.changedTouches.length !== 1) return;
          // Do not page turn if user is selecting text
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed) return;
          const dx = e.changedTouches[0].clientX - startX;
          const dy = e.changedTouches[0].clientY - startY;
          if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
            if (dx < 0) next();
            else prev();
          }
        },
        { passive: true }
      );
    }
  }

  _recalculatePagination(preserveRatio = false) {
    if (this.settings.readingMode !== 'paginated') return;
    const viewport = this.container.querySelector('#paginated-viewport');
    const track = this.container.querySelector('#paginated-track');
    if (!viewport || !track) return;

    const prevRatio = this.totalPages > 1 ? this.pageIndex / (this.totalPages - 1) : 0;

    const style = getComputedStyle(viewport);
    const padLeft = parseFloat(style.paddingLeft) || 0;
    const padRight = parseFloat(style.paddingRight) || 0;
    const innerWidth = Math.max(240, viewport.clientWidth - padLeft - padRight);

    track.style.columnWidth = `${innerWidth}px`;
    track.style.columnGap = `${COLUMN_GAP}px`;
    this.pageStepPx = innerWidth + COLUMN_GAP;

    // Reset transform to accurately measure full multi-column scrollWidth
    track.style.transition = 'none';
    track.style.transform = 'translateX(0px)';
    void track.offsetWidth;

    const totalScrollWidth = track.scrollWidth;
    this.totalPages = Math.max(1, Math.round((totalScrollWidth + COLUMN_GAP) / this.pageStepPx));

    if (preserveRatio) {
      this.pageIndex = clamp(Math.round(prevRatio * (this.totalPages - 1)), 0, this.totalPages - 1);
    } else {
      this.pageIndex = clamp(this.pageIndex, 0, this.totalPages - 1);
    }

    this._applyPageTransform(false);
    requestAnimationFrame(() => {
      if (track) track.style.transition = '';
    });
  }

  _applyPageTransform(animate = true) {
    const track = this.container.querySelector('#paginated-track');
    if (!track) return;
    if (!animate) track.style.transition = 'none';
    const offset = this.pageIndex * this.pageStepPx;
    const signedOffset = this.currentDir === 'rtl' ? offset : -offset;
    track.style.transform = `translateX(${signedOffset}px)`;
    if (!animate) {
      void track.offsetWidth;
      track.style.transition = '';
    }

    const indicator = this.container.querySelector('#page-indicator');
    if (indicator) indicator.textContent = `Page ${this.pageIndex + 1} / ${this.totalPages}`;

    const slider = this.container.querySelector('#page-slider');
    if (slider) {
      slider.max = String(Math.max(0, this.totalPages - 1));
      slider.value = String(this.pageIndex);
    }
  }

  // ---- Original PDF Canvas + Selectable TextLayer Viewer ----
  async _renderPdfCanvasView(bodySlot, restoreProgress) {
    if (this.pdfObserver) {
      this.pdfObserver.disconnect();
      this.pdfObserver = null;
    }
    this.pdfRenderedPages.clear();

    const total = this.book.pdfPageCount || 1;
    if (restoreProgress?.pdfPage) {
      this.pdfPageNum = clamp(restoreProgress.pdfPage, 1, total);
    }

    bodySlot.innerHTML = `
      <main class="pdf-viewer-shell" id="pdf-viewer-shell">
        <div class="pdf-controls-bar" role="toolbar" aria-label="PDF page controls">
          <button class="btn btn-ghost btn-sm" id="pdf-prev-btn">${icons.chevronLeft} Prev</button>
          <span style="display:inline-flex;align-items:center;gap:6px;">
            Page
            <input type="number" class="pdf-page-input" id="pdf-page-input" min="1" max="${total}" value="${this.pdfPageNum}" />
            / <span id="pdf-total-pages">${total}</span>
          </span>
          <button class="btn btn-ghost btn-sm" id="pdf-next-btn">Next ${icons.chevronRight}</button>
          <span style="width:1px;height:18px;background:var(--border-strong);margin:0 2px;"></span>
          <button class="btn btn-secondary btn-sm" id="pdf-layout-toggle" title="Toggle Continuous Scroll vs Single Page">
            ${this.pdfLayout === 'continuous' ? 'Scroll View' : 'Single Page'}
          </button>
          <button class="btn btn-ghost btn-sm" id="pdf-zoom-out" title="Zoom Out">&minus;</button>
          <span id="pdf-zoom-label" style="font-family:var(--font-mono);font-size:0.76rem;min-width:42px;text-align:center;">${Math.round(this.pdfZoom * 100)}%</span>
          <button class="btn btn-ghost btn-sm" id="pdf-zoom-in" title="Zoom In">&plus;</button>
          <button class="btn btn-secondary btn-sm" id="pdf-tint-toggle" title="Match PDF colors to reading theme">
            ${this.pdfThemeTint ? 'Theme Tint: On' : 'Original Colors'}
          </button>
          <span class="hl-divider"></span>
          <button class="btn ${this.pdfHighlightMode ? 'btn-primary' : 'btn-secondary'} btn-sm" id="pdf-hl-toggle" title="Drag on page to highlight">
            ${icons.highlighter} ${this.pdfHighlightMode ? 'Highlighting: ON' : 'Highlight'}
          </button>
          <div class="hl-swatch-group" id="pdf-hl-colors" title="Highlight color">
            <button class="hl-swatch ${this.pdfHighlightColor === 'yellow' ? 'active' : ''}" data-pdf-hl-color="yellow" style="background:#facc15;" title="Yellow"></button>
            <button class="hl-swatch ${this.pdfHighlightColor === 'emerald' ? 'active' : ''}" data-pdf-hl-color="emerald" style="background:#34d399;" title="Green"></button>
            <button class="hl-swatch ${this.pdfHighlightColor === 'sky' ? 'active' : ''}" data-pdf-hl-color="sky" style="background:#38bdf8;" title="Blue"></button>
            <button class="hl-swatch ${this.pdfHighlightColor === 'rose' ? 'active' : ''}" data-pdf-hl-color="rose" style="background:#fb7185;" title="Pink"></button>
          </div>
        </div>

        <div class="pdf-canvas-wrap" id="pdf-canvas-wrap">
          <div style="padding:48px;color:var(--text-muted);font-size:0.9rem;">Loading PDF pages...</div>
        </div>
      </main>
    `;

    bodySlot.querySelector('#pdf-prev-btn')?.addEventListener('click', () => this.stepPdfPage(-1));
    bodySlot.querySelector('#pdf-next-btn')?.addEventListener('click', () => this.stepPdfPage(1));

    const pageInput = bodySlot.querySelector('#pdf-page-input');
    pageInput?.addEventListener('change', () => {
      const val = parseInt(pageInput.value, 10);
      if (!Number.isNaN(val)) this.goToPdfPage(val);
    });

    bodySlot.querySelector('#pdf-layout-toggle')?.addEventListener('click', () => {
      this.pdfLayout = this.pdfLayout === 'continuous' ? 'single' : 'continuous';
      this._renderPdfCanvasView(bodySlot, { pdfPage: this.pdfPageNum });
    });

    bodySlot.querySelector('#pdf-zoom-out')?.addEventListener('click', () => {
      this.pdfZoom = clamp(Math.round((this.pdfZoom - 0.15) * 100) / 100, 0.6, 2.4);
      this._renderPdfPages();
    });
    bodySlot.querySelector('#pdf-zoom-in')?.addEventListener('click', () => {
      this.pdfZoom = clamp(Math.round((this.pdfZoom + 0.15) * 100) / 100, 0.6, 2.4);
      this._renderPdfPages();
    });

    bodySlot.querySelector('#pdf-tint-toggle')?.addEventListener('click', (e) => {
      this.pdfThemeTint = !this.pdfThemeTint;
      e.currentTarget.textContent = this.pdfThemeTint ? 'Theme Tint: On' : 'Original Colors';
      bodySlot.querySelectorAll('.pdf-page-stage').forEach((s) =>
        s.classList.toggle('themed', this.pdfThemeTint)
      );
    });

    const syncHighlightUi = () => {
      const btn = bodySlot.querySelector('#pdf-hl-toggle');
      if (btn) {
        btn.classList.toggle('btn-primary', this.pdfHighlightMode);
        btn.classList.toggle('btn-secondary', !this.pdfHighlightMode);
        btn.innerHTML = `${icons.highlighter} ${this.pdfHighlightMode ? 'Highlighting: ON' : 'Highlight'}`;
      }
      bodySlot.querySelectorAll('.pdf-page-stage').forEach((s) =>
        s.classList.toggle('hl-drawing', this.pdfHighlightMode)
      );
      bodySlot.querySelectorAll('[data-pdf-hl-color]').forEach((sw) =>
        sw.classList.toggle('active', sw.dataset.pdfHlColor === this.pdfHighlightColor)
      );
    };

    bodySlot.querySelector('#pdf-hl-toggle')?.addEventListener('click', () => {
      this.pdfHighlightMode = !this.pdfHighlightMode;
      syncHighlightUi();
      if (this.pdfHighlightMode) {
        this.callbacks.onToast('Highlight mode ON — drag across any line on the PDF to highlight.');
      }
    });

    bodySlot.querySelectorAll('[data-pdf-hl-color]').forEach((sw) => {
      sw.addEventListener('click', () => {
        this.pdfHighlightColor = sw.dataset.pdfHlColor;
        this.pdfHighlightMode = true;
        syncHighlightUi();
      });
    });

    try {
      if (!this.pdfDoc) {
        this.pdfjs = await loadPdfJs();
        const bytes = new Uint8Array(await this.pdfBlob.arrayBuffer());
        this.pdfDoc = await this.pdfjs.getDocument({ data: bytes, ...PDF_DOC_OPTIONS }).promise;
      }
      const totalEl = bodySlot.querySelector('#pdf-total-pages');
      if (totalEl) totalEl.textContent = String(this.pdfDoc.numPages);
      if (pageInput) pageInput.max = String(this.pdfDoc.numPages);
      await this._renderPdfPages();
    } catch (err) {
      this.callbacks.onToast(`Failed to render PDF: ${err.message}`);
    }
  }

  _updatePdfHud() {
    if (!this.pdfDoc) return;
    const input = this.container.querySelector('#pdf-page-input');
    if (input) input.value = String(this.pdfPageNum);
    const zoomLabel = this.container.querySelector('#pdf-zoom-label');
    if (zoomLabel) zoomLabel.textContent = `${Math.round(this.pdfZoom * 100)}%`;
    const sub = this.container.querySelector('#topbar-chapter-sub');
    if (sub) sub.textContent = `PDF Page ${this.pdfPageNum} of ${this.pdfDoc.numPages}`;
    this._updateTopProgressBar();
  }

  async _renderPdfPages() {
    if (!this.pdfDoc) return;
    const wrap = this.container.querySelector('#pdf-canvas-wrap');
    if (!wrap) return;

    if (this.pdfObserver) {
      this.pdfObserver.disconnect();
      this.pdfObserver = null;
    }
    this.pdfRenderedPages.clear();
    this.pdfPageNum = clamp(this.pdfPageNum, 1, this.pdfDoc.numPages);
    this._updatePdfHud();

    // Compute page placeholder dimensions from page 1 aspect ratio
    const firstPage = await this.pdfDoc.getPage(this.pdfPageNum);
    const baseVp = firstPage.getViewport({ scale: 1 });
    const isMobile = window.innerWidth <= 768;
    const maxAvail = Math.max(280, Math.min(window.innerWidth - (isMobile ? 16 : 36), 920));
    const cssWidth = Math.round(maxAvail * this.pdfZoom);
    const cssHeight = Math.round((baseVp.height / baseVp.width) * cssWidth);

    if (this.pdfLayout === 'single') {
      wrap.innerHTML = `
        <div class="pdf-page-shell" data-pdf-page="${this.pdfPageNum}">
          <div class="pdf-page-stage ${this.pdfThemeTint ? 'themed' : ''} ${this.pdfHighlightMode ? 'hl-drawing' : ''}" style="width:${cssWidth}px;min-height:${cssHeight}px;">
            <canvas></canvas>
            <div class="pdf-text-layer"></div>
            <div class="pdf-highlight-layer"></div>
          </div>
        </div>
      `;
      const shell = wrap.querySelector('.pdf-page-shell');
      this._bindPdfHighlightDrawing(shell, this.pdfPageNum);
      this._renderPdfPageHighlights(shell, this.pdfPageNum);
      await this._renderSinglePdfCanvasInto(shell, this.pdfPageNum);
      window.scrollTo({ top: 0, behavior: 'instant' });
      this.persistProgressNow();
      return;
    }

    // Continuous Vertical Scroll: create lightweight placeholders & lazy-render nearby pages
    const frag = document.createDocumentFragment();
    for (let p = 1; p <= this.pdfDoc.numPages; p++) {
      const shell = document.createElement('div');
      shell.className = 'pdf-page-shell';
      shell.dataset.pdfPage = String(p);
      shell.innerHTML = `
        <div class="pdf-page-stage ${this.pdfThemeTint ? 'themed' : ''} ${this.pdfHighlightMode ? 'hl-drawing' : ''}" style="width:${cssWidth}px;min-height:${cssHeight}px;">
          <canvas></canvas>
          <div class="pdf-text-layer"></div>
          <div class="pdf-highlight-layer"></div>
        </div>
        <div class="pdf-page-badge">Page ${p} / ${this.pdfDoc.numPages}</div>
      `;
      this._bindPdfHighlightDrawing(shell, p);
      this._renderPdfPageHighlights(shell, p);
      frag.appendChild(shell);
    }
    wrap.innerHTML = '';
    wrap.appendChild(frag);

    // Observe pages to lazy-render canvas + track current visible page
    const visibleRatios = new Map();
    this.pdfObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const p = Number(entry.target.dataset.pdfPage);
          if (entry.isIntersecting) {
            visibleRatios.set(p, entry.intersectionRatio);
            this._renderSinglePdfCanvasInto(entry.target, p);
          } else {
            visibleRatios.delete(p);
          }
        }
        // Update current page to the most visible page on screen
        let bestPage = this.pdfPageNum;
        let bestRatio = -1;
        for (const [p, ratio] of visibleRatios.entries()) {
          if (ratio > bestRatio) {
            bestRatio = ratio;
            bestPage = p;
          }
        }
        if (bestPage !== this.pdfPageNum && visibleRatios.size > 0) {
          this.pdfPageNum = bestPage;
          this._updatePdfHud();
          this._debouncedSave();
        }
      },
      { rootMargin: '500px 0px', threshold: [0, 0.25, 0.5, 0.75] }
    );

    wrap.querySelectorAll('.pdf-page-shell').forEach((el) => this.pdfObserver.observe(el));

    // Scroll to saved page if > 1
    if (this.pdfPageNum > 1) {
      const target = wrap.querySelector(`[data-pdf-page="${this.pdfPageNum}"]`);
      if (target) {
        requestAnimationFrame(() => target.scrollIntoView({ behavior: 'instant', block: 'start' }));
      }
    }
    this.persistProgressNow();
  }

  async _renderSinglePdfCanvasInto(shellEl, pageNum) {
    if (!this.pdfDoc || !shellEl || this.pdfRenderedPages.has(pageNum)) return;
    this.pdfRenderedPages.add(pageNum);

    try {
      const page = await this.pdfDoc.getPage(pageNum);
      const baseVp = page.getViewport({ scale: 1 });
      const isMobile = window.innerWidth <= 768;
      const maxAvail = Math.max(280, Math.min(window.innerWidth - (isMobile ? 16 : 36), 920));
      const cssScale = (maxAvail / baseVp.width) * this.pdfZoom;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      const cssViewport = page.getViewport({ scale: cssScale });
      const renderViewport = page.getViewport({ scale: cssScale * dpr });

      const stage = shellEl.querySelector('.pdf-page-stage');
      const canvas = shellEl.querySelector('canvas');
      const textLayerDiv = shellEl.querySelector('.pdf-text-layer');
      if (!stage || !canvas) return;

      const cssW = Math.round(cssViewport.width);
      const cssH = Math.round(cssViewport.height);
      stage.style.width = `${cssW}px`;
      stage.style.minHeight = `${cssH}px`;
      stage.style.setProperty('--scale-factor', String(cssScale));

      canvas.width = Math.round(renderViewport.width);
      canvas.height = Math.round(renderViewport.height);
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;

      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvasContext: ctx, viewport: renderViewport }).promise;

      // Render selectable PDF.js TextLayer only when the PDF has a clean Unicode text layer
      if (textLayerDiv && this.pdfjs?.TextLayer && this.book.hasGarbledTextLayer !== true) {
        textLayerDiv.innerHTML = '';
        textLayerDiv.style.width = `${cssW}px`;
        textLayerDiv.style.height = `${cssH}px`;
        const textContent = await page.getTextContent();
        const textLayer = new this.pdfjs.TextLayer({
          textContentSource: textContent,
          container: textLayerDiv,
          viewport: cssViewport,
        });
        await textLayer.render();
      }
    } catch (err) {
      if (err?.name !== 'RenderingCancelledException') {
        this.pdfRenderedPages.delete(pageNum);
      }
    }
  }

  _bindPdfHighlightDrawing(shellEl, pageNum) {
    const layer = shellEl.querySelector('.pdf-highlight-layer');
    if (!layer) return;

    let drawing = false;
    let startX = 0;
    let startY = 0;
    let draftEl = null;

    layer.addEventListener('pointerdown', (e) => {
      if (!this.pdfHighlightMode) return;
      if (e.target.closest('.pdf-hl-box')) return;
      e.preventDefault();
      layer.setPointerCapture?.(e.pointerId);

      const bounds = layer.getBoundingClientRect();
      startX = clamp((e.clientX - bounds.left) / bounds.width, 0, 1);
      startY = clamp((e.clientY - bounds.top) / bounds.height, 0, 1);
      drawing = true;

      draftEl = document.createElement('div');
      draftEl.className = 'pdf-hl-draft';
      draftEl.dataset.color = this.pdfHighlightColor;
      draftEl.style.left = `${startX * 100}%`;
      draftEl.style.top = `${startY * 100}%`;
      draftEl.style.width = '0%';
      draftEl.style.height = '0%';
      layer.appendChild(draftEl);
    });

    layer.addEventListener('pointermove', (e) => {
      if (!drawing || !draftEl) return;
      const bounds = layer.getBoundingClientRect();
      const curX = clamp((e.clientX - bounds.left) / bounds.width, 0, 1);
      const curY = clamp((e.clientY - bounds.top) / bounds.height, 0, 1);
      const x = Math.min(startX, curX);
      const y = Math.min(startY, curY);
      const w = Math.abs(curX - startX);
      const h = Math.max(0.018, Math.abs(curY - startY));

      draftEl.style.left = `${x * 100}%`;
      draftEl.style.top = `${y * 100}%`;
      draftEl.style.width = `${w * 100}%`;
      draftEl.style.height = `${h * 100}%`;
    });

    const finish = async (e) => {
      if (!drawing || !draftEl) return;
      drawing = false;
      const bounds = layer.getBoundingClientRect();
      const curX = clamp((e.clientX - bounds.left) / bounds.width, 0, 1);
      const curY = clamp((e.clientY - bounds.top) / bounds.height, 0, 1);
      const x = Math.min(startX, curX);
      const y = Math.min(startY, curY);
      const w = Math.abs(curX - startX);
      const h = Math.max(0.022, Math.abs(curY - startY));

      draftEl.remove();
      draftEl = null;

      if (w < 0.015) return; // ignore accidental tiny clicks

      await this._saveHighlight({
        quote: '',
        note: `Highlight on Page ${pageNum}`,
        tag: 'Highlight',
        color: this.pdfHighlightColor,
        pdfPage: pageNum,
        pdfRect: { x, y, w, h },
      });
    };

    layer.addEventListener('pointerup', finish);
    layer.addEventListener('pointercancel', () => {
      drawing = false;
      draftEl?.remove();
      draftEl = null;
    });
  }

  _renderPdfPageHighlights(shellEl, pageNum) {
    const layer = shellEl?.querySelector('.pdf-highlight-layer');
    if (!layer) return;

    layer.querySelectorAll('.pdf-hl-box').forEach((el) => el.remove());

    const pageNotes = this.notes.filter((n) => n.pdfPage === pageNum && n.pdfRect);
    for (const note of pageNotes) {
      const box = document.createElement('div');
      box.className = 'pdf-hl-box';
      box.dataset.color = note.color || 'yellow';
      box.dataset.noteId = note.id;
      box.style.left = `${note.pdfRect.x * 100}%`;
      box.style.top = `${note.pdfRect.y * 100}%`;
      box.style.width = `${note.pdfRect.w * 100}%`;
      box.style.height = `${note.pdfRect.h * 100}%`;
      if (note.note) box.title = note.note;

      const rm = document.createElement('button');
      rm.className = 'pdf-hl-remove';
      rm.type = 'button';
      rm.title = 'Remove highlight';
      rm.textContent = '×';
      rm.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks.onDeleteNote(note.id);
      });
      box.appendChild(rm);

      box.addEventListener('click', (e) => {
        if (e.target === rm) return;
        this._openDrawer('notes');
      });

      layer.appendChild(box);
    }
  }

  _refreshAllPdfHighlights() {
    this.container.querySelectorAll('.pdf-page-shell').forEach((shell) => {
      const p = Number(shell.dataset.pdfPage);
      if (p) this._renderPdfPageHighlights(shell, p);
    });
  }

  goToPdfPage(pageNum) {
    if (!this.pdfDoc) return;
    this.pdfPageNum = clamp(pageNum, 1, this.pdfDoc.numPages);
    this._updatePdfHud();
    if (this.pdfLayout === 'single') {
      this._renderPdfPages();
    } else {
      const target = this.container.querySelector(`[data-pdf-page="${this.pdfPageNum}"]`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      this.persistProgressNow();
    }
  }

  stepPdfPage(delta) {
    if (!this.pdfDoc) return;
    const target = this.pdfPageNum + delta;
    if (target < 1) {
      this.callbacks.onToast('You are on the first PDF page.');
      return;
    }
    if (target > this.pdfDoc.numPages) {
      this.callbacks.onToast('Reached the last PDF page.');
      return;
    }
    this.goToPdfPage(target);
  }

  goToPage(index, shouldSave = true) {
    this.pageIndex = clamp(index, 0, Math.max(0, this.totalPages - 1));
    this._applyPageTransform(true);
    this._updateTopProgressBar();
    if (shouldSave) this._debouncedSave();
  }

  stepPage(delta) {
    const nextIdx = this.pageIndex + delta;
    if (nextIdx >= 0 && nextIdx < this.totalPages) {
      this.goToPage(nextIdx, true);
      return;
    }
    if (delta > 0 && this.chapterIndex < this.book.chapters.length - 1) {
      this.goToChapter(this.chapterIndex + 1);
    } else if (delta < 0 && this.chapterIndex > 0) {
      this.goToChapter(this.chapterIndex - 1, { goToLastPage: true });
    } else {
      this.callbacks.onToast(delta > 0 ? 'Reached the end of this book.' : 'You are at the first page.');
    }
  }

  goToChapter(index, { goToLastPage = false } = {}) {
    const clamped = clamp(index, 0, this.book.chapters.length - 1);
    this.chapterIndex = clamped;
    this.pageIndex = 0;

    // If reading in Original PDF mode and the book has outline/page-range chapters, jump to that PDF page
    if (this.settings.readingMode === 'pdf' && this.pdfDoc) {
      const ch = this.book.chapters[clamped];
      const outlineMatch = (this.book.pdfOutline || []).find((o) => o.title === ch?.title);
      if (outlineMatch) {
        this.goToPdfPage(outlineMatch.pageIndex + 1);
        return;
      }
      const pageRangeMatch = ch?.title?.match(/Pages?\s+(\d+)/i);
      if (pageRangeMatch) {
        this.goToPdfPage(Number(pageRangeMatch[1]));
        return;
      }
    }

    this._renderChapter({ restoreProgress: null, showResumeBanner: false, goToLastPage });
  }

  // ---- Progress Tracking ----
  _getCurrentRatio() {
    if (this.settings.readingMode === 'pdf' && this.pdfDoc) {
      return this.pdfDoc.numPages <= 1 ? 1 : (this.pdfPageNum - 1) / (this.pdfDoc.numPages - 1);
    }
    if (this.settings.readingMode === 'paginated') {
      return this.totalPages <= 1 ? 1 : this.pageIndex / (this.totalPages - 1);
    }
    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    if (maxScroll <= 10) return 1;
    return clamp(window.scrollY / maxScroll, 0, 1);
  }

  _computeOverallProgress(chapterRatio) {
    if (this.settings.readingMode === 'pdf' && this.pdfDoc) {
      const pct = (this.pdfPageNum / Math.max(1, this.pdfDoc.numPages)) * 100;
      return clamp(Math.round(pct * 10) / 10, 0, 100);
    }
    const totalChapters = Math.max(1, this.book.chapters.length);
    const overall = ((this.chapterIndex + chapterRatio) / totalChapters) * 100;
    return clamp(Math.round(overall * 10) / 10, 0, 100);
  }

  _updateTopProgressBar() {
    const fill = this.container.querySelector('#reader-top-progress');
    if (!fill) return;
    const ratio = this._getCurrentRatio();
    fill.style.width = `${Math.round(ratio * 100)}%`;
  }

  _handleScroll() {
    if (this.settings.readingMode !== 'scroll') return;
    this._updateTopProgressBar();
    this._debouncedSave();
  }

  persistProgressNow() {
    if (!this.book) return;
    const ratio = this._getCurrentRatio();
    const overallProgress = this._computeOverallProgress(ratio);
    this.callbacks.onSaveProgress({
      bookId: this.book.id,
      chapterIndex: this.chapterIndex,
      scrollRatio: ratio,
      scrollTop: Math.round(window.scrollY || 0),
      pageIndex: this.pageIndex,
      totalPages: this.totalPages,
      pdfPage: this.pdfPageNum,
      overallProgress,
      lastReadAt: Date.now(),
    });
  }

  // ---- Drawers, Settings & Focus Mode ----
  _handleSettingsChange(nextSettings) {
    const prevMode = this.settings.readingMode;
    const prevDir = this.settings.textDir;
    const ratioBefore = this._getCurrentRatio();

    this.settings = nextSettings;
    this.callbacks.onUpdateSettings(nextSettings);

    // Sync topbar mode pills & mobile dock label
    this.container.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === nextSettings.readingMode);
    });
    const dockModeLabel = this.container.querySelector('#dock-mode-label');
    if (dockModeLabel) {
      dockModeLabel.textContent =
        nextSettings.readingMode === 'pdf'
          ? 'PDF'
          : nextSettings.readingMode === 'paginated'
            ? 'Pages'
            : 'Scroll';
    }

    if (prevMode !== nextSettings.readingMode || prevDir !== nextSettings.textDir) {
      this._renderChapter({
        restoreProgress: {
          chapterIndex: this.chapterIndex,
          scrollRatio: ratioBefore,
          pageIndex: 0,
        },
      });
    } else if (nextSettings.readingMode === 'paginated') {
      requestAnimationFrame(() => this._recalculatePagination(true));
    }
  }

  toggleDistractionFree(forceState) {
    this.distractionFree = typeof forceState === 'boolean' ? forceState : !this.distractionFree;
    const shell = this.container.querySelector('#reader-shell');
    shell?.classList.toggle('distraction-free', this.distractionFree);

    const btn = this.container.querySelector('#btn-toggle-focus');
    if (btn) btn.innerHTML = this.distractionFree ? icons.minimize : icons.maximize;

    if (this.distractionFree) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }

    if (this.settings.readingMode === 'paginated') {
      setTimeout(() => this._recalculatePagination(true), 240);
    }
  }

  _closeDrawer() {
    this.activeDrawer = null;
    if (this.drawerMount) this.drawerMount.innerHTML = '';
  }

  _openDrawer(type) {
    if (!this.drawerMount) return;
    if (this.activeDrawer === type && type !== 'notes' && type !== 'toc') {
      this._closeDrawer();
      return;
    }
    this.activeDrawer = type;
    this.drawerMount.innerHTML = '';

    let el = null;
    if (type === 'toc') {
      el = renderTocDrawer({
        book: this.book,
        currentChapterIndex: this.chapterIndex,
        onSelectChapter: (idx) => this.goToChapter(idx),
        onAddChapter: () => this.callbacks.onAddChapterToCurrentBook(this.book.id),
        onClose: () => this._closeDrawer(),
      });
    } else if (type === 'notes') {
      el = renderNotesDrawer({
        book: this.book,
        notes: this.notes,
        currentChapterIndex: this.chapterIndex,
        currentPdfPage: this.settings.readingMode === 'pdf' ? this.pdfPageNum : null,
        onJumpToNote: (note) => {
          if (note.pdfPage && this.pdfBlob) {
            if (this.settings.readingMode !== 'pdf') {
              this._handleSettingsChange({ ...this.settings, readingMode: 'pdf' });
              setTimeout(() => this.goToPdfPage(note.pdfPage), 250);
            } else {
              this.goToPdfPage(note.pdfPage);
            }
          } else {
            this.goToChapter(note.chapterIndex || 0);
          }
        },
        onDeleteNote: async (noteId) => {
          await this.callbacks.onDeleteNote(noteId);
        },
        onAddQuickBookmark: async () => {
          if (this.settings.readingMode === 'pdf') {
            await this._saveHighlight({
              quote: '',
              note: `Bookmark at PDF Page ${this.pdfPageNum}`,
              tag: 'Bookmark',
              color: 'yellow',
              pdfPage: this.pdfPageNum,
            });
            return;
          }
          const ch = this.book.chapters[this.chapterIndex];
          const pct = Math.round(this._getCurrentRatio() * 100);
          await this._saveHighlight({
            quote: '',
            note: `Bookmark at ${ch?.title || 'Chapter'} (${pct}%)`,
            tag: 'Bookmark',
            color: 'yellow',
          });
        },
        onClose: () => this._closeDrawer(),
      });
    } else if (type === 'search') {
      el = renderSearchDrawer({
        book: this.book,
        onJumpToMatch: (hit) => {
          if (this.settings.readingMode === 'pdf') {
            this._handleSettingsChange({ ...this.settings, readingMode: 'scroll' });
          }
          this.goToChapter(hit.chapterIndex);
          // Scroll smoothly to the matching passage after chapter renders
          setTimeout(() => {
            const article = this.container.querySelector('#reader-article');
            if (!article) return;
            const needle = (hit.matchText || '').toLowerCase();
            const blocks = article.querySelectorAll('p, h2, h3, h4, li, blockquote, pre');
            for (const b of blocks) {
              if (b.textContent.toLowerCase().includes(needle)) {
                b.scrollIntoView({ behavior: 'smooth', block: 'center' });
                b.style.transition = 'background-color 300ms ease';
                b.style.backgroundColor = 'var(--highlight-yellow)';
                setTimeout(() => { b.style.backgroundColor = ''; }, 2200);
                break;
              }
            }
          }, 120);
        },
        onClose: () => this._closeDrawer(),
      });
    } else if (type === 'appearance') {
      el = renderAppearanceDrawer({
        settings: this.settings,
        hasPdfView: Boolean(this.pdfBlob),
        onUpdateSettings: (next) => this._handleSettingsChange(next),
        onClose: () => this._closeDrawer(),
      });
    }

    if (el) this.drawerMount.appendChild(el);
  }

  // ---- Hands-Free Auto-Scroll ----
  toggleAutoScroll() {
    if (this.settings.readingMode === 'paginated') {
      this.callbacks.onToast('Auto-Scroll works in Scroll and Continuous PDF modes.');
      return;
    }
    if (this.autoScrollActive) {
      this.stopAutoScroll();
      return;
    }
    this.autoScrollActive = true;
    this.autoScrollPaused = false;
    this.autoScrollLastTs = performance.now();
    this._renderAutoScrollPill();
    this._syncAutoScrollBtn();

    const step = (ts) => {
      if (!this.autoScrollActive) return;
      const dt = Math.min(64, Math.max(0, ts - this.autoScrollLastTs));
      this.autoScrollLastTs = ts;
      if (!this.autoScrollPaused) {
        const pxPerSec = 36 * this.autoScrollSpeed;
        window.scrollBy(0, (pxPerSec * dt) / 1000);
      }
      this.autoScrollRaf = requestAnimationFrame(step);
    };
    this.autoScrollRaf = requestAnimationFrame(step);
  }

  stopAutoScroll() {
    this.autoScrollActive = false;
    this.autoScrollPaused = false;
    if (this.autoScrollRaf) {
      cancelAnimationFrame(this.autoScrollRaf);
      this.autoScrollRaf = null;
    }
    const slot = this.container.querySelector('#autoscroll-slot');
    if (slot) slot.innerHTML = '';
    this._syncAutoScrollBtn();
  }

  _syncAutoScrollBtn() {
    const btn = this.container.querySelector('#btn-autoscroll');
    if (!btn) return;
    btn.classList.toggle('active', this.autoScrollActive);
    btn.innerHTML = this.autoScrollActive ? icons.pause : icons.play;
  }

  _renderAutoScrollPill() {
    const slot = this.container.querySelector('#autoscroll-slot');
    if (!slot) return;
    slot.innerHTML = `
      <div class="autoscroll-pill" role="region" aria-label="Auto-scroll controls">
        <button class="icon-btn" style="width:28px;height:28px;" id="as-pause" title="Pause / Resume">
          ${this.autoScrollPaused ? icons.play : icons.pause}
        </button>
        <input type="range" id="as-speed" min="0.4" max="3.0" step="0.1" value="${this.autoScrollSpeed}" aria-label="Auto-scroll speed" />
        <span id="as-speed-val" style="font-family:var(--font-mono);min-width:34px;">${this.autoScrollSpeed.toFixed(1)}x</span>
        <button class="icon-btn" style="width:26px;height:26px;" id="as-stop" title="Stop Auto-Scroll">${icons.close}</button>
      </div>
    `;
    slot.querySelector('#as-pause')?.addEventListener('click', () => {
      this.autoScrollPaused = !this.autoScrollPaused;
      this.autoScrollLastTs = performance.now();
      this._renderAutoScrollPill();
    });
    slot.querySelector('#as-speed')?.addEventListener('input', (e) => {
      this.autoScrollSpeed = Number(e.target.value);
      const v = slot.querySelector('#as-speed-val');
      if (v) v.textContent = `${this.autoScrollSpeed.toFixed(1)}x`;
    });
    slot.querySelector('#as-stop')?.addEventListener('click', () => this.stopAutoScroll());
  }

  async _saveHighlight({ quote, note, tag, color, pdfPage = null, pdfRect = null }) {
    const record = {
      id: generateId('note'),
      bookId: this.book.id,
      chapterIndex: this.chapterIndex,
      quote,
      note,
      tag,
      color: color || 'yellow',
      pdfPage,
      pdfRect,
      createdAt: Date.now(),
    };
    await this.callbacks.onSaveNote(record);
    this.callbacks.onToast(tag === 'Highlight' ? 'Highlighted!' : 'Saved to book notes.');
  }

  // ---- Keyboard Shortcuts ----
  _handleKeyDown(e) {
    const tag = e.target?.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) {
      return;
    }

    if (e.key === 'Escape') {
      if (this.modalRoot.innerHTML.trim()) {
        this.modalRoot.innerHTML = '';
        return;
      }
      if (this.selectionHelper.drawerEl) {
        this.selectionHelper.closeTranslationDrawer();
        return;
      }
      if (this.activeDrawer) {
        this._closeDrawer();
        return;
      }
      if (this.distractionFree) {
        this.toggleDistractionFree(false);
        return;
      }
      return;
    }

    if (this.activeDrawer || this.selectionHelper.drawerEl || this.modalRoot.innerHTML.trim()) {
      return;
    }

    if (e.key === '/') {
      e.preventDefault();
      this._openDrawer('search');
    } else if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      this.toggleDistractionFree();
    } else if (e.key === 't' || e.key === 'T') {
      e.preventDefault();
      this._openDrawer('toc');
    } else if (e.key === 'n' || e.key === 'N') {
      e.preventDefault();
      this._openDrawer('notes');
    } else if (e.key === 'a' || e.key === 'A') {
      e.preventDefault();
      this._openDrawer('appearance');
    } else if (e.key === '[') {
      if (this.chapterIndex > 0) this.goToChapter(this.chapterIndex - 1);
    } else if (e.key === ']') {
      if (this.chapterIndex < this.book.chapters.length - 1) this.goToChapter(this.chapterIndex + 1);
    } else if (this.settings.readingMode === 'pdf' && this.pdfDoc) {
      if (e.key === 'ArrowRight' || (e.key === ' ' && !e.shiftKey)) {
        e.preventDefault();
        this.stepPdfPage(1);
      } else if (e.key === 'ArrowLeft' || (e.key === ' ' && e.shiftKey)) {
        e.preventDefault();
        this.stepPdfPage(-1);
      }
    } else if (this.settings.readingMode === 'paginated') {
      if (e.key === 'ArrowRight' || (e.key === ' ' && !e.shiftKey)) {
        e.preventDefault();
        this.stepPage(1);
      } else if (e.key === 'ArrowLeft' || (e.key === ' ' && e.shiftKey)) {
        e.preventDefault();
        this.stepPage(-1);
      }
    } else {
      // Scroll mode helpers
      if (e.key === ' ') {
        e.preventDefault();
        const delta = Math.round(window.innerHeight * 0.82) * (e.shiftKey ? -1 : 1);
        window.scrollBy({ top: delta, behavior: 'smooth' });
      } else if (e.key === 'ArrowRight' && (e.altKey || e.ctrlKey)) {
        if (this.chapterIndex < this.book.chapters.length - 1) this.goToChapter(this.chapterIndex + 1);
      } else if (e.key === 'ArrowLeft' && (e.altKey || e.ctrlKey)) {
        if (this.chapterIndex > 0) this.goToChapter(this.chapterIndex - 1);
      }
    }
  }
}
