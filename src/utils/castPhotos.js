/**
 * Free, zero-API-key Cast & Director portrait photo lookup using Wikipedia / Wikimedia REST API
 * (CORS-enabled with origin=*, cached in memory + localStorage for instant repeat loads on LG webOS 4.0).
 */
import { readStorage, writeStorage } from './storage.js';

const CACHE_KEY = 'cast_photos_cache_v1';
const MAX_CACHE_ENTRIES = 250;
const memoryCache = Object.create(null);
let cacheHydrated = false;

function hydrateCache() {
  if (cacheHydrated) return;
  cacheHydrated = true;
  const saved = readStorage(CACHE_KEY, null);
  if (saved && typeof saved === 'object') {
    const keys = Object.keys(saved);
    for (let i = 0; i < keys.length; i += 1) {
      memoryCache[keys[i]] = saved[keys[i]];
    }
  }
}

function persistCache() {
  const keys = Object.keys(memoryCache);
  if (keys.length > MAX_CACHE_ENTRIES) {
    const trimCount = keys.length - MAX_CACHE_ENTRIES;
    for (let i = 0; i < trimCount; i += 1) {
      delete memoryCache[keys[i]];
    }
  }
  writeStorage(CACHE_KEY, memoryCache);
}

function isArabicText(str) {
  return /[\u0600-\u06FF]/.test(str || '');
}

async function queryWikiSummary(lang, title) {
  const slug = encodeURIComponent(String(title).trim().replace(/\s+/g, '_'));
  const url = 'https://' + lang + '.wikipedia.org/api/rest_v1/page/summary/' + slug;
  const res = await fetch(url);
  if (!res.ok) return '';
  const data = await res.json();
  if (data && data.type === 'disambiguation') return '';
  if (data && data.thumbnail && data.thumbnail.source) {
    return data.thumbnail.source;
  }
  return '';
}

async function queryWikiSearchPhoto(lang, name) {
  const url =
    'https://' +
    lang +
    '.wikipedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrlimit=1&prop=pageimages&pithumbsize=240&gsrsearch=' +
    encodeURIComponent(name);
  const res = await fetch(url);
  if (!res.ok) return '';
  const data = await res.json();
  const pages = data && data.query && data.query.pages;
  if (!pages) return '';
  const ids = Object.keys(pages);
  for (let i = 0; i < ids.length; i += 1) {
    const pg = pages[ids[i]];
    if (pg && pg.thumbnail && pg.thumbnail.source) {
      return pg.thumbnail.source;
    }
  }
  return '';
}

export function getCachedPersonPhoto(name) {
  hydrateCache();
  const key = String(name || '').trim().toLowerCase();
  if (!key) return null;
  return Object.prototype.hasOwnProperty.call(memoryCache, key) ? memoryCache[key] : null;
}

export async function fetchPersonPhoto(name) {
  hydrateCache();
  const clean = String(name || '').trim();
  if (!clean) return '';
  const key = clean.toLowerCase();

  if (Object.prototype.hasOwnProperty.call(memoryCache, key)) {
    return memoryCache[key] || '';
  }

  const primaryLang = isArabicText(clean) ? 'ar' : 'en';
  const secondaryLang = primaryLang === 'ar' ? 'en' : 'ar';

  let photoUrl = '';
  try {
    photoUrl = await queryWikiSummary(primaryLang, clean);
    if (!photoUrl) {
      photoUrl = await queryWikiSearchPhoto(primaryLang, clean);
    }
    if (!photoUrl) {
      photoUrl = await queryWikiSummary(secondaryLang, clean);
    }
  } catch (e) {
    photoUrl = '';
  }

  memoryCache[key] = photoUrl || '';
  persistCache();
  return memoryCache[key];
}

/**
 * Fetches portraits for up to 12 cast/crew names in small batches of 4,
 * calling `onUpdate(name, url)` as each portrait arrives so the UI updates smoothly.
 */
export async function fetchCastPhotos(names, onUpdate, isCancelled) {
  if (!Array.isArray(names) || names.length === 0) return;
  const targets = names.slice(0, 12);
  const batchSize = 4;

  for (let i = 0; i < targets.length; i += batchSize) {
    if (isCancelled && isCancelled()) return;
    const slice = targets.slice(i, i + batchSize);
    await Promise.all(
      slice.map(function (personName) {
        return fetchPersonPhoto(personName).then(function (url) {
          if (url && onUpdate && !(isCancelled && isCancelled())) {
            onUpdate(personName, url);
          }
        });
      })
    );
  }
}
