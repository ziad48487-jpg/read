// Client-side file & text parsers (.txt, .md, pasted text, and zero-dependency .epub)
import { generateId, pickCoverGradient } from '../utils/helpers.js';

const CHAPTER_HEADING_REGEX =
  /^(?:#{1,2}\s+.+|(?:chapter|ch\.?|part|episode|prologue|epilogue|الفصل|الباب)\s*[\dIVXLCDM]+(?:[\s:.\-–—].*)?)$/i;

/**
 * Splits raw plain text or Markdown into chapters when autoSplit is enabled.
 */
export function splitTextIntoChapters(rawText, { autoSplit = true, fallbackTitle = 'Chapter 1' } = {}) {
  const normalized = String(rawText || '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];

  if (!autoSplit) {
    return [{ id: generateId('ch'), title: fallbackTitle, content: normalized }];
  }

  const lines = normalized.split('\n');
  const chapters = [];
  let currentTitle = null;
  let buffer = [];

  const flush = () => {
    const content = buffer.join('\n').trim();
    if (!content) return;
    chapters.push({
      id: generateId('ch'),
      title: currentTitle || (chapters.length === 0 ? fallbackTitle : `Chapter ${chapters.length + 1}`),
      content,
    });
    buffer = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (CHAPTER_HEADING_REGEX.test(trimmed) && trimmed.length < 140) {
      if (buffer.join('\n').trim().length > 0) {
        flush();
      }
      currentTitle = trimmed.replace(/^#{1,2}\s+/, '').trim();
    } else {
      buffer.push(line);
    }
  }
  flush();

  if (chapters.length === 0) {
    return [{ id: generateId('ch'), title: fallbackTitle, content: normalized }];
  }
  return chapters;
}

/**
 * Parses a .txt or .md File into a ready-to-save book draft.
 */
export async function parseTextOrMarkdownFile(file, { autoSplit = true } = {}) {
  const text = await file.text();
  const baseName = file.name.replace(/\.(txt|md|markdown)$/i, '').replace(/[_-]+/g, ' ').trim();
  const isMarkdown = /\.(md|markdown)$/i.test(file.name);

  // Try extracting an H1 title from markdown
  let title = baseName || 'Untitled Document';
  const h1Match = text.match(/^#\s+(.+)$/m);
  if (isMarkdown && h1Match && h1Match[1].length < 120) {
    title = h1Match[1].trim();
  }

  const chapters = splitTextIntoChapters(text, {
    autoSplit,
    fallbackTitle: isMarkdown ? title : 'Chapter 1',
  });

  return {
    id: generateId('book'),
    title,
    author: 'Imported File',
    category: isMarkdown ? 'Tech / Book' : 'Fantasy',
    tags: [isMarkdown ? 'Markdown' : 'Plain Text'],
    coverGradient: pickCoverGradient(title),
    coverImage: null,
    chapters,
  };
}

// =========================================================================
// Pure-JS Zero-Dependency ZIP & EPUB Parser (uses browser DecompressionStream)
// =========================================================================

async function inflateRaw(compressedBytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Your browser does not support DecompressionStream needed for client-side EPUB extraction.');
  }
  const stream = new Blob([compressedBytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

function readZipEntries(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  const bytes = new Uint8Array(arrayBuffer);
  const decoder = new TextDecoder('utf-8');

  // Locate End of Central Directory (EOCD) signature: 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid EPUB/ZIP archive: End of Central Directory not found.');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);
  const entries = new Map();

  let offset = centralDirOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(offset, true) !== 0x02014b50) {
      throw new Error('Corrupted ZIP Central Directory header.');
    }
    const compressionMethod = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const fileNameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);

    const nameBytes = bytes.subarray(offset + 46, offset + 46 + fileNameLength);
    const name = decoder.decode(nameBytes);

    entries.set(name, {
      name,
      compressionMethod,
      compressedSize,
      localHeaderOffset,
    });

    offset += 46 + fileNameLength + extraLength + commentLength;
  }

  async function extractBytes(entryPath) {
    const entry = entries.get(entryPath) || entries.get(decodeURIComponent(entryPath));
    if (!entry) return null;

    const lh = entry.localHeaderOffset;
    if (view.getUint32(lh, true) !== 0x04034b50) {
      throw new Error(`Invalid local file header for ${entry.name}`);
    }
    const lhNameLen = view.getUint16(lh + 26, true);
    const lhExtraLen = view.getUint16(lh + 28, true);
    const dataStart = lh + 30 + lhNameLen + lhExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + entry.compressedSize);

    if (entry.compressionMethod === 0) {
      return rawSlice;
    }
    if (entry.compressionMethod === 8) {
      return inflateRaw(rawSlice);
    }
    throw new Error(`Unsupported ZIP compression method (${entry.compressionMethod}) in EPUB.`);
  }

  async function extractText(entryPath) {
    const data = await extractBytes(entryPath);
    return data ? decoder.decode(data) : null;
  }

  return { entries, extractBytes, extractText };
}

function resolveZipPath(baseDir, href) {
  const cleanHref = href.split('#')[0];
  if (!baseDir) return cleanHref.replace(/^\//, '');
  const parts = `${baseDir}/${cleanHref}`.split('/');
  const stack = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  return stack.join('/');
}

function htmlDocumentToCleanMarkdown(htmlString) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(htmlString, 'text/html');
  const body = doc.body;
  if (!body) return { heading: null, content: '' };

  // Remove non-reading elements
  body.querySelectorAll('script, style, nav, svg').forEach((el) => el.remove());

  const firstHeading = body.querySelector('h1, h2, h3');
  const heading = firstHeading ? firstHeading.textContent.trim() : null;

  const blocks = [];
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = node.nodeValue.replace(/\s+/g, ' ').trim();
      if (t) blocks.push(t);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const tag = node.tagName.toLowerCase();
    if (tag === 'pre') {
      const code = node.textContent.replace(/\n$/, '');
      if (code.trim()) blocks.push(`\`\`\`\n${code}\n\`\`\``);
      return;
    }
    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
      const text = node.textContent.replace(/\s+/g, ' ').trim();
      if (text) {
        const prefix = tag === 'h1' || tag === 'h2' ? '## ' : '### ';
        blocks.push(`${prefix}${text}`);
      }
      return;
    }
    if (tag === 'blockquote') {
      const text = node.textContent.replace(/\s+/g, ' ').trim();
      if (text) blocks.push(`> ${text}`);
      return;
    }
    if (tag === 'li') {
      const text = node.textContent.replace(/\s+/g, ' ').trim();
      if (text) blocks.push(`- ${text}`);
      return;
    }
    if (tag === 'hr') {
      blocks.push('---');
      return;
    }
    if (tag === 'p') {
      const text = node.textContent.replace(/\s+/g, ' ').trim();
      if (text) blocks.push(text);
      return;
    }

    // Container tags (div, section, article, ul, ol, etc.)
    for (const child of node.childNodes) {
      walk(child);
    }
  };

  walk(body);
  return { heading, content: blocks.join('\n\n').trim() };
}

