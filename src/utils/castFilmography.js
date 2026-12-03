import { normalizeSearchText } from './search.js';
import { readStorage, writeStorage } from './storage.js';

const VOD_CAST_CACHE_KEY = 'vod_cast_cache_v1';
const PERSON_FILMOGRAPHY_CACHE_KEY = 'person_filmography_cache_v1';
const MAX_VOD_CAST_ENTRIES = 1500;
const MAX_FILMOGRAPHY_CACHE_ENTRIES = 120;
const FILMOGRAPHY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

let vodCastMemCache = null;
let filmographyMemCache = null;

function getVodCastCache() {
  if (!vodCastMemCache) {
    const raw = readStorage(VOD_CAST_CACHE_KEY, null);
    vodCastMemCache = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  }
  return vodCastMemCache;
}

function getFilmographyCache() {
  if (!filmographyMemCache) {
    const raw = readStorage(PERSON_FILMOGRAPHY_CACHE_KEY, null);
    filmographyMemCache = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  }
  return filmographyMemCache;
}

export function clearCastFilmographyCaches() {
  vodCastMemCache = {};
  filmographyMemCache = {};
}

/**
 * Case-insensitive + Arabic-normalized person name normalization.
 */
export function normalizePersonName(name) {
  if (!name) return '';
  return normalizeSearchText(String(name))
    .replace(/[-–—_./\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Clean IPTV movie/series titles (strip server group prefixes like "EN |", "AR -",
 * quality tags like "4K"/"1080p"/"HD", and trailing years like "(2023)") for exact
 * case-insensitive filmography cross-matching.
 */
export function normalizeMediaTitleForMatch(rawTitle) {
  if (!rawTitle) return '';
  let s = String(rawTitle);
  // Strip common IPTV country/category prefix: "EN | ", "AR - ", "US: ", "TOP - "
  s = s.replace(/^[A-Za-z0-9\u0600-\u06FF]{1,6}\s*[|:\-–]\s+/g, '');
  // Strip bracketed/parenthesized years or tags: (2023), [4K], (HD), (AR)
  s = s.replace(/[\(\[\{][^)\]\}]{1,24}[\)\]\}]/g, ' ');
  // Strip trailing standalone quality/format/year tokens
  s = s.replace(/\b(?:4k|uhd|fhd|hd|sd|hdr|1080p|720p|2160p|web-?dl|bluray|dvdrip|h264|h265|hevc|x264|x265|nf|multi|sub|dub|ar|en|fr)\b/gi, ' ');
  s = s.replace(/\b(?:19\d{2}|20\d{2})\b/g, ' ');
  return normalizeSearchText(s)
    .replace(/['"`’.,:;!?&\-–—_/\\|+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Case-insensitive check whether a person's name appears in a comma/newline-separated
 * cast or director metadata field.
 */
export function personMatchesField(personName, rawField) {
  const target = normalizePersonName(personName);
  if (!target || !rawField) return false;

  const parts = Array.isArray(rawField)
    ? rawField
    : String(rawField).split(/[,،;\n/|]+/);

  for (let i = 0; i < parts.length; i += 1) {
    const candidate = normalizePersonName(parts[i]);
    if (!candidate) continue;
    if (candidate === target) return true;
  }

  // Fallback for multi-word names when a server omits commas between cast names
  if (target.indexOf(' ') !== -1 && target.length >= 5) {
    const fullField = ' ' + normalizePersonName(Array.isArray(rawField) ? rawField.join(' ') : rawField) + ' ';
    if (fullField.indexOf(' ' + target + ' ') !== -1) {
      return true;
    }
  }

  return false;
}

/**
 * Persist cast/director metadata fetched via Xtream get_vod_info so Movies cast searches
 * improve over time even when bulk get_vod_streams omits cast.
 */
export function rememberMovieCredits(item, info) {
  if (!item || !item.id || !info) return;
  const cast = info.cast ? String(info.cast).trim() : '';
  const director = info.director ? String(info.director).trim() : '';
  if (!cast && !director) return;

  const cache = getVodCastCache();
  cache[item.id] = {
    cast,
    director,
    updatedAt: Date.now(),
  };

  const keys = Object.keys(cache);
  if (keys.length > MAX_VOD_CAST_ENTRIES) {
    keys.sort(function (a, b) {
      return ((cache[b] && cache[b].updatedAt) || 0) - ((cache[a] && cache[a].updatedAt) || 0);
    });
    const trimmed = {};
    for (let i = 0; i < MAX_VOD_CAST_ENTRIES; i += 1) {
      trimmed[keys[i]] = cache[keys[i]];
    }
    vodCastMemCache = trimmed;
    writeStorage(VOD_CAST_CACHE_KEY, trimmed);
    return;
  }

  writeStorage(VOD_CAST_CACHE_KEY, cache);
}

function hasNonAscii(str) {
  return /[^\x00-\x7F]/.test(str || '');
}

/**
 * Instantly find all Movies or Series in the local IPTV catalog matching a person's name
 * (case-insensitive + Arabic normalized) across cast & director fields + cached VOD credits.
 * Uses a fast substring pre-filter so non-matching items skip heavy regex normalization.
 */
export function findLocalCatalogItemsByPerson(catalogItems, personName) {
  if (!Array.isArray(catalogItems) || catalogItems.length === 0) return [];
  const normTarget = normalizePersonName(personName);
  if (!normTarget) return [];

  const asciiPreToken = !hasNonAscii(normTarget) ? normTarget.split(' ')[0] : '';
  const vodCache = getVodCastCache();
  const seen = Object.create(null);
  const matches = [];

  for (let i = 0; i < catalogItems.length; i += 1) {
    const it = catalogItems[i];
    if (!it || !it.id || seen[it.id]) continue;

    const cached = vodCache[it.id];
    const castField = it.cast || (cached && cached.cast) || '';
    const directorField = it.director || (cached && cached.director) || '';
    if (!castField && !directorField) continue;

    // Ultra-fast pre-check for Latin names: skip 99%+ of non-matching items before regex/split
    if (asciiPreToken) {
      const castHit = castField && String(castField).toLowerCase().indexOf(asciiPreToken) !== -1;
      const dirHit = directorField && String(directorField).toLowerCase().indexOf(asciiPreToken) !== -1;
      if (!castHit && !dirHit) continue;
    }

    if (
      (castField && personMatchesField(normTarget, castField)) ||
      (directorField && personMatchesField(normTarget, directorField))
    ) {
      seen[it.id] = true;
      matches.push(it);
    }
  }

  matches.sort(function (a, b) {
    return (Number(b.addedAt) || 0) - (Number(a.addedAt) || 0);
  });
  return matches;
}

/**
 * Non-blocking chunked version of findLocalCatalogItemsByPerson so LG webOS 4.0 paints
 * the loading spinner immediately and never freezes the UI thread on 15k+ catalogs.
 */
export function findLocalCatalogItemsByPersonAsync(catalogItems, personName, isCancelled) {
  return new Promise(function (resolve) {
    if (!Array.isArray(catalogItems) || catalogItems.length === 0) {
      resolve([]);
      return;
    }
    const normTarget = normalizePersonName(personName);
    if (!normTarget) {
      resolve([]);
      return;
    }

    const asciiPreToken = !hasNonAscii(normTarget) ? normTarget.split(' ')[0] : '';
    const vodCache = getVodCastCache();
    const seen = Object.create(null);
    const matches = [];
    const CHUNK = 800;
    let idx = 0;

    function step() {
      if (isCancelled && isCancelled()) {
        resolve([]);
        return;
      }
      const end = Math.min(catalogItems.length, idx + CHUNK);
      for (; idx < end; idx += 1) {
        const it = catalogItems[idx];
        if (!it || !it.id || seen[it.id]) continue;

        const cached = vodCache[it.id];
        const castField = it.cast || (cached && cached.cast) || '';
        const directorField = it.director || (cached && cached.director) || '';
        if (!castField && !directorField) continue;

        if (asciiPreToken) {
          const castHit = castField && String(castField).toLowerCase().indexOf(asciiPreToken) !== -1;
          const dirHit = directorField && String(directorField).toLowerCase().indexOf(asciiPreToken) !== -1;
          if (!castHit && !dirHit) continue;
        }

        if (
          (castField && personMatchesField(normTarget, castField)) ||
          (directorField && personMatchesField(normTarget, directorField))
        ) {
          seen[it.id] = true;
          matches.push(it);
        }
      }

      if (idx < catalogItems.length) {
        setTimeout(step, 0);
      } else {
        matches.sort(function (a, b) {
          return (Number(b.addedAt) || 0) - (Number(a.addedAt) || 0);
        });
        resolve(matches);
      }
    }

    setTimeout(step, 16);
  });
}

/**
 * Cross-match a list of filmography titles (English & Arabic) against the user's local
 * IPTV Movies or Series catalog in a single O(N) pass (case-insensitive & tag-stripped).
 */
export function matchFilmographyTitlesToCatalog(catalogItems, titles, existingIdMap) {
  if (!Array.isArray(catalogItems) || catalogItems.length === 0) return [];
  if (!Array.isArray(titles) || titles.length === 0) return [];

  const titleSet = Object.create(null);
  let titleCount = 0;
  for (let t = 0; t < titles.length; t += 1) {
    const clean = normalizeMediaTitleForMatch(titles[t]);
    if (clean.length >= 3) {
      titleSet[clean] = true;
      titleCount += 1;
    }
  }
  if (titleCount === 0) return [];

  const seen = Object.assign(Object.create(null), existingIdMap || {});
  const matches = [];

  for (let i = 0; i < catalogItems.length; i += 1) {
    const it = catalogItems[i];
    if (!it || !it.id || seen[it.id]) continue;
    const cleanTitle = normalizeMediaTitleForMatch(it.title);
    if (cleanTitle.length >= 3 && titleSet[cleanTitle]) {
      seen[it.id] = true;
      matches.push(it);
    }
  }

  matches.sort(function (a, b) {
    return (Number(b.addedAt) || 0) - (Number(a.addedAt) || 0);
  });
  return matches;
}

/**
 * Non-blocking chunked version of matchFilmographyTitlesToCatalog so cross-matching
 * 15,000+ movies against Wikidata filmography titles never drops D-pad frames.
 */
export function matchFilmographyTitlesToCatalogAsync(catalogItems, titles, existingIdMap, isCancelled) {
  return new Promise(function (resolve) {
    if (!Array.isArray(catalogItems) || catalogItems.length === 0 || !Array.isArray(titles) || titles.length === 0) {
      resolve([]);
      return;
    }

    const titleSet = Object.create(null);
    let titleCount = 0;
    for (let t = 0; t < titles.length; t += 1) {
      const clean = normalizeMediaTitleForMatch(titles[t]);
      if (clean.length >= 3) {
        titleSet[clean] = true;
        titleCount += 1;
      }
    }
    if (titleCount === 0) {
      resolve([]);
      return;
    }

    const seen = Object.assign(Object.create(null), existingIdMap || {});
    const matches = [];
    const CHUNK = 700;
    let idx = 0;

    function step() {
      if (isCancelled && isCancelled()) {
        resolve([]);
        return;
      }
      const end = Math.min(catalogItems.length, idx + CHUNK);
      for (; idx < end; idx += 1) {
        const it = catalogItems[idx];
        if (!it || !it.id || seen[it.id]) continue;
        const cleanTitle = normalizeMediaTitleForMatch(it.title);
        if (cleanTitle.length >= 3 && titleSet[cleanTitle]) {
          seen[it.id] = true;
          matches.push(it);
        }
      }

      if (idx < catalogItems.length) {
        setTimeout(step, 0);
      } else {
        matches.sort(function (a, b) {
          return (Number(b.addedAt) || 0) - (Number(a.addedAt) || 0);
        });
        resolve(matches);
      }
    }

    setTimeout(step, 0);
  });
}

function fetchJsonWithTimeout(url, timeoutMs) {
  return new Promise(function (resolve, reject) {
    let settled = false;
    const timer = setTimeout(function () {
      if (!settled) {
        settled = true;
        reject(new Error('timeout'));
      }
    }, timeoutMs || 5000);

    fetch(url)
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(data);
        }
      })
      .catch(function (err) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
  });
}

function hasArabicChars(str) {
  return /[\u0600-\u06FF]/.test(str || '');
}

async function resolveWikidataPersonId(personName) {
  const langs = hasArabicChars(personName) ? ['ar', 'en'] : ['en', 'ar'];
  for (let i = 0; i < langs.length; i += 1) {
    const lang = langs[i];
    const url =
      'https://www.wikidata.org/w/api.php?action=wbsearchentities&search=' +
      encodeURIComponent(personName) +
      '&language=' +
      lang +
      '&uselang=en&type=item&limit=6&format=json&origin=*';
    try {
      const data = await fetchJsonWithTimeout(url, 4500);
      const list = (data && data.search) || [];
      if (list.length === 0) continue;
      // Prefer entities whose description indicates actor/actress/director/filmmaker/television
      for (let j = 0; j < list.length; j += 1) {
        const desc = String(list[j].description || '').toLowerCase();
        if (/(actor|actress|director|filmmaker|screenwriter|producer|comedian|television|cinema|singer|performer)/.test(desc)) {
          return list[j].id;
        }
      }
      return list[0].id;
    } catch (e) {
      // try next lang
    }
  }
  return null;
}

/**
 * Fetch known film & series titles for an actor/actress/director from Wikidata (both EN & AR labels),
 * cached locally for 7 days. Never throws; returns [] if offline.
 */
export async function fetchPersonFilmographyTitles(personName, mediaType) {
  const normKey = normalizePersonName(personName) + ':' + (mediaType === 'series' ? 'series' : 'movies');
  if (!normKey || normKey.indexOf(':') === 0) return [];

  const cache = getFilmographyCache();
  const cached = cache[normKey];
  if (cached && Array.isArray(cached.titles) && (Date.now() - (cached.updatedAt || 0)) < FILMOGRAPHY_TTL_MS) {
    return cached.titles;
  }

  try {
    const qid = await resolveWikidataPersonId(personName);
    if (!qid) return [];

    // Query works where person is cast member (P161) or director (P57)
    // Filter roughly by film (Q11424) for movies or television series (Q5398426) for series, with broad fallback
    const typeFilter =
      mediaType === 'series'
        ? '?work wdt:P31/wdt:P279* wd:Q5398426 .'
        : '?work wdt:P31/wdt:P279* wd:Q11424 .';

    const sparql =
      'SELECT DISTINCT ?labelEn ?labelAr WHERE { ' +
      '{ ?work wdt:P161 wd:' + qid + ' . } UNION { ?work wdt:P57 wd:' + qid + ' . } ' +
      typeFilter + ' ' +
      'OPTIONAL { ?work rdfs:label ?labelEn . FILTER(LANG(?labelEn) = "en") } ' +
      'OPTIONAL { ?work rdfs:label ?labelAr . FILTER(LANG(?labelAr) = "ar") } ' +
      '} LIMIT 250';

    const sparqlUrl =
      'https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(sparql);
    const data = await fetchJsonWithTimeout(sparqlUrl, 5500);
    const bindings = (data && data.results && data.results.bindings) || [];
    const seenTitles = Object.create(null);
    const titles = [];

    for (let i = 0; i < bindings.length; i += 1) {
      const b = bindings[i];
      const enVal = b && b.labelEn && b.labelEn.value;
      const arVal = b && b.labelAr && b.labelAr.value;
      if (enVal && !seenTitles[enVal]) {
        seenTitles[enVal] = true;
        titles.push(enVal);
      }
      if (arVal && !seenTitles[arVal]) {
        seenTitles[arVal] = true;
        titles.push(arVal);
      }
    }

    cache[normKey] = { titles, updatedAt: Date.now() };
    const keys = Object.keys(cache);
    if (keys.length > MAX_FILMOGRAPHY_CACHE_ENTRIES) {
      keys.sort(function (a, b) {
        return ((cache[b] && cache[b].updatedAt) || 0) - ((cache[a] && cache[a].updatedAt) || 0);
      });
      const trimmed = {};
      for (let k = 0; k < MAX_FILMOGRAPHY_CACHE_ENTRIES; k += 1) {
        trimmed[keys[k]] = cache[keys[k]];
      }
      filmographyMemCache = trimmed;
      writeStorage(PERSON_FILMOGRAPHY_CACHE_KEY, trimmed);
    } else {
      writeStorage(PERSON_FILMOGRAPHY_CACHE_KEY, cache);
    }

    return titles;
  } catch (e) {
    return [];
  }
}
