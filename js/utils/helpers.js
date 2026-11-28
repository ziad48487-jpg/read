// Utility helpers: IDs, formatting, debouncing, cover palettes

export const BOOK_CATEGORIES = [
  'Chinese Novel',
  'Korean Novel',
  'Fantasy',
  'Tech / Book',
  'Article',
  'Other',
];

const COVER_PALETTES = [
  ['#1e293b', '#4338ca'], // Indigo Slate
  ['#2c1b18', '#9a5b25'], // Warm Copper
  ['#14332b', '#0f766e'], // Jade Meridian
  ['#2e1a36', '#7e22ce'], // Astral Plum
  ['#1f2937', '#b45309'], // Midnight Amber
  ['#1e3a5f', '#0284c7'], // Deep Ocean
  ['#3b1d2a', '#be123c'], // Crimson Ink
  ['#1c252c', '#334155'], // Charcoal Steel
];

export function generateId(prefix = 'id') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function debounce(fn, delay = 250) {
  let timer = null;
  const debounced = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
  debounced.cancel = () => clearTimeout(timer);
  debounced.flush = (...args) => {
    clearTimeout(timer);
    fn(...args);
  };
  return debounced;
}

export function pickCoverGradient(seedText = '') {
  let hash = 0;
  for (let i = 0; i < seedText.length; i++) {
    hash = (hash * 31 + seedText.charCodeAt(i)) >>> 0;
  }
  const [from, to] = COVER_PALETTES[hash % COVER_PALETTES.length];
  return `linear-gradient(150deg, ${from} 0%, ${to} 100%)`;
}

export function getMonogram(title = 'B') {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'BK';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export function formatRelativeTime(timestamp) {
  if (!timestamp) return 'Not started';
  const diffSec = Math.floor((Date.now() - timestamp) / 1000);
  if (diffSec < 45) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(timestamp).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: diffDay > 300 ? 'numeric' : undefined,
  });
}

export function countWords(text = '') {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).length;
}

export function estimateReadingMinutes(chapters = []) {
  const totalWords = chapters.reduce((sum, ch) => sum + countWords(ch.content || ''), 0);
  return Math.max(1, Math.round(totalWords / 230));
}

export function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

export async function copyToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return true;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.left = '-9999px';
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(area);
  return ok;
}