function bytesToDataUrl(bytes, mimeType) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

/**
 * Parses a standard .epub File completely client-side.
 */
export async function parseEpubFile(file) {
  const arrayBuffer = await file.arrayBuffer();
  const zip = readZipEntries(arrayBuffer);
  const xmlParser = new DOMParser();

  // 1. Read META-INF/container.xml to locate the OPF file
  const containerXml = await zip.extractText('META-INF/container.xml');
  if (!containerXml) {
    throw new Error('Invalid EPUB: missing META-INF/container.xml');
  }
  const containerDoc = xmlParser.parseFromString(containerXml, 'application/xml');
  const rootfileEl = containerDoc.querySelector('rootfile');
  const opfPath = rootfileEl ? rootfileEl.getAttribute('full-path') : null;
  if (!opfPath) {
    throw new Error('Invalid EPUB: rootfile OPF path not found.');
  }

  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';
  const opfXml = await zip.extractText(opfPath);
  if (!opfXml) {
    throw new Error(`Invalid EPUB: cannot read OPF file at ${opfPath}`);
  }
  const opfDoc = xmlParser.parseFromString(opfXml, 'application/xml');

  // 2. Metadata
  const getMetaText = (localName) => {
    const el =
      opfDoc.getElementsByTagNameNS('*', localName)[0] ||
      opfDoc.querySelector(localName);
    return el ? el.textContent.trim() : '';
  };

  const title = getMetaText('title') || file.name.replace(/\.epub$/i, '');
  const author = getMetaText('creator') || 'Unknown Author';

  // 3. Manifest map (id -> { href, mediaType, properties })
  const manifest = new Map();
  const itemEls = opfDoc.querySelectorAll('manifest > item, item');
  for (const item of itemEls) {
    const id = item.getAttribute('id');
    const href = item.getAttribute('href');
    if (id && href) {
      manifest.set(id, {
        id,
        href,
        mediaType: item.getAttribute('media-type') || '',
        properties: item.getAttribute('properties') || '',
      });
    }
  }

  // Optional cover image extraction
  let coverImage = null;
  let coverItem = null;
  for (const item of manifest.values()) {
    if (item.properties.includes('cover-image')) {
      coverItem = item;
      break;
    }
  }
  if (!coverItem) {
    const coverMeta = opfDoc.querySelector('meta[name="cover"]');
    if (coverMeta && manifest.has(coverMeta.getAttribute('content'))) {
      coverItem = manifest.get(coverMeta.getAttribute('content'));
    }
  }
  if (coverItem && coverItem.mediaType.startsWith('image/')) {
    try {
      const coverPath = resolveZipPath(opfDir, coverItem.href);
      const coverBytes = await zip.extractBytes(coverPath);
      if (coverBytes && coverBytes.length < 2_500_000) {
        coverImage = bytesToDataUrl(coverBytes, coverItem.mediaType);
      }
    } catch {
      // Non-fatal: fall back to gradient cover
    }
  }

  // 4. Spine reading order
  const spineItems = Array.from(opfDoc.querySelectorAll('spine > itemref, itemref'));
  const chapters = [];

  for (const ref of spineItems) {
    const idref = ref.getAttribute('idref');
    const item = manifest.get(idref);
    if (!item) continue;
    if (item.properties.includes('nav')) continue;

    const fullPath = resolveZipPath(opfDir, item.href);
    const html = await zip.extractText(fullPath);
    if (!html) continue;

    const { heading, content } = htmlDocumentToCleanMarkdown(html);
    if (content.length < 25) continue; // skip cover/blank divider pages

    chapters.push({
      id: generateId('ch'),
      title: heading && heading.length < 120 ? heading : `Chapter ${chapters.length + 1}`,
      content,
    });
  }

  if (chapters.length === 0) {
    throw new Error('No readable text chapters were found in this EPUB file.');
  }

  return {
    id: generateId('book'),
    title,
    author,
    category: 'Fantasy',
    tags: ['EPUB'],
    coverGradient: pickCoverGradient(title),
    coverImage,
    chapters,
  };
}

