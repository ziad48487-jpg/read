// Translation service layer with configurable providers & graceful fallback

export const TARGET_LANGUAGES = [
  { code: 'ar', label: 'Arabic (العربية)', dir: 'rtl' },
  { code: 'en', label: 'English', dir: 'ltr' },
  { code: 'zh-CN', label: 'Chinese (中文)', dir: 'ltr' },
  { code: 'ko', label: 'Korean (한국어)', dir: 'ltr' },
  { code: 'ja', label: 'Japanese (日本語)', dir: 'ltr' },
  { code: 'fr', label: 'French (Français)', dir: 'ltr' },
  { code: 'es', label: 'Spanish (Español)', dir: 'ltr' },
  { code: 'de', label: 'German (Deutsch)', dir: 'ltr' },
];

export const TRANSLATION_PROVIDERS = [
  {
    id: 'mymemory',
    label: 'Direct Free API (MyMemory)',
    description: 'CORS-friendly client-side lookup (up to ~500 chars per request). Auto-falls back if offline or rate-limited.',
  },
  {
    id: 'custom',
    label: 'Custom API / Proxy Endpoint',
    description: 'Connect your own LibreTranslate instance or local translation proxy endpoint.',
  },
  {
    id: 'external',
    label: 'External Helper (Google / DeepL)',
    description: 'Zero-network-call mode: prepares clean one-click Google Translate & DeepL links + clipboard copy.',
  },
];

export function getExternalTranslateUrls(text, targetLang = 'ar') {
  const encoded = encodeURIComponent(text);
  const deepLTarget = targetLang.split('-')[0].toUpperCase();
  return {
    google: `https://translate.google.com/?sl=auto&tl=${encodeURIComponent(targetLang)}&text=${encoded}&op=translate`,
    deepl: `https://www.deepl.com/translator#auto/${encodeURIComponent(deepLTarget)}/${encoded}`,
  };
}

function guessSourceLang(text, targetLang) {
  const hasArabic = /[\u0600-\u06FF]/.test(text);
  const hasChinese = /[\u4E00-\u9FFF]/.test(text);
  const hasKorean = /[\uAC00-\uD7AF]/.test(text);
  const hasJapanese = /[\u3040-\u30FF]/.test(text);

  if (hasArabic) return targetLang === 'ar' ? 'en' : 'ar';
  if (hasKorean) return 'ko';
  if (hasJapanese) return 'ja';
  if (hasChinese) return 'zh-CN';
  return targetLang === 'en' ? 'ar' : 'en';
}

async function translateViaMyMemory(text, targetLang) {
  const snippet = text.slice(0, 490);
  const sourceLang = guessSourceLang(snippet, targetLang);
  const langpair = `${sourceLang}|${targetLang}`;
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(snippet)}&langpair=${encodeURIComponent(langpair)}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const translated = data?.responseData?.translatedText;
    if (!translated || data?.responseStatus === 429) {
      throw new Error(data?.responseDetails || 'Rate limit reached');
    }
    return {
      ok: true,
      provider: 'MyMemory API',
      translatedText: translated,
      truncated: text.length > 490,
      externalUrls: getExternalTranslateUrls(text, targetLang),
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function translateViaCustomEndpoint(text, targetLang, endpoint, apiKey) {
  if (!endpoint || !endpoint.trim()) {
    throw new Error('No custom translation endpoint configured yet.');
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey && apiKey.trim()) {
      headers.Authorization = `Bearer ${apiKey.trim()}`;
    }
    const res = await fetch(endpoint.trim(), {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        q: text,
        text,
        source: 'auto',
        target: targetLang,
        format: 'text',
        api_key: apiKey || undefined,
      }),
    });
    if (!res.ok) throw new Error(`Endpoint returned HTTP ${res.status}`);
    const data = await res.json();
    const translated =
      data?.translatedText ||
      data?.translation ||
      data?.data?.translations?.[0]?.translatedText ||
      data?.result;

    if (!translated) {
      throw new Error('Unexpected JSON response shape from custom endpoint.');
    }
    return {
      ok: true,
      provider: 'Custom Endpoint',
      translatedText: String(translated),
      truncated: false,
      externalUrls: getExternalTranslateUrls(text, targetLang),
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Main translation entrypoint. Never throws unhandled errors into the UI:
 * returns a structured result with graceful fallback URLs when network/CORS fails.
 */
export async function translateText(text, config = {}) {
  const cleanText = String(text || '').trim();
  const targetLang = config.targetLang || 'ar';
  const provider = config.provider || 'mymemory';
  const externalUrls = getExternalTranslateUrls(cleanText, targetLang);

  if (!cleanText) {
    return {
      ok: false,
      fallback: true,
      error: 'Select some text first to translate.',
      externalUrls,
    };
  }

  if (provider === 'external') {
    return {
      ok: true,
      fallback: true,
      provider: 'External Helper',
      translatedText: null,
      info: 'External Helper mode is active. Open the pre-filled translation directly in Google Translate or DeepL below, or copy the passage.',
      externalUrls,
    };
  }

  try {
    if (provider === 'custom') {
      return await translateViaCustomEndpoint(
        cleanText,
        targetLang,
        config.customEndpoint,
        config.customApiKey
      );
    }
    return await translateViaMyMemory(cleanText, targetLang);
  } catch (err) {
    const reason =
      err?.name === 'AbortError'
        ? 'Request timed out.'
        : err?.message || 'Network or CORS restriction prevented direct translation.';
    return {
      ok: false,
      fallback: true,
      provider,
      error: `${reason} You can still open this passage directly in Google Translate or DeepL below.`,
      externalUrls,
    };
  }
}
