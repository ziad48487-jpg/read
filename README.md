# Folio Reader — Personal Web Novel & Technical Book Reader

A clean, fast, single-user web application for reading web novels (Chinese, Korean, fantasy) and technical/educational books on desktop and mobile with 100% local IndexedDB persistence and zero backend required.

## Features

- **Library Management**: Import `.pdf`, `.epub`, `.txt`, and `.md` files client-side (powered by bundled local PDF.js for PDF text/outline/cover extraction and a zero-dependency ZIP/EPUB extractor), paste raw text or append chapters to existing books, filter by category/search, and export/import full JSON backups.
- **Automatic Progress & Resume**: Automatically saves exact chapter index, scroll ratio, page index, overall progress percentage, and last-read timestamp to IndexedDB, with an instant resume banner when reopening a book.
- **Dual Reading Modes**:
  - **Continuous Vertical Scroll**: Smooth web-novel reading with top/bottom chapter navigation.
  - **Paginated / Book Pages**: Dynamic CSS multi-column book pagination with swipe gestures, click edge zones, page slider, and keyboard navigation.
- **Appearance & Typography**: 4 curated themes (*Pure Dark*, *Warm Charcoal*, *Sepia Paper*, *Soft Light*), Serif / Sans / Monospace font families, font size, line height, max reading column width, horizontal padding, text alignment, and Auto/LTR/RTL text direction.
- **Text Selection & Quick Translation**: Select any passage to open a floating action bar with:
  - **Quick Translate** (configurable provider: CORS-friendly MyMemory API, Custom LibreTranslate/Proxy endpoint, or External Google Translate / DeepL helper with automatic graceful fallback and Arabic/English/etc. target selector).
  - **Save Highlight / Note** with color coding, labels (`Term`, `Character`, `Concept`, `Quote`, `Bookmark`), and jump-to-chapter notes drawer.
- **Distraction-Free Mode & Shortcuts**: `F` (focus/fullscreen), `T` (chapters), `N` (notes), `A` (appearance), `←` / `→` / `Space` (pages/scroll), `[` / `]` (prev/next chapter), `Esc` (close panels).
- **Built-in Sample Content**: Ships with a 3-chapter fantasy web novel (*Chronicles of the Jade Meridian*) and a 2-chapter technical excerpt (*Designing Resilient Distributed Systems*) ready to test on first launch.

## Project Structure

```
novel-reader/
├── index.html
├── css/
│   ├── tokens.css        # 4 themes & typography CSS variables
│   ├── base.css          # Shared controls, modals, toasts, dropzone
│   ├── library.css       # Library dashboard, hero banner, book cards
│   └── reader.css        # Vertical scroll, paginated mode, drawers, selection bar
└── js/
    ├── app.js            # App controller, routing, backup, toasts
    ├── data/
    │   └── samples.js    # Sample web novel + technical book
    ├── services/
    │   ├── storage.js    # IndexedDB persistence + JSON export/import
    │   ├── parser.js     # .txt, .md, pasted text & pure-JS .epub parser
    │   └── translator.js # Multi-provider translation service + fallback
    ├── ui/
    │   ├── icons.js
    │   ├── libraryView.js
    │   ├── importModal.js
    │   ├── readerView.js
    │   ├── readerPanels.js
    │   └── selectionHelper.js
    └── utils/
        ├── dom.js        # Safe Markdown/novel HTML renderer & highlight injector
        └── helpers.js
```

## Running Locally

Because the app uses native ES modules (`type="module"`), serve the folder with any static HTTP server (no build step or `npm install` needed):

```bash
cd /home/ziad/novel-reader
python3 -m http.server 8080
```

Then open **http://localhost:8080** in your desktop or mobile browser (on the same Wi-Fi, you can also open `http://<your-local-ip>:8080` from your phone).

Alternatively, if you prefer Node:

```bash
npx serve /home/ziad/novel-reader -l 8080
```