// =========================================================================
// Client-Side PDF Parser (powered by local vendor/pdfjs/pdf.min.js)
// =========================================================================

let pdfjsPromise = null;

export const PDF_DOC_OPTIONS = {
  useSystemFonts: true,
  cMapUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/standard_fonts/',
};

export async function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('../../vendor/pdfjs/pdf.min.js').then((mod) => {
      mod.GlobalWorkerOptions.workerSrc = new URL(
        '../../vendor/pdfjs/pdf.worker.min.js',
        import.meta.url
      ).href;
      return mod;
    });
  }
  return pdfjsPromise;
}

// Arabic Presentation Forms helpers for detecting visual-order reversed PDF strings
const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const ARABIC_PRESENTATION_RE = /[\uFB50-\uFDFF\uFE70-\uFEFF]/;

// Initial-only and Final-only Arabic Presentation Forms-B codepoints
const INITIAL_FORMS = new Set([
  0xfe8b, 0xfe91, 0xfe97, 0xfe9b, 0xfe9f, 0xfea3, 0xfea7, 0xfeb3, 0xfeb7,
  0xfebb, 0xfebf, 0xfec3, 0xfec7, 0xfecb, 0xfecf, 0xfed3, 0xfed7, 0xfedb,
  0xfedf, 0xfee3, 0xfee7, 0xfeeb, 0xfef3,
]);
const FINAL_FORMS = new Set([
  0xfe82, 0xfe84, 0xfe86, 0xfe88, 0xfe8a, 0xfe8e, 0xfe90, 0xfe94, 0xfe96,
  0xfe9a, 0xfe9e, 0xfea2, 0xfea6, 0xfeaa, 0xfeac, 0xfeae, 0xfeb0, 0xfeb2,
  0xfeb6, 0xfeba, 0xfebe, 0xfec2, 0xfec6, 0xfeca, 0xfece, 0xfed2, 0xfed6,
  0xfeda, 0xfede, 0xfee2, 0xfee6, 0xfeea, 0xfeee, 0xfef0, 0xfef2, 0xfef4,
  0xfef6, 0xfef8, 0xfefa, 0xfefc,
]);

