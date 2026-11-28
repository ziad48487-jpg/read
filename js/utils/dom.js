// Safe HTML escaping and clean Markdown/Novel rich-text renderer

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderInlineMarkdown(escapedLine) {
  // Inline code first so we don't style inside code spans
  const codeSpans = [];
  let text = escapedLine.replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeSpans.push(`<code>${code}</code>`) - 1;
    return `\u0000CODE${idx}\u0000`;
  });

  // Bold & italic
  text = text
    .replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__(.+?)__/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\n]+?)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>')
    .replace(/(^|[\s(])_([^_\n]+?)_(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');

  // Restore inline code
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeSpans[Number(idx)]);
  return text;
}

/**
 * Renders chapter content (supports plain novel paragraphs and technical Markdown:
 * headings, fenced code blocks, blockquotes, lists, horizontal rules).
 */
export function renderChapterHtml(rawText = '') {
  const lines = String(rawText).replace(/\r\n?/g, '\n').split('\n');
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // Blank line
    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block ```lang
    if (trimmed.startsWith('```')) {
      const lang = escapeHtml(trimmed.slice(3).trim());
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // consume closing ```
      const langAttr = lang ? ` data-lang="${lang}"` : '';
      html.push(`<pre${langAttr}><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      html.push('<hr />');
      i++;
      continue;
    }

    // Headings (#, ##, ###)
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(4, Math.max(2, headingMatch[1].length + 1));
      html.push(`<h${level}>${renderInlineMarkdown(escapeHtml(headingMatch[2]))}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      const quoteBody = quoteLines
        .map((ql) => renderInlineMarkdown(escapeHtml(ql)))
        .join('<br />');
      html.push(`<blockquote>${quoteBody}</blockquote>`);
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ''));
        i++;
      }
      html.push(
        `<ul>${items.map((it) => `<li>${renderInlineMarkdown(escapeHtml(it))}</li>`).join('')}</ul>`
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      html.push(
        `<ol>${items.map((it) => `<li>${renderInlineMarkdown(escapeHtml(it))}</li>`).join('')}</ol>`
      );
      continue;
    }

    // Regular paragraph (each non-empty line or wrapped block)
    // In web novels, single newlines often separate dialogue lines, so keep each line as a paragraph if it looks like dialogue/novel prose.
    const paraLines = [trimmed];
    i++;
    // Only merge lines if this isn't dialogue and next line continues a soft-wrapped paragraph without markdown markers
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(#{1,4}\s|```|>|[-*+]\s|\d+\.\s|-{3,}|\*{3,})/.test(lines[i].trim()) &&
      !/^[“"'\-—]/.test(lines[i].trim()) &&
      !/^[“"'\-—]/.test(trimmed)
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    html.push(`<p>${renderInlineMarkdown(escapeHtml(paraLines.join(' ')))}</p>`);
  }

  return html.join('\n');
}

/**
 * Applies saved highlights onto rendered chapter container by matching text nodes safely.
 */
export function applyHighlightsToElement(container, notes = []) {
  if (!container || !notes.length) return;
  for (const note of notes) {
    const needle = (note.quote || '').trim();
    if (needle.length < 2) continue;

    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.includes(needle)) return NodeFilter.FILTER_SKIP;
        const parent = node.parentElement;
        if (!parent || parent.closest('pre, code, mark.reader-highlight-mark')) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const targetNode = walker.nextNode();
    if (!targetNode) continue;

    const idx = targetNode.nodeValue.indexOf(needle);
    if (idx === -1) continue;

    const range = document.createRange();
    range.setStart(targetNode, idx);
    range.setEnd(targetNode, idx + needle.length);

    const mark = document.createElement('mark');
    mark.className = 'reader-highlight-mark';
    mark.dataset.noteId = note.id;
    mark.dataset.color = note.color || 'amber';
    if (note.note) mark.title = note.note;
    try {
      range.surroundContents(mark);
    } catch {
      // Ignore cross-node edge cases gracefully
    }
  }
}

export function detectDirection(text = '') {
  const rtlMatches = (text.match(/[\u0600-\u06FF\u0750-\u077F\u0590-\u05FF]/g) || []).length;
  const ltrMatches = (text.match(/[A-Za-z]/g) || []).length;
  return rtlMatches > ltrMatches ? 'rtl' : 'ltr';
}
