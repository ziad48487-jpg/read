// Text Selection Floating Toolbar + Quick Translation Drawer + Highlight/Note Modal
import { icons } from './icons.js';
import { escapeHtml } from '../utils/dom.js';
import { copyToClipboard, clamp } from '../utils/helpers.js';
import {
  TARGET_LANGUAGES,
  TRANSLATION_PROVIDERS,
  translateText,
} from '../services/translator.js';

export class SelectionHelper {
  constructor({
    getReaderContentEl,
    getSettings,
    onUpdateSettings,
    onSaveHighlight,
    onQuickHighlight,
    onToast,
    modalRoot,
  }) {
    this.getReaderContentEl = getReaderContentEl;
    this.getSettings = getSettings;
    this.onUpdateSettings = onUpdateSettings;
    this.onSaveHighlight = onSaveHighlight;
    this.onQuickHighlight = onQuickHighlight;
    this.onToast = onToast;
    this.modalRoot = modalRoot;

    this.barEl = null;
    this.selectedText = '';
    this.drawerEl = null;

    this._onPointerUp = this._handleSelectionCheck.bind(this);
    this._onSelectionChange = this._handleSelectionChangeDebounced.bind(this);
    this._onMouseDown = this._handleOutsideDown.bind(this);
    this._selTimer = null;
  }

  attach() {
    document.addEventListener('mouseup', this._onPointerUp);
    document.addEventListener('touchend', this._onPointerUp);
    document.addEventListener('selectionchange', this._onSelectionChange);
    document.addEventListener('mousedown', this._onMouseDown);
  }

  detach() {
    clearTimeout(this._selTimer);
    document.removeEventListener('mouseup', this._onPointerUp);
    document.removeEventListener('touchend', this._onPointerUp);
    document.removeEventListener('selectionchange', this._onSelectionChange);
    document.removeEventListener('mousedown', this._onMouseDown);
    this.hideBar();
    this.closeTranslationDrawer();
  }