function isReversedArabicPresentationToken(token) {
  if (!ARABIC_PRESENTATION_RE.test(token)) return false;
  const chars = Array.from(token).filter((ch) => !/[\u064B-\u065F\u0670]/.test(ch));
  if (chars.length < 2) return false;

  const first = chars[0].codePointAt(0);
  const last = chars[chars.length - 1].codePointAt(0);

  // In logical order, Initial forms come at the start and Final forms come at the end.
  // If Initial form is at the end OR Final form is at the start, it is visually reversed!
  if (INITIAL_FORMS.has(last) || FINAL_FORMS.has(first)) {
    return true;
  }
  return false;
}

function fixArabicChunk(rawStr) {
  if (!rawStr) return '';
  if (!ARABIC_RE.test(rawStr)) return rawStr;

  // Fix per whitespace-separated token if encoded in reversed visual Presentation Forms
  let fixed = rawStr;
  if (ARABIC_PRESENTATION_RE.test(rawStr)) {
    const tokens = rawStr.split(/(\s+)/);
    const reversedCount = tokens.filter((t) => isReversedArabicPresentationToken(t)).length;
    const presCount = tokens.filter((t) => ARABIC_PRESENTATION_RE.test(t) && t.trim().length > 1).length;

    if (presCount > 0 && reversedCount >= presCount * 0.5) {
      // Whole visual chunk was stored LTR: reverse tokens & Arabic token characters while keeping numbers/Latin intact
      fixed = tokens
        .reverse()
        .map((tok) => {
          if (!ARABIC_RE.test(tok)) return tok;
          return Array.from(tok).reverse().join('');
        })
        .join('');
    }
  }

  // Normalize Arabic Presentation Forms (U+FB50–U+FEFF) -> standard logical Arabic (U+0621–U+064A)
  return fixed.normalize('NFKC');
}

function isLinePredominantlyRtl(parts) {
  let rtlCount = 0;
  let ltrCount = 0;
  for (const p of parts) {
    if (p.dir === 'rtl') rtlCount += Math.max(1, p.str.trim().length);
    for (const ch of p.str) {
      if (ARABIC_RE.test(ch) || /[\u0590-\u05FF]/.test(ch)) rtlCount++;
      else if (/[A-Za-z]/.test(ch)) ltrCount++;
    }
  }
  return rtlCount > ltrCount;
}

