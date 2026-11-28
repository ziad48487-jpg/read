// Reader Side Drawers: Chapters TOC, Personal Notes/Bookmarks, Appearance & Typography
import { icons } from './icons.js';
import { escapeHtml } from '../utils/dom.js';
import { formatRelativeTime } from '../utils/helpers.js';

const THEMES = [
  { id: 'pure-dark', label: 'Pure Dark', bg: '#070709', fg: '#ececf0' },
  { id: 'warm-dark', label: 'Warm Charcoal', bg: '#1a1816', fg: '#e8e2d8' },
  { id: 'sepia', label: 'Sepia Paper', bg: '#f4ecd8', fg: '#372b1f' },
  { id: 'soft-light', label: 'Soft Light', bg: '#f8fafc', fg: '#18212f' },
];

export function renderTocDrawer({
  book,
  currentChapterIndex,
  onSelectChapter,
  onAddChapter,
  onClose,
}) {
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="drawer-backdrop" data-close-drawer></div>
    <aside class="drawer-panel left" role="dialog" aria-label="Chapters">
      <div class="drawer-header">
        <h3>${icons.list} Chapters (${book.chapters.length})</h3>
        <div style="display:flex;gap:4px;">
          <button class="btn btn-secondary btn-sm" id="toc-add-ch">${icons.plus} Add</button>
          <button class="icon-btn" data-close-drawer aria-label="Close">${icons.close}</button>
        </div>
      </div>
      <div class="drawer-body">
        <div class="toc-list">
          ${book.chapters
            .map(
              (ch, idx) => `
            <button class="toc-item ${idx === currentChapterIndex ? 'active' : ''}" data-ch-idx="${idx}">
              <span style="display:flex;align-items:center;gap:8px;min-width:0;">
                <span class="toc-index">${idx + 1}.</span>
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(ch.title)}</span>
              </span>
              ${idx === currentChapterIndex ? '<span class="tag">Reading</span>' : ''}
            </button>`
            )
            .join('')}
        </div>
      </div>
    </aside>
  `;

  wrap.querySelectorAll('[data-close-drawer]').forEach((el) => el.addEventListener('click', onClose));
  wrap.querySelector('#toc-add-ch')?.addEventListener('click', () => {
    onClose();
    onAddChapter();
  });
  wrap.querySelectorAll('[data-ch-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      onSelectChapter(Number(btn.dataset.chIdx));
      onClose();
    });
  });

  // Auto-scroll active chapter into view
  requestAnimationFrame(() => {
    wrap.querySelector('.toc-item.active')?.scrollIntoView({ block: 'center' });
  });

  return wrap;
}

export function renderNotesDrawer({
  book,
  notes,
  currentChapterIndex,
  currentPdfPage = null,
  onJumpToNote,
  onDeleteNote,
  onAddQuickBookmark,
  onClose,
}) {
  let scope = 'all'; // all | chapter

  const wrap = document.createElement('div');

  const draw = () => {
    const filtered =
      scope === 'chapter'
        ? notes.filter((n) =>
            currentPdfPage ? n.pdfPage === currentPdfPage : n.chapterIndex === currentChapterIndex
          )
        : notes;

    const colorHex = {
      yellow: '#facc15',
      amber: '#d99b52',
      emerald: '#34d399',
      sky: '#38bdf8',
      rose: '#fb7185',
    };

    wrap.innerHTML = `
      <div class="drawer-backdrop" data-close-drawer></div>
      <aside class="drawer-panel right" role="dialog" aria-label="Notes and Bookmarks">
        <div class="drawer-header">
          <h3>${icons.bookmark} Notes &amp; Highlights (${notes.length})</h3>
          <div style="display:flex;align-items:center;gap:4px;">
            ${
              notes.length > 0
                ? `<button class="btn btn-secondary btn-sm" id="export-notes-md" title="Export notes as Markdown">${icons.download} .md</button>`
                : ''
            }
            <button class="icon-btn" data-close-drawer aria-label="Close">${icons.close}</button>
          </div>
        </div>
        <div class="drawer-body">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:14px;">
            <div class="tabs" style="margin-bottom:0;flex:1;">
              <button class="tab-btn ${scope === 'all' ? 'active' : ''}" data-scope="all">All (${notes.length})</button>
              <button class="tab-btn ${scope === 'chapter' ? 'active' : ''}" data-scope="chapter">${currentPdfPage ? 'This Page' : 'This Ch.'}</button>
            </div>
            <button class="btn btn-secondary btn-sm" id="quick-bookmark-btn" title="Bookmark current position">
              ${icons.plus} Mark
            </button>
          </div>

          ${
            filtered.length === 0
              ? `<div style="text-align:center;padding:36px 12px;color:var(--text-muted);font-size:0.86rem;">
                  No highlights or bookmarks yet.<br/>Select text (or enable the Yellow Highlighter in PDF mode) to save highlights.
                </div>`
              : filtered
                  .map((note) => {
                    const accentBar = colorHex[note.color] || 'var(--accent)';
                    const locLabel = note.pdfPage
                      ? `PDF Page ${note.pdfPage}`
                      : `Ch. ${(note.chapterIndex || 0) + 1}`;
                    return `
                      <div class="note-card" style="border-inline-start:3px solid ${accentBar};">
                        ${
                          note.quote
                            ? `<div class="note-quote" style="border-left-color:${accentBar};">${escapeHtml(note.quote)}</div>`
                            : ''
                        }
                        ${
                          note.note
                            ? `<div class="note-comment">${escapeHtml(note.note)}</div>`
                            : ''
                        }
                        <div class="note-meta">
                          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                            ${note.tag ? `<span class="tag tag-muted">${escapeHtml(note.tag)}</span>` : ''}
                            <span>${locLabel} &middot; ${formatRelativeTime(note.createdAt)}</span>
                          </div>
                          <div style="display:flex;gap:4px;">
                            <button class="btn btn-ghost btn-sm" data-jump-id="${escapeHtml(note.id)}">Jump</button>
                            <button class="icon-btn" style="width:28px;height:28px;" data-del-note="${escapeHtml(note.id)}" title="Delete">${icons.trash}</button>
                          </div>
                        </div>
                      </div>
                    `;
                  })
                  .join('')
          }
        </div>
      </aside>
    `;

    wrap.querySelectorAll('[data-close-drawer]').forEach((el) => el.addEventListener('click', onClose));
    wrap.querySelectorAll('[data-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        scope = btn.dataset.scope;
        draw();
      });
    });
    wrap.querySelector('#quick-bookmark-btn')?.addEventListener('click', async () => {
      await onAddQuickBookmark();
    });
    wrap.querySelector('#export-notes-md')?.addEventListener('click', () => {
      const lines = [
        `# ${book.title} — Notes & Highlights`,
        book.author ? `*Author: ${book.author}*` : '',
        '',
      ];
      for (const n of notes) {
        const loc = n.pdfPage ? `PDF Page ${n.pdfPage}` : `Chapter ${(n.chapterIndex || 0) + 1}`;
        lines.push(`## ${n.tag || 'Note'} (${loc})`);
        if (n.quote) lines.push(`> ${n.quote}`);
        if (n.note) lines.push('', n.note);
        lines.push('');
      }
      const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${book.title.replace(/[^\w\u0600-\u06FF-]+/g, '_').slice(0, 40)}-notes.md`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });
    wrap.querySelectorAll('[data-jump-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = notes.find((n) => n.id === btn.dataset.jumpId);
        if (target) onJumpToNote(target);
        onClose();
      });
    });
    wrap.querySelectorAll('[data-del-note]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await onDeleteNote(btn.dataset.delNote);
      });
    });
  };

  draw();
  return wrap;
}

export function renderAppearanceDrawer({ settings, hasPdfView = false, onUpdateSettings, onClose }) {
  const wrap = document.createElement('div');

  const draw = () => {
    wrap.innerHTML = `
      <div class="drawer-backdrop" data-close-drawer></div>
      <aside class="drawer-panel right" role="dialog" aria-label="Appearance and Typography">
        <div class="drawer-header">
          <h3>${icons.type} Reading Appearance</h3>
          <button class="icon-btn" data-close-drawer aria-label="Close">${icons.close}</button>
        </div>
        <div class="drawer-body">
          <div class="control-section">
            <div class="control-label"><span>Reading Mode</span></div>
            <div class="segmented ${hasPdfView ? '' : 'two-col'}">
              <button class="seg-btn ${settings.readingMode === 'scroll' ? 'active' : ''}" data-set="readingMode" data-val="scroll">
                Scroll
              </button>
              <button class="seg-btn ${settings.readingMode === 'paginated' ? 'active' : ''}" data-set="readingMode" data-val="paginated">
                Pages
              </button>
              ${
                hasPdfView
                  ? `<button class="seg-btn ${settings.readingMode === 'pdf' ? 'active' : ''}" data-set="readingMode" data-val="pdf">Original PDF</button>`
                  : ''
              }
            </div>
          </div>

          <div class="control-section">
            <div class="control-label"><span>Background Theme</span></div>
            <div class="theme-grid">
              ${THEMES.map(
                (t) => `
                <button class="theme-swatch ${settings.theme === t.id ? 'active' : ''}" data-set="theme" data-val="${t.id}">
                  <span class="swatch-dot" style="background:${t.bg};box-shadow:inset 0 0 0 4px ${t.fg}22;"></span>
                  <span>${t.label}</span>
                </button>`
              ).join('')}
            </div>
          </div>

          <div class="control-section">
            <div class="control-label"><span>Font Family</span></div>
            <div class="segmented">
              <button class="seg-btn ${settings.fontFamily === 'serif' ? 'active' : ''}" style="font-family:var(--font-serif);" data-set="fontFamily" data-val="serif">Serif</button>
              <button class="seg-btn ${settings.fontFamily === 'sans' ? 'active' : ''}" style="font-family:var(--font-sans);" data-set="fontFamily" data-val="sans">Sans</button>
              <button class="seg-btn ${settings.fontFamily === 'mono' ? 'active' : ''}" style="font-family:var(--font-mono);" data-set="fontFamily" data-val="mono">Mono</button>
            </div>
          </div>

          <div class="control-section">
            <div class="control-label">
              <span>Font Size</span>
              <span class="control-value" id="val-fontSize">${settings.fontSize}px</span>
            </div>
            <input type="range" class="range-slider" min="14" max="28" step="1" value="${settings.fontSize}" data-range="fontSize" />
          </div>

          <div class="control-section">
            <div class="control-label">
              <span>Line Height</span>
              <span class="control-value" id="val-lineHeight">${settings.lineHeight.toFixed(2)}</span>
            </div>
            <input type="range" class="range-slider" min="1.35" max="2.25" step="0.05" value="${settings.lineHeight}" data-range="lineHeight" />
          </div>

          <div class="control-section">
            <div class="control-label">
              <span>Column Max Width</span>
              <span class="control-value" id="val-maxWidth">${settings.maxWidth}px</span>
            </div>
            <input type="range" class="range-slider" min="540" max="1060" step="20" value="${settings.maxWidth}" data-range="maxWidth" />
          </div>

          <div class="control-section">
            <div class="control-label">
              <span>Horizontal Padding</span>
              <span class="control-value" id="val-paddingX">${settings.paddingX}px</span>
            </div>
            <input type="range" class="range-slider" min="14" max="72" step="2" value="${settings.paddingX}" data-range="paddingX" />
          </div>

          <div class="control-section">
            <div class="control-label"><span>Text Alignment &amp; Direction</span></div>
            <div class="segmented two-col" style="margin-bottom:8px;">
              <button class="seg-btn ${settings.textAlign === 'start' || settings.textAlign === 'left' ? 'active' : ''}" data-set="textAlign" data-val="start">Natural</button>
              <button class="seg-btn ${settings.textAlign === 'justify' ? 'active' : ''}" data-set="textAlign" data-val="justify">Justified</button>
            </div>
            <div class="segmented">
              <button class="seg-btn ${settings.textDir === 'auto' ? 'active' : ''}" data-set="textDir" data-val="auto">Auto</button>
              <button class="seg-btn ${settings.textDir === 'ltr' ? 'active' : ''}" data-set="textDir" data-val="ltr">LTR</button>
              <button class="seg-btn ${settings.textDir === 'rtl' ? 'active' : ''}" data-set="textDir" data-val="rtl">RTL</button>
            </div>
          </div>

          <div class="control-section" style="padding-top:14px;border-top:1px solid var(--border-subtle);margin-bottom:0;">
            <div class="control-label"><span>Keyboard Shortcuts</span></div>
            <div class="shortcut-grid">
              <span>Search Inside Book</span><span><kbd class="kbd">/</kbd></span>
              <span>Next / Prev Page or Scroll</span><span><kbd class="kbd">&larr;</kbd> <kbd class="kbd">&rarr;</kbd> <kbd class="kbd">Space</kbd></span>
              <span>Prev / Next Chapter</span><span><kbd class="kbd">[</kbd> <kbd class="kbd">]</kbd></span>
              <span>Distraction-Free Mode</span><span><kbd class="kbd">F</kbd></span>
              <span>Chapters / Notes / Style</span><span><kbd class="kbd">T</kbd> <kbd class="kbd">N</kbd> <kbd class="kbd">A</kbd></span>
              <span>Close Panels</span><span><kbd class="kbd">Esc</kbd></span>
            </div>
          </div>
        </div>
      </aside>
    `;

    wrap.querySelectorAll('[data-close-drawer]').forEach((el) => el.addEventListener('click', onClose));

    wrap.querySelectorAll('[data-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.set;
        const val = btn.dataset.val;
        settings = { ...settings, [key]: val };
        onUpdateSettings(settings);
        draw();
      });
    });

    wrap.querySelectorAll('[data-range]').forEach((input) => {
      input.addEventListener('input', () => {
        const key = input.dataset.range;
        const num = Number(input.value);
        settings = { ...settings, [key]: num };
        const label = wrap.querySelector(`#val-${key}`);
        if (label) {
          label.textContent = key === 'lineHeight' ? num.toFixed(2) : `${num}px`;
        }
        onUpdateSettings(settings);
      });
    });
  };

  draw();
  return wrap;
}