  _handleOutsideDown(e) {
    if (this.barEl && !this.barEl.contains(e.target)) {
      // Allow browser selection to clear naturally, then hide bar
      setTimeout(() => {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed) this.hideBar();
      }, 20);
    }
  }

  _handleSelectionChangeDebounced() {
    clearTimeout(this._selTimer);
    this._selTimer = setTimeout(() => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        this.hideBar();
        return;
      }
      this._handleSelectionCheck();
    }, 180);
  }

  _handleSelectionCheck() {
    const contentEl = this.getReaderContentEl();
    if (!contentEl) return;

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      this.hideBar();
      return;
    }

    const text = sel.toString().replace(/\s+/g, ' ').trim();
    if (text.length < 2) {
      this.hideBar();
      return;
    }

    const range = sel.getRangeAt(0);
    const common = range.commonAncestorContainer;
    const ancestorEl = common.nodeType === Node.ELEMENT_NODE ? common : common.parentElement;
    if (!ancestorEl || !contentEl.contains(ancestorEl)) {
      this.hideBar();
      return;
    }

    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      this.hideBar();
      return;
    }

    this.selectedText = text;
    this._showBar(rect);
  }

  _showBar(rect) {
    if (!this.barEl) {
      this.barEl = document.createElement('div');
      this.barEl.className = 'selection-bar';
      this.barEl.setAttribute('role', 'toolbar');
      this.barEl.setAttribute('aria-label', 'Selection actions');
      this.barEl.innerHTML = `
        <div class="hl-swatch-group" title="Quick Highlight">
          <button class="hl-swatch" data-quick-hl="yellow" style="background:#facc15;" title="Highlight Yellow"></button>
          <button class="hl-swatch" data-quick-hl="emerald" style="background:#34d399;" title="Highlight Green"></button>
          <button class="hl-swatch" data-quick-hl="sky" style="background:#38bdf8;" title="Highlight Blue"></button>
          <button class="hl-swatch" data-quick-hl="rose" style="background:#fb7185;" title="Highlight Pink"></button>
        </div>
        <span class="hl-divider"></span>
        <button class="selection-bar-btn primary" data-sel-action="translate">
          ${icons.languages}<span>Translate</span>
        </button>
        <button class="selection-bar-btn" data-sel-action="highlight">
          ${icons.highlighter}<span>Note</span>
        </button>
        <button class="selection-bar-btn" data-sel-action="copy" title="Copy">
          ${icons.copy}
        </button>
      `;

      // Prevent mousedown from collapsing text selection before click fires
      this.barEl.addEventListener('mousedown', (e) => e.preventDefault());
      this.barEl.addEventListener('click', async (e) => {
        const quickBtn = e.target.closest('[data-quick-hl]');
        if (quickBtn) {
          const color = quickBtn.dataset.quickHl;
          const text = this.selectedText;
          this.hideBar();
          window.getSelection()?.removeAllRanges();
          if (this.onQuickHighlight) {
            await this.onQuickHighlight({ quote: text, color });
          } else {
            await this.onSaveHighlight({ quote: text, note: '', tag: 'Highlight', color });
          }
          return;
        }

        const btn = e.target.closest('[data-sel-action]');
        if (!btn) return;
        const action = btn.dataset.selAction;
        const text = this.selectedText;
        this.hideBar();

        if (action === 'copy') {
          await copyToClipboard(text);
          this.onToast('Copied selection to clipboard.');
        } else if (action === 'translate') {
          this.openTranslationDrawer(text);
        } else if (action === 'highlight') {
          this.openHighlightModal(text);
        }
      });

      document.body.appendChild(this.barEl);
    }

    const centerX = clamp(rect.left + rect.width / 2, 130, window.innerWidth - 130);
    const placeBelow = rect.top < 110;
    const topY = placeBelow ? rect.bottom + 10 : rect.top - 10;

    this.barEl.classList.toggle('below', placeBelow);
    this.barEl.style.left = `${centerX}px`;
    this.barEl.style.top = `${clamp(topY, 16, window.innerHeight - 56)}px`;
  }

  hideBar() {
    if (this.barEl) {
      this.barEl.remove();
      this.barEl = null;
    }
  }

  closeTranslationDrawer() {
    if (this.drawerEl) {
      this.drawerEl.remove();
      this.drawerEl = null;
    }
  }

  openTranslationDrawer(initialText) {
    this.closeTranslationDrawer();

    let text = initialText;
    let loading = false;
    let result = null;
    let showProviderConfig = false;

    const drawer = document.createElement('div');
    this.drawerEl = drawer;
    document.body.appendChild(drawer);

    const runTranslation = async () => {
      const settings = this.getSettings();
      loading = true;
      render();
      result = await translateText(text, settings.translation);
      loading = false;
      render();
    };

    const render = () => {
      const settings = this.getSettings();
      const tCfg = settings.translation;
      const langMeta = TARGET_LANGUAGES.find((l) => l.code === tCfg.targetLang) || TARGET_LANGUAGES[0];

      drawer.innerHTML = `
        <div class="drawer-backdrop" data-close-trans></div>
        <aside class="drawer-panel right" role="dialog" aria-label="Quick Translation">
          <div class="drawer-header">
            <h3>${icons.languages} Quick Translate</h3>
            <button class="icon-btn" data-close-trans aria-label="Close">${icons.close}</button>
          </div>
          <div class="drawer-body">
            <div class="control-label">
              <span>Selected Text</span>
              <button class="btn btn-ghost btn-sm" id="trans-copy-src">${icons.copy} Copy</button>
            </div>
            <div class="translation-source-box">${escapeHtml(text)}</div>

            <div class="field-row" style="margin-bottom:12px;">
              <div class="field" style="margin-bottom:0;">
                <label for="trans-target-lang">Target Language</label>
                <select class="select" id="trans-target-lang">
                  ${TARGET_LANGUAGES.map(
                    (l) =>
                      `<option value="${l.code}" ${tCfg.targetLang === l.code ? 'selected' : ''}>${escapeHtml(l.label)}</option>`
                  ).join('')}
                </select>
              </div>
              <div class="field" style="margin-bottom:0;">
                <label for="trans-provider">Provider Mode</label>
                <select class="select" id="trans-provider">
                  ${TRANSLATION_PROVIDERS.map(
                    (p) =>
                      `<option value="${p.id}" ${tCfg.provider === p.id ? 'selected' : ''}>${escapeHtml(p.label)}</option>`
                  ).join('')}
                </select>
              </div>
            </div>

            ${
              tCfg.provider === 'custom' || showProviderConfig
                ? `
              <div style="padding:12px;border-radius:10px;background:var(--bg-app);border:1px solid var(--border-subtle);margin-bottom:14px;">
                <div class="field" style="margin-bottom:10px;">
                  <label for="trans-custom-url">Custom Endpoint / LibreTranslate URL</label>
                  <input class="input" id="trans-custom-url" placeholder="http://localhost:5000/translate" value="${escapeHtml(tCfg.customEndpoint || '')}" />
                </div>
                <div class="field" style="margin-bottom:10px;">
                  <label for="trans-custom-key">API Key / Bearer Token (optional)</label>
                  <input class="input" id="trans-custom-key" type="password" placeholder="Optional API key" value="${escapeHtml(tCfg.customApiKey || '')}" />
                </div>
                <button class="btn btn-primary btn-sm" id="trans-save-custom">Save &amp; Retry</button>
              </div>
            `
                : ''
            }

            <div class="control-label">
              <span>Translation (${escapeHtml(langMeta.label)})</span>
              ${
                result?.translatedText
                  ? `<button class="btn btn-ghost btn-sm" id="trans-copy-res">${icons.copy} Copy Result</button>`
                  : ''
              }
            </div>

            <div class="translation-result-box" dir="${langMeta.dir}">
              ${
                loading
                  ? `<span style="color:var(--text-muted);">Translating via ${escapeHtml(tCfg.provider)}...</span>`
                  : result?.translatedText
                    ? `<div>${escapeHtml(result.translatedText)}</div>
                       ${
                         result.truncated
                           ? `<div style="margin-top:8px;font-size:0.75rem;color:var(--text-muted);" dir="ltr">Note: Free API truncated input at 490 characters. Use Google Translate below for the full excerpt.</div>`
                           : ''
                       }`
                    : `<div style="color:var(--text-secondary);font-size:0.86rem;" dir="ltr">
                         ${escapeHtml(result?.info || result?.error || 'Ready to translate.')}
                       </div>`
              }
            </div>

            <div style="display:flex;flex-direction:column;gap:8px;">
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <a class="btn btn-secondary btn-sm" style="flex:1;text-decoration:none;" href="${result?.externalUrls?.google || '#'}" target="_blank" rel="noopener noreferrer">
                  ${icons.externalLink} Google Translate
                </a>
                <a class="btn btn-secondary btn-sm" style="flex:1;text-decoration:none;" href="${result?.externalUrls?.deepl || '#'}" target="_blank" rel="noopener noreferrer">
                  ${icons.externalLink} DeepL
                </a>
              </div>
              <div style="display:flex;gap:8px;">
                <button class="btn btn-primary btn-sm" style="flex:1;" id="trans-save-note">
                  ${icons.bookmark} Save Term &amp; Translation to Notes
                </button>
                <button class="btn btn-ghost btn-sm" id="trans-retry">Retry</button>
              </div>
            </div>
          </div>
        </aside>
      `;

      drawer.querySelectorAll('[data-close-trans]').forEach((el) =>
        el.addEventListener('click', () => this.closeTranslationDrawer())
      );

      drawer.querySelector('#trans-copy-src')?.addEventListener('click', async () => {
        await copyToClipboard(text);
        this.onToast('Copied original text.');
      });

      drawer.querySelector('#trans-copy-res')?.addEventListener('click', async () => {
        if (result?.translatedText) {
          await copyToClipboard(result.translatedText);
          this.onToast('Copied translation.');
        }
      });

      drawer.querySelector('#trans-target-lang')?.addEventListener('change', (e) => {
        const next = {
          ...settings,
          translation: { ...tCfg, targetLang: e.target.value },
        };
        this.onUpdateSettings(next);
        runTranslation();
      });

      drawer.querySelector('#trans-provider')?.addEventListener('change', (e) => {
        const provider = e.target.value;
        showProviderConfig = provider === 'custom';
        const next = {
          ...settings,
          translation: { ...tCfg, provider },
        };
        this.onUpdateSettings(next);
        runTranslation();
      });

      drawer.querySelector('#trans-save-custom')?.addEventListener('click', () => {
        const customEndpoint = drawer.querySelector('#trans-custom-url')?.value.trim() || '';
        const customApiKey = drawer.querySelector('#trans-custom-key')?.value.trim() || '';
        const next = {
          ...settings,
          translation: { ...tCfg, provider: 'custom', customEndpoint, customApiKey },
        };
        this.onUpdateSettings(next);
        runTranslation();
      });

      drawer.querySelector('#trans-retry')?.addEventListener('click', runTranslation);

      drawer.querySelector('#trans-save-note')?.addEventListener('click', () => {
        const prefillNote = result?.translatedText
          ? `Translation (${langMeta.code}): ${result.translatedText}`
          : '';
        this.closeTranslationDrawer();
        this.openHighlightModal(text, { defaultNote: prefillNote, defaultTag: 'Term' });
      });
    };

    runTranslation();
  }

  openHighlightModal(quote, { defaultNote = '', defaultTag = 'Term' } = {}) {
    let selectedColor = 'yellow';
    const colors = [
      { id: 'yellow', hex: '#facc15' },
      { id: 'emerald', hex: '#34d399' },
      { id: 'sky', hex: '#38bdf8' },
      { id: 'rose', hex: '#fb7185' },
    ];
    const tags = ['Term', 'Character', 'Concept', 'Quote', 'Bookmark'];

    const close = () => {
      this.modalRoot.innerHTML = '';
    };

    const render = () => {
      this.modalRoot.innerHTML = `
        <div class="modal-backdrop" id="hl-backdrop">
          <div class="modal-panel" style="max-width:480px;" role="dialog" aria-modal="true" aria-label="Save Highlight or Note">
            <div class="modal-header">
              <h2>Save Highlight / Note</h2>
              <button class="icon-btn" id="hl-close">${icons.close}</button>
            </div>
            <div class="modal-body">
              <div class="note-quote" style="margin-bottom:14px;">${escapeHtml(quote)}</div>
              <div class="field">
                <label for="hl-note">Personal Note / Definition (optional)</label>
                <textarea class="textarea" id="hl-note" style="min-height:95px;" placeholder="Add character bio, translation, or technical takeaway...">${escapeHtml(defaultNote)}</textarea>
              </div>
              <div class="field-row">
                <div class="field" style="margin-bottom:0;">
                  <label for="hl-tag">Label</label>
                  <select class="select" id="hl-tag">
                    ${tags.map((t) => `<option value="${t}" ${t === defaultTag ? 'selected' : ''}>${t}</option>`).join('')}
                  </select>
                </div>
                <div class="field" style="margin-bottom:0;">
                  <label>Highlight Color</label>
                  <div class="color-picker-row" style="padding-top:4px;">
                    ${colors
                      .map(
                        (c) => `
                      <button
                        type="button"
                        class="color-dot-btn ${selectedColor === c.id ? 'active' : ''}"
                        data-hl-color="${c.id}"
                        style="background:${c.hex};"
                        aria-label="${c.id}"
                      ></button>`
                      )
                      .join('')}
                  </div>
                </div>
              </div>
            </div>
            <div class="modal-footer">
              <button class="btn btn-secondary" id="hl-cancel">Cancel</button>
              <button class="btn btn-primary" id="hl-save">Save Note</button>
            </div>
          </div>
        </div>
      `;

      this.modalRoot.querySelector('#hl-close')?.addEventListener('click', close);
      this.modalRoot.querySelector('#hl-cancel')?.addEventListener('click', close);
      this.modalRoot.querySelector('#hl-backdrop')?.addEventListener('click', (e) => {
        if (e.target.id === 'hl-backdrop') close();
      });

      this.modalRoot.querySelectorAll('[data-hl-color]').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedColor = btn.dataset.hlColor;
          this.modalRoot.querySelectorAll('[data-hl-color]').forEach((b) =>
            b.classList.toggle('active', b.dataset.hlColor === selectedColor)
          );
        });
      });

      this.modalRoot.querySelector('#hl-save')?.addEventListener('click', async () => {
        const note = this.modalRoot.querySelector('#hl-note')?.value.trim() || '';
        const tag = this.modalRoot.querySelector('#hl-tag')?.value || 'Note';
        await this.onSaveHighlight({ quote, note, tag, color: selectedColor });
        close();
      });
    };

    render();
  }
}