function maybeUnreverseStandardArabicLine(line) {
  if (!ARABIC_RE.test(line)) return line;
  const words = line.split(/\s+/).filter((w) => ARABIC_RE.test(w) && w.length >= 3);
  if (words.length < 2) return line;

  let forwardScore = 0;
  let reversedScore = 0;
  for (const w of words) {
    const clean = w.replace(/[^\u0621-\u064A]/g, '');
    if (clean.length < 2) continue;
    // In real Arabic, 'ة' (taa marbuta) and 'ى' (alef maqsura) almost NEVER start a word,
    // and 'ال' frequently starts words whereas reversed 'لا' ends them.
    if (clean.endsWith('ة') || clean.endsWith('ى')) forwardScore += 2;
    if (clean.startsWith('ة') || clean.startsWith('ى')) reversedScore += 3;
    if (clean.startsWith('ال')) forwardScore += 2;
    if (clean.endsWith('لا') && !clean.startsWith('ال')) reversedScore += 2;
    if (/^(في|من|على|إلى|عن|هذا|هذه|التي|الذي|كان|أن|إن)$/.test(clean)) forwardScore += 3;
    if (/^(يف|نم|ىلع|ىلإ|نع|اذه|هذه|يتلا|يذلا|ناك|نأ|نإ)$/.test(clean)) reversedScore += 3;
  }

  if (reversedScore > forwardScore + 2) {
    // Flip token order and reverse each Arabic token while preserving numbers/Latin
    return line
      .split(/(\s+)/)
      .reverse()
      .map((tok) => (ARABIC_RE.test(tok) ? Array.from(tok).reverse().join('') : tok))
      .join('')
      .trim();
  }
  return line;
}

function joinLinePartsGeometrically(parts, bodySize) {
  const rtl = isLinePredominantlyRtl(parts);

  // Sort parts in reading order:
  // RTL lines: rightmost X first (descending x + width)
  // LTR lines: leftmost X first (ascending x)
  const sorted = [...parts].sort((a, b) => {
    if (rtl) return (b.x + b.width) - (a.x + a.width);
    return a.x - b.x;
  });

  // Only insert a space when there is a real horizontal gap between items
  // (critical for Arabic PDFs where connected letters/ligatures are emitted as adjacent zero-gap items!)
  const spaceGapThreshold = Math.max(1.6, bodySize * 0.16);
  let out = '';
  let prev = null;

  for (const part of sorted) {
    const chunk = fixArabicChunk(part.str);
    if (!chunk) continue;

    if (!prev) {
      out = chunk;
    } else {
      const gap = rtl
        ? prev.x - (part.x + part.width)
        : part.x - (prev.x + prev.width);

      const alreadyHasSpace = /\s$/.test(out) || /^\s/.test(chunk);
      const needsSpace = !alreadyHasSpace && gap > spaceGapThreshold;

      out += (needsSpace ? ' ' : '') + chunk;
    }
    prev = part;
  }

  const normalized = out
    .replace(/[ \t]+/g, ' ')
    .replace(/\s+([،؛؟.,!?:;])/g, '$1')
    .trim();

  return rtl ? maybeUnreverseStandardArabicLine(normalized) : normalized;
}

async function renderPdfCoverThumbnail(pdfDoc) {
  try {
    const page = await pdfDoc.getPage(1);
    const baseViewport = page.getViewport({ scale: 1 });
    const targetWidth = 300;
    const scale = Math.min(1.5, targetWidth / Math.max(1, baseViewport.width));
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    return canvas.toDataURL('image/jpeg', 0.82);
  } catch {
    return null;
  }
}