export function renderSearchDrawer({ book, onJumpToMatch, onClose }) {
  const wrap = document.createElement('div');
  let query = '';

  const findMatches = (q) => {
    const clean = q.trim().toLowerCase();
    if (clean.length < 2) return [];
    const results = [];
    for (let chIdx = 0; chIdx < book.chapters.length; chIdx++) {
      const ch = book.chapters[chIdx];
      const text = ch.content || '';
      const lower = text.toLowerCase();
      let pos = 0;
      let countInCh = 0;
      while ((pos = lower.indexOf(clean, pos)) !== -1 && countInCh < 8 && results.length < 60) {
        const start = Math.max(0, pos - 48);
        const end = Math.min(text.length, pos + clean.length + 72);
        const before = escapeHtml(text.slice(start, pos));
        const match = escapeHtml(text.slice(pos, pos + clean.length));
        const after = escapeHtml(text.slice(pos + clean.length, end));
        results.push({
          chapterIndex: chIdx,
          chapterTitle: ch.title,
          matchText: text.slice(pos, pos + clean.length),
          snippetHtml: `${start > 0 ? '…' : ''}${before}<mark>${match}</mark>${after}${end < text.length ? '…' : ''}`,
        });
        pos += clean.length;
        countInCh++;
      }
    }
    return results;
  };

  wrap.innerHTML = `
    <div class="drawer-backdrop" data-close-drawer></div>
    <aside class="drawer-panel right" role="dialog" aria-label="Search inside book">
      <div class="drawer-header">
        <h3>${icons.search} Search Inside Book</h3>
        <button class="icon-btn" data-close-drawer aria-label="Close">${icons.close}</button>
      </div>
      <div class="drawer-body">
        <div class="field" style="margin-bottom:12px;">
          <input type="search" class="input" id="inbook-search-input" placeholder="Search names, terms, passages across all chapters..." autofocus />
        </div>
        <div id="inbook-search-results" style="font-size:0.84rem;color:var(--text-muted);">
          Type at least 2 characters to search across ${book.chapters.length} chapter${book.chapters.length === 1 ? '' : 's'}.
        </div>
      </div>
    </aside>
  `;

  wrap.querySelectorAll('[data-close-drawer]').forEach((el) => el.addEventListener('click', onClose));

  const input = wrap.querySelector('#inbook-search-input');
  const resultsBox = wrap.querySelector('#inbook-search-results');

  const updateResults = () => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      resultsBox.innerHTML = `Type at least 2 characters to search across ${book.chapters.length} chapter${book.chapters.length === 1 ? '' : 's'}.`;
      return;
    }
    const hits = findMatches(trimmed);
    if (hits.length === 0) {
      resultsBox.innerHTML = `<div style="padding:24px 8px;text-align:center;">No matches found for "<strong>${escapeHtml(trimmed)}</strong>".</div>`;
      return;
    }
    resultsBox.innerHTML = `
      <div style="margin-bottom:10px;font-size:0.78rem;color:var(--text-muted);">Found ${hits.length}${hits.length === 60 ? '+' : ''} match${hits.length === 1 ? '' : 'es'}</div>
      ${hits
        .map(
          (h, i) => `
        <button class="search-hit-card" data-hit-idx="${i}">
          <span class="search-hit-chapter">Ch. ${h.chapterIndex + 1} &middot; ${escapeHtml(h.chapterTitle)}</span>
          <span class="search-hit-snippet">${h.snippetHtml}</span>
        </button>`
        )
        .join('')}
    `;
    resultsBox.querySelectorAll('[data-hit-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hit = hits[Number(btn.dataset.hitIdx)];
        onJumpToMatch(hit);
        onClose();
      });
    });
  };

  input?.addEventListener('input', (e) => {
    query = e.target.value;
    updateResults();
  });

  requestAnimationFrame(() => input?.focus());
  return wrap;
}
