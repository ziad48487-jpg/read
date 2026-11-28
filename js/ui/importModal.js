// Add / Import Book & Append Chapter Modal
import { icons } from './icons.js';
import { escapeHtml } from '../utils/dom.js';
import { BOOK_CATEGORIES, generateId, pickCoverGradient } from '../utils/helpers.js';
import { parseUploadedFile, splitTextIntoChapters } from '../services/parser.js?v=5';

export function openImportModal({
  modalRoot,
  books = [],
  appendToBookId = null,
  onSaveBook,
  onAppendChapters,
  onLoadSamples,
  onToast,
}) {
  let activeTab = appendToBookId ? 'append' : 'file';
  let parsedDraft = null;
  let parsingError = '';
  let isParsing = false;
  let parseProgress = { stage: 'Parsing file locally...', page: 0, totalPages: 0 };

  const close = () => {
    modalRoot.innerHTML = '';
    window.removeEventListener('keydown', onEsc);
  };

  const onEsc = (e) => {
    if (e.key === 'Escape') close();
  };
  window.addEventListener('keydown', onEsc);

  const render = () => {
    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="import-backdrop">
        <div class="modal-panel" role="dialog" aria-modal="true" aria-label="Add Book or Chapter">
          <div class="modal-header">
            <h2>Add to Library</h2>
            <button class="icon-btn" id="import-close" aria-label="Close">${icons.close}</button>
          </div>

          <div class="modal-body">
            <div class="tabs">
              <button class="tab-btn ${activeTab === 'file' ? 'active' : ''}" data-tab="file">Upload File</button>
              <button class="tab-btn ${activeTab === 'paste' ? 'active' : ''}" data-tab="paste">Paste Text / Chapters</button>
              ${
                books.length > 0
                  ? `<button class="tab-btn ${activeTab === 'append' ? 'active' : ''}" data-tab="append">Add Chapter</button>`
                  : ''
              }
            </div>

            ${activeTab === 'file' ? renderFileTab() : ''}
            ${activeTab === 'paste' ? renderPasteTab() : ''}
            ${activeTab === 'append' ? renderAppendTab() : ''}
          </div>

          <div class="modal-footer">
            <button class="btn btn-ghost btn-sm" id="import-load-samples" style="margin-right:auto;">
              ${icons.sparkles} Load Sample Books
            </button>
            <button class="btn btn-secondary" id="import-cancel">Cancel</button>
            <button class="btn btn-primary" id="import-submit" ${activeTab === 'file' && !parsedDraft ? 'disabled' : ''}>
              ${activeTab === 'append' ? 'Append Chapter' : 'Save to Library'}
            </button>
          </div>
        </div>
      </div>
    `;

    bindEvents();
  };

  const renderFileTab = () => {
    if (isParsing) {
      const pct =
        parseProgress.totalPages > 0
          ? Math.round((parseProgress.page / parseProgress.totalPages) * 100)
          : 0;
      return `
        <div style="padding:32px 16px;text-align:center;color:var(--text-secondary);">
          <div id="parse-stage-label" style="font-size:0.9rem;font-weight:500;margin-bottom:12px;">
            ${escapeHtml(parseProgress.stage || 'Parsing file locally...')}
          </div>
          <div class="progress-track" style="max-width:340px;margin:0 auto;">
            <div class="progress-fill" id="parse-progress-fill" style="width:${pct > 0 ? pct : 25}%;"></div>
          </div>
        </div>
      `;
    }

    return `
      <div class="dropzone" id="file-dropzone">
        <div class="dropzone-icon">${icons.upload}</div>
        <div class="dropzone-title">Drop a .pdf, .epub, .txt, or .md file here, or click to browse</div>
        <div class="dropzone-hint">Parsed 100% locally in your browser &mdash; nothing is uploaded to any server.</div>
        <input type="file" id="book-file-input" accept=".pdf,.epub,.txt,.md,.markdown,application/pdf" hidden />
      </div>

      <label class="checkbox-row" style="margin-top:12px;">
        <input type="checkbox" id="file-autosplit" checked />
        Auto-detect chapters (PDF Table of Contents, "Chapter 1", "# Heading", "Part 2")
      </label>

      ${
        parsingError
          ? `<div style="margin-top:12px;padding:10px 12px;border-radius:8px;background:rgba(239,68,68,0.12);color:var(--danger);font-size:0.84rem;">${escapeHtml(parsingError)}</div>`
          : ''
      }

      ${
        parsedDraft
          ? `
        <div style="margin-top:16px;padding-top:16px;border-top:1px solid var(--border-subtle);">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
            <strong style="font-size:0.88rem;color:var(--success);">Detected ${parsedDraft.chapters.length} chapter${parsedDraft.chapters.length === 1 ? '' : 's'}</strong>
            <span class="tag">${escapeHtml(parsedDraft.tags?.[0] || 'File')}</span>
          </div>
          <div class="field">
            <label for="draft-title">Title</label>
            <input class="input" id="draft-title" value="${escapeHtml(parsedDraft.title)}" />
          </div>
          <div class="field-row">
            <div class="field">
              <label for="draft-author">Author</label>
              <input class="input" id="draft-author" value="${escapeHtml(parsedDraft.author)}" />
            </div>
            <div class="field">
              <label for="draft-category">Category</label>
              <select class="select" id="draft-category">
                ${BOOK_CATEGORIES.map(
                  (c) =>
                    `<option value="${escapeHtml(c)}" ${parsedDraft.category === c ? 'selected' : ''}>${escapeHtml(c)}</option>`
                ).join('')}
              </select>
            </div>
          </div>
          <div class="field" style="margin-bottom:0;">
            <label for="draft-tags">Tags (comma separated)</label>
            <input class="input" id="draft-tags" value="${escapeHtml((parsedDraft.tags || []).join(', '))}" />
          </div>
        </div>
      `
          : ''
      }
    `;
  };

  const renderPasteTab = () => `
    <div class="field">
      <label for="paste-title">Book / Novel Title</label>
      <input class="input" id="paste-title" placeholder="e.g. Lord of the Mysteries, Clean Architecture..." />
    </div>
    <div class="field-row">
      <div class="field">
        <label for="paste-author">Author (optional)</label>
        <input class="input" id="paste-author" placeholder="Author or Source" />
      </div>
      <div class="field">
        <label for="paste-category">Category</label>
        <select class="select" id="paste-category">
          ${BOOK_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="field">
      <label for="paste-tags">Tags (comma separated, optional)</label>
      <input class="input" id="paste-tags" placeholder="e.g. Cultivation, Progression, Systems" />
    </div>
    <div class="field">
      <label for="paste-content">Chapter Text (Plain text or Markdown)</label>
      <textarea class="textarea" id="paste-content" placeholder="Paste one or multiple chapters here. Lines starting with 'Chapter 1', 'Part 2', or '# Title' can be split automatically."></textarea>
    </div>
    <label class="checkbox-row">
      <input type="checkbox" id="paste-autosplit" checked />
      Auto-split multiple chapters by heading lines
    </label>
  `;

  const renderAppendTab = () => `
    <div class="field">
      <label for="append-book-select">Target Book</label>
      <select class="select" id="append-book-select">
        ${books
          .map(
            (b) =>
              `<option value="${escapeHtml(b.id)}" ${b.id === appendToBookId ? 'selected' : ''}>${escapeHtml(b.title)} (${b.chapters.length} ch.)</option>`
          )
          .join('')}
      </select>
    </div>
    <div class="field">
      <label for="append-chapter-title">Chapter Title</label>
      <input class="input" id="append-chapter-title" placeholder="e.g. Chapter 4: The Hidden Pavilion" />
    </div>
    <div class="field">
      <label for="append-chapter-content">Chapter Content</label>
      <textarea class="textarea" id="append-chapter-content" placeholder="Paste the next chapter's text here..."></textarea>
    </div>
    <label class="checkbox-row">
      <input type="checkbox" id="append-autosplit" />
      Auto-split if pasting multiple chapters at once
    </label>
  `;

  const handleFile = async (file) => {
    if (!file) return;
    const autoSplit = modalRoot.querySelector('#file-autosplit')?.checked ?? true;
    isParsing = true;
    parsingError = '';
    parseProgress = { stage: `Reading ${file.name}...`, page: 0, totalPages: 0 };
    render();
    try {
      parsedDraft = await parseUploadedFile(file, {
        autoSplit,
        onProgress: (info) => {
          parseProgress = info;
          const label = modalRoot.querySelector('#parse-stage-label');
          const fill = modalRoot.querySelector('#parse-progress-fill');
          if (label) label.textContent = info.stage;
          if (fill && info.totalPages > 0) {
            fill.style.width = `${Math.round((info.page / info.totalPages) * 100)}%`;
          }
        },
      });
    } catch (err) {
      parsedDraft = null;
      parsingError = err.message || 'Failed to parse file.';
    } finally {
      isParsing = false;
      render();
    }
  };

  const bindEvents = () => {
    modalRoot.querySelector('#import-close')?.addEventListener('click', close);
    modalRoot.querySelector('#import-cancel')?.addEventListener('click', close);
    modalRoot.querySelector('#import-backdrop')?.addEventListener('click', (e) => {
      if (e.target.id === 'import-backdrop') close();
    });

    modalRoot.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab;
        render();
      });
    });

    modalRoot.querySelector('#import-load-samples')?.addEventListener('click', async () => {
      await onLoadSamples();
      close();
    });

    // File dropzone
    const dropzone = modalRoot.querySelector('#file-dropzone');
    const fileInput = modalRoot.querySelector('#book-file-input');
    if (dropzone && fileInput) {
      dropzone.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', (e) => handleFile(e.target.files?.[0]));
      dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('dragover');
      });
      dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('dragover');
        handleFile(e.dataTransfer?.files?.[0]);
      });
    }

    // Submit action
    modalRoot.querySelector('#import-submit')?.addEventListener('click', async () => {
      if (activeTab === 'file') {
        if (!parsedDraft) return;
        const title = modalRoot.querySelector('#draft-title')?.value.trim() || parsedDraft.title;
        const author = modalRoot.querySelector('#draft-author')?.value.trim() || 'Unknown Author';
        const category = modalRoot.querySelector('#draft-category')?.value || 'Other';
        const tags = (modalRoot.querySelector('#draft-tags')?.value || '')
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);
        await onSaveBook({
          ...parsedDraft,
          title,
          author,
          category,
          tags,
          coverGradient: parsedDraft.coverGradient || pickCoverGradient(title),
        });
        close();
        return;
      }

      if (activeTab === 'paste') {
        const title = modalRoot.querySelector('#paste-title')?.value.trim();
        const content = modalRoot.querySelector('#paste-content')?.value.trim();
        if (!title || !content) {
          onToast('Please enter both a book title and chapter text.');
          return;
        }
        const author = modalRoot.querySelector('#paste-author')?.value.trim() || 'Personal Import';
        const category = modalRoot.querySelector('#paste-category')?.value || 'Fantasy';
        const tags = (modalRoot.querySelector('#paste-tags')?.value || '')
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);
        const autoSplit = modalRoot.querySelector('#paste-autosplit')?.checked ?? true;
        const chapters = splitTextIntoChapters(content, { autoSplit, fallbackTitle: 'Chapter 1' });

        await onSaveBook({
          id: generateId('book'),
          title,
          author,
          category,
          tags,
          coverGradient: pickCoverGradient(title),
          coverImage: null,
          chapters,
        });
        close();
        return;
      }

      if (activeTab === 'append') {
        const bookId = modalRoot.querySelector('#append-book-select')?.value;
        const chTitle = modalRoot.querySelector('#append-chapter-title')?.value.trim();
        const content = modalRoot.querySelector('#append-chapter-content')?.value.trim();
        const autoSplit = modalRoot.querySelector('#append-autosplit')?.checked ?? false;
        if (!bookId || !content) {
          onToast('Please paste the chapter content first.');
          return;
        }
        const target = books.find((b) => b.id === bookId);
        const fallbackTitle = chTitle || `Chapter ${(target?.chapters.length || 0) + 1}`;
        const newChapters = splitTextIntoChapters(content, { autoSplit, fallbackTitle });
        await onAppendChapters(bookId, newChapters);
        close();
      }
    });
  };

  render();
}