function reconstructPageText(textContent) {
  const items = (textContent?.items || []).filter(
    (it) => typeof it.str === 'string' && it.str.length > 0
  );
  if (items.length === 0) return '';

  // Estimate median font height on the page for heading & paragraph gap detection
  const heights = items
    .map((it) => Math.abs(it.height || it.transform?.[3] || it.transform?.[0] || 12))
    .filter((h) => h > 2)
    .sort((a, b) => a - b);
  const bodySize = heights.length ? heights[Math.floor(heights.length * 0.5)] : 12;

  // Group text items into visual lines by Y coordinate (sorted top-to-bottom: highest Y first)
  const lines = [];

  for (const it of items) {
    const x = it.transform?.[4] ?? 0;
    const y = it.transform?.[5] ?? 0;
    const h = Math.abs(it.height || it.transform?.[3] || it.transform?.[0] || bodySize);
    const width = Math.max(0, Number(it.width) || 0);
    const tolerance = Math.max(2.5, h * 0.48);

    // Find an existing line within Y tolerance (important when PDF emits items out of vertical order)
    let matchedLine = null;
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 8); i--) {
      if (Math.abs(y - lines[i].y) <= tolerance) {
        matchedLine = lines[i];
        break;
      }
    }

    const part = { x, y, width, height: h, str: it.str, dir: it.dir || '' };
    if (!matchedLine) {
      lines.push({ y, height: h, parts: [part] });
    } else {
      matchedLine.height = Math.max(matchedLine.height, h);
      matchedLine.parts.push(part);
    }
  }

  // Sort visual lines top-to-bottom (higher PDF Y coordinate = higher on page)
  lines.sort((a, b) => b.y - a.y);

  // Merge parts within each line and combine lines into paragraphs
  const blocks = [];
  let paraBuffer = '';
  let prevY = null;
  let prevHeight = bodySize;

  const flushPara = () => {
    const cleaned = paraBuffer.replace(/[ \t]+/g, ' ').trim();
    if (cleaned) blocks.push(cleaned);
    paraBuffer = '';
  };

  for (const line of lines) {
    const text = joinLinePartsGeometrically(line.parts, bodySize);
    if (!text) continue;

    // Skip isolated standalone page numbers (Latin or Arabic-Indic digits)
    if (/^[-–—\s]*[\d\u0660-\u0669]{1,4}[-–—\s]*$/.test(text)) {
      prevY = line.y;
      continue;
    }

    const isHeading = line.height >= bodySize * 1.28 && text.length < 110;
    const yGap = prevY !== null ? Math.abs(prevY - line.y) : 0;
    const isParagraphBreak = prevY !== null && yGap > Math.max(prevHeight, line.height) * 1.65;

    if (isHeading) {
      flushPara();
      blocks.push(`## ${text}`);
    } else {
      if (isParagraphBreak) {
        flushPara();
      }
      if (!paraBuffer) {
        paraBuffer = text;
      } else if (paraBuffer.endsWith('-') && /^[a-z]/.test(text)) {
        paraBuffer = paraBuffer.slice(0, -1) + text;
      } else {
        paraBuffer += ' ' + text;
      }
    }

    prevY = line.y;
    prevHeight = line.height;
  }

  flushPara();
  return blocks.join('\n\n').trim();
}

async function resolvePdfOutline(pdfDoc) {
  try {
    const outline = await pdfDoc.getOutline();
    if (!Array.isArray(outline) || outline.length === 0) return [];

    const entries = [];
    for (const item of outline) {
      let dest = item.dest;
      if (typeof dest === 'string') {
        dest = await pdfDoc.getDestination(dest);
      }
      if (Array.isArray(dest) && dest[0]) {
        try {
          const pageIdx = await pdfDoc.getPageIndex(dest[0]);
          const title = fixArabicChunk((item.title || '').replace(/\s+/g, ' ').trim());
          if (title && Number.isInteger(pageIdx)) {
            entries.push({ title, pageIndex: pageIdx });
          }
        } catch {
          // Ignore unresolvable outline destination
        }
      }
    }

    entries.sort((a, b) => a.pageIndex - b.pageIndex);
    const deduped = [];
    for (const entry of entries) {
      if (deduped.length === 0 || deduped[deduped.length - 1].pageIndex !== entry.pageIndex) {
        deduped.push(entry);
      }
    }
    return deduped;
  } catch {
    return [];
  }
}

function isGarbledArabicEncoding(text = '') {
  if (!text || text.length < 30) return false;
  // Detect legacy Arabic PDFs without /ToUnicode CMap where ASCII punctuation/Latin/digits
  // are fused directly into Arabic letters (e.g. 'ا"ز', 'أ45د', 'ghij@ا', 'ا%$ي')
  const fusedPatterns =
    text.match(/[\u0621-\u064A][!"#$%&'*+,./0-9:;<=>?@A-Za-z[\]\\^_`{|}~]|[!"#$%&'*+,./0-9:;<=>?@A-Za-z[\]\\^_`{|}~][\u0621-\u064A]/g) || [];
  const arabicChars = (text.match(/[\u0621-\u064A]/g) || []).length;
  return arabicChars >= 12 && fusedPatterns.length >= 6 && fusedPatterns.length / arabicChars > 0.14;
}

/**
 * Parses a .pdf File completely client-side using local PDF.js.
 * Preserves a clean Blob copy of the original PDF so the reader displays Original PDF Pages faithfully!
 */
export async function parsePdfFile(file, { autoSplit = true, onProgress } = {}) {
  const report = (stage, page = 0, totalPages = 0) => {
    if (typeof onProgress === 'function') onProgress({ stage, page, totalPages });
  };

  report('Loading PDF engine...', 0, 0);
  const pdfjs = await loadPdfJs();
  const rawBuffer = await file.arrayBuffer();
  // Keep an independent Blob copy BEFORE PDF.js worker potentially detaches the ArrayBuffer
  const storedPdfBlob = new Blob([rawBuffer.slice(0)], { type: 'application/pdf' });
  const data = new Uint8Array(rawBuffer);

  const loadingTask = pdfjs.getDocument({ data, ...PDF_DOC_OPTIONS });
  const pdfDoc = await loadingTask.promise;
  const totalPages = pdfDoc.numPages;

  // 1. Metadata
  let metaInfo = {};
  try {
    const meta = await pdfDoc.getMetadata();
    metaInfo = meta?.info || {};
  } catch {
    // Non-fatal
  }

  const baseName = file.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim();
  const rawMetaTitle =
    metaInfo.Title && !isGarbledArabicEncoding(metaInfo.Title)
      ? fixArabicChunk(metaInfo.Title.trim())
      : '';
  const title = rawMetaTitle || baseName || 'Untitled PDF';
  const rawMetaAuthor =
    metaInfo.Author && !isGarbledArabicEncoding(metaInfo.Author)
      ? fixArabicChunk(metaInfo.Author.trim())
      : '';
  const author = rawMetaAuthor || 'Imported PDF';

  // 2. Cover thumbnail from page 1
  report('Rendering cover preview...', 0, totalPages);
  const coverImage = await renderPdfCoverThumbnail(pdfDoc);

  // 3. Probe first few pages to detect garbled non-Unicode Arabic encoding early (makes import instant!)
  const probeCount = Math.min(totalPages, 5);
  let probeText = '';
  const pageTexts = [];
  let totalChars = 0;

  for (let p = 1; p <= probeCount; p++) {
    report(`Inspecting page ${p} of ${totalPages}...`, p, totalPages);
    const page = await pdfDoc.getPage(p);
    const textContent = await page.getTextContent();
    const pageText = reconstructPageText(textContent);
    pageTexts.push(pageText);
    probeText += '\n' + pageText;
    totalChars += pageText.length;
  }

  const hasGarbledTextLayer = isGarbledArabicEncoding(probeText);

  if (!hasGarbledTextLayer) {
    for (let p = probeCount + 1; p <= totalPages; p++) {
      report(`Extracting page ${p} of ${totalPages}...`, p, totalPages);
      const page = await pdfDoc.getPage(p);
      const textContent = await page.getTextContent();
      const pageText = reconstructPageText(textContent);
      pageTexts.push(pageText);
      totalChars += pageText.length;
    }
  }

  const hasTextLayer = totalChars >= 20 && !hasGarbledTextLayer;

  // 4. Build chapters using PDF Outline -> Heading Detection -> Page Sections
  let chapters = [];
  const outline = autoSplit ? await resolvePdfOutline(pdfDoc) : [];

  if (!hasTextLayer) {
    // Scanned OR legacy non-Unicode Arabic PDF: create clean TOC chapters mapped to PDF pages
    if (outline.length >= 2) {
      chapters = outline.map((o) => ({
        id: generateId('ch'),
        title: o.title,
        content: hasGarbledTextLayer
          ? 'هذا الملف يستخدم ترميز خطوط عربي قديم داخل الـ PDF بدون جدول Unicode، لذلك يتم عرضه في وضع **صفحات الـ PDF الأصلية** بالخط العربي السليم 100%.'
          : 'This PDF contains scanned page images without a text layer. It is displayed in **Original PDF** view.',
      }));
    } else {
      const chunkSize = 10;
      for (let start = 0; start < totalPages; start += chunkSize) {
        const end = Math.min(totalPages, start + chunkSize);
        chapters.push({
          id: generateId('ch'),
          title: `Pages ${start + 1}–${end}`,
          content: hasGarbledTextLayer
            ? 'هذا الملف يستخدم ترميز خطوط عربي قديم داخل الـ PDF بدون جدول Unicode (لذلك النسخ النصي منه يظهر رموزًا عشوائية في أي برنامج). يتم عرضه هنا في وضع **PDF (الصفحات الأصلية)** بخطه العربي السليم 100%.'
            : 'This PDF contains scanned page images without a text layer. Switch to **PDF** view to read the original pages cleanly.',
        });
      }
    }
  } else if (outline.length >= 2) {
    if (outline[0].pageIndex > 0) {
      const frontContent = pageTexts.slice(0, outline[0].pageIndex).filter(Boolean).join('\n\n').trim();
      if (frontContent.length > 40) {
        chapters.push({
          id: generateId('ch'),
          title: 'Front Matter',
          content: frontContent,
        });
      }
    }

    for (let i = 0; i < outline.length; i++) {
      const start = outline[i].pageIndex;
      const end = i + 1 < outline.length ? outline[i + 1].pageIndex : totalPages;
      const content = pageTexts.slice(start, end).filter(Boolean).join('\n\n').trim();
      if (content) {
        chapters.push({
          id: generateId('ch'),
          title: outline[i].title,
          content,
        });
      }
    }
  } else {
    const combinedText = pageTexts.filter(Boolean).join('\n\n');
    const headingSplit = autoSplit
      ? splitTextIntoChapters(combinedText, { autoSplit: true, fallbackTitle: title })
      : [];

    if (headingSplit.length >= 2) {
      chapters = headingSplit;
    } else if (totalPages > 12) {
      const chunkSize = 10;
      for (let start = 0; start < totalPages; start += chunkSize) {
        const end = Math.min(totalPages, start + chunkSize);
        const content = pageTexts.slice(start, end).filter(Boolean).join('\n\n').trim();
        if (content) {
          chapters.push({
            id: generateId('ch'),
            title: `Pages ${start + 1}–${end}`,
            content,
          });
        }
      }
    } else {
      chapters = [
        {
          id: generateId('ch'),
          title: totalPages > 1 ? `${title} (${totalPages} pages)` : title,
          content: combinedText,
        },
      ];
    }
  }

  await pdfDoc.destroy();

  return {
    id: generateId('book'),
    title,
    author,
    category: 'Tech / Book',
    tags: ['PDF', `${totalPages} pages`],
    coverGradient: pickCoverGradient(title),
    coverImage,
    isPdf: true,
    hasTextLayer,
    hasGarbledTextLayer,
    pdfPageCount: totalPages,
    pdfOutline: outline,
    chapters,
    _pdfFile: storedPdfBlob,
  };
}

export async function parseUploadedFile(file, options = {}) {
  const lower = (file.name || '').toLowerCase().trim();
  if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
    return parsePdfFile(file, options);
  }
  if (lower.endsWith('.epub') || file.type === 'application/epub+zip') {
    return parseEpubFile(file);
  }
  if (lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.markdown') || file.type === 'text/plain') {
    return parseTextOrMarkdownFile(file, options);
  }
  throw new Error('Unsupported file format. Please upload a .pdf, .epub, .txt, or .md file.');
}
