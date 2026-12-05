/**
 * Compact, quota-safe IndexedDB catalog cache for LG webOS 4.0 (Chromium 53).
 *
 * Why v2 exists:
 * LG webOS 4.0 enforces a very small IndexedDB origin quota (only a few MiB).
 * Storing verbose duplicated JS objects (`items` + `live` + `movies` + `series`
 * with repeated server URLs and property keys) easily exceeds 30-60 MiB and
 * silently aborts on webOS 4.0, causing a full reload on every app launch.
 *
 * v2 solves this by:
 * 1. Splitting `live`, `movies`, `series`, and `meta` into separate keys so
 *    single-category Sync Now only rewrites one bucket and partial saves survive.
 * 2. Never storing the duplicated `items` array (reconstructed on load).
 * 3. Packing each category into a compact TSV string with deduplicated group
 *    indices, deduplicated image/URL prefixes, and deterministic Xtream stream
 *    URL reconstruction (~85-92% smaller than raw JSON).
 * 4. Handling `tx.onabort` + `db.close()` + automatic tiered slim fallbacks
 *    (`full` -> `slim` -> `minimal` -> `bare`) if webOS 4.0 rejects a write,
 *    plus a guarded `localStorage` fallback if IndexedDB itself is unavailable.
 */

import { buildXtreamStreamUrl, normalizeServerUrl } from './xtreamClient.js';

const DB_NAME = 'asyadtv_cache_db';
const STORE_NAME = 'catalog_store';
const LEGACY_CACHE_KEY = 'active_catalog_v1';

const KEY_META = 'cat_meta_v2';
const CATEGORY_KEYS = {
  live: 'cat_live_v2',
  movies: 'cat_movies_v2',
  series: 'cat_series_v2',
};

const LS_PREFIX = 'asyadtv_ls_cat_v2_';
const LS_META_KEY = LS_PREFIX + 'meta';
const LS_MAX_TOTAL_CHARS = 2400000; // ~2.4 MB cap so localStorage user data stays safe

const MODE_FALLBACKS = {
  live: ['full', 'bare'],
  movies: ['full', 'slim', 'bare'],
  series: ['full', 'slim', 'minimal', 'bare'],
};

let writeChain = Promise.resolve();

function cleanCell(val) {
  if (val === undefined || val === null) return '';
  const s = String(val);
  if (!s) return '';
  return s.replace(/[\t\r\n]+/g, ' ');
}

function extractUrlPrefix(url) {
  if (!url || typeof url !== 'string') return '';
  if (url.indexOf('http://') !== 0 && url.indexOf('https://') !== 0) return '';
  const lastSlash = url.lastIndexOf('/');
  if (lastSlash <= 8) return '';
  return url.slice(0, lastSlash + 1);
}

function buildPrefixTable(urls) {
  const counts = {};
  for (let i = 0; i < urls.length; i += 1) {
    const p = extractUrlPrefix(urls[i]);
    if (p) {
      counts[p] = (counts[p] || 0) + 1;
    }
  }
  const frequent = [];
  const keys = Object.keys(counts);
  for (let i = 0; i < keys.length; i += 1) {
    if (counts[keys[i]] >= 2) {
      frequent.push({ prefix: keys[i], count: counts[keys[i]] });
    }
  }
  frequent.sort(function (a, b) {
    return b.count - a.count;
  });
  const limit = Math.min(frequent.length, 500);
  const prefixes = [];
  const prefixMap = {};
  for (let i = 0; i < limit; i += 1) {
    prefixes.push(frequent[i].prefix);
    prefixMap[frequent[i].prefix] = i;
  }
  return { prefixes, prefixMap };
}

function encodeUrl(url, prefixMap) {
  const cleaned = cleanCell(url);
  if (!cleaned) return '';
  const prefix = extractUrlPrefix(cleaned);
  if (prefix && prefixMap[prefix] !== undefined) {
    return prefixMap[prefix] + '|' + cleaned.slice(prefix.length);
  }
  return '~' + cleaned;
}

function decodeUrl(encoded, prefixes) {
  if (!encoded) return '';
  if (encoded.charAt(0) === '~') {
    return encoded.slice(1);
  }
  const bar = encoded.indexOf('|');
  if (bar > 0) {
    const idx = Number(encoded.slice(0, bar));
    if (prefixes && prefixes[idx] !== undefined) {
      return prefixes[idx] + encoded.slice(bar + 1);
    }
  }
  return encoded;
}

function extractMovieExt(item) {
  if (item && item.ext) return String(item.ext).toLowerCase();
  const raw = (item && (item.rawUrl || item.url)) || '';
  if (raw) {
    const m = raw.match(/\.([a-z0-9]{2,5})(?:\?.*)?$/i);
    if (m && m[1]) return m[1].toLowerCase();
  }
  return 'mp4';
}

function parseMaybeNumber(val) {
  if (!val) return 0;
  return /^\d+$/.test(val) ? Number(val) : val;
}

export function getSourceCacheKey(sourceConfig) {
  if (!sourceConfig || typeof sourceConfig !== 'object') return '';
  if (sourceConfig.mode === 'xtream' && sourceConfig.xtream) {
    const base = normalizeServerUrl(sourceConfig.xtream.serverUrl || '');
    const user = (sourceConfig.xtream.username || '').trim();
    return 'xtream|' + base + '|' + user;
  }
  if (sourceConfig.mode === 'm3u_url' && sourceConfig.m3uUrl) {
    return 'm3u_url|' + String(sourceConfig.m3uUrl).trim();
  }
  if (sourceConfig.mode === 'm3u_file') {
    return 'm3u_file|' + String(sourceConfig.fileName || sourceConfig.label || 'local');
  }
  return '';
}

/**
 * Pack a single category array (`live`, `movies`, or `series`) into a compact
 * TSV-backed payload suitable for LG webOS 4.0 IndexedDB / localStorage.
 */
export function packCatalogSlice(categoryType, items, groups, options = {}) {
  const mode = options.mode || 'full';
  const safeItems = Array.isArray(items) ? items : [];
  const baseGroups = Array.isArray(groups) ? groups : [];
  const officialGroupCount = baseGroups.length;

  const groupList = [];
  const groupIndex = {};
  for (let i = 0; i < baseGroups.length; i += 1) {
    const g = cleanCell(baseGroups[i]);
    if (g && groupIndex[g] === undefined) {
      groupIndex[g] = groupList.length;
      groupList.push(g);
    }
  }

  let isXtreamSlice = safeItems.length > 0;
  for (let i = 0; i < safeItems.length; i += 1) {
    const it = safeItems[i];
    if (
      !it ||
      it.source !== 'xtream' ||
      (categoryType === 'series' ? it.seriesId === undefined : it.streamId === undefined)
    ) {
      isXtreamSlice = false;
      break;
    }
  }
  if (safeItems.length === 0 && options.sourceMode === 'xtream') {
    isXtreamSlice = true;
  }

  const urlsToIndex = [];
  const keepLogo = mode !== 'bare';
  const keepBackdrop = mode === 'full';

  for (let i = 0; i < safeItems.length; i += 1) {
    const it = safeItems[i];
    if (!it) continue;
    const g = cleanCell(it.group);
    if (g && groupIndex[g] === undefined) {
      groupIndex[g] = groupList.length;
      groupList.push(g);
    }
    if (keepLogo && it.logo) urlsToIndex.push(cleanCell(it.logo));
    if (isXtreamSlice) {
      if (categoryType === 'series' && keepBackdrop && it.backdrop) {
        urlsToIndex.push(cleanCell(it.backdrop));
      }
    } else {
      if (it.url) urlsToIndex.push(cleanCell(it.url));
      if (it.rawUrl && it.rawUrl !== it.url) urlsToIndex.push(cleanCell(it.rawUrl));
    }
  }

  const { prefixes, prefixMap } = buildPrefixTable(urlsToIndex);
  const rows = new Array(safeItems.length);

  if (isXtreamSlice && categoryType === 'live') {
    for (let i = 0; i < safeItems.length; i += 1) {
      const it = safeItems[i];
      const gIdx = it.group && groupIndex[cleanCell(it.group)] !== undefined ? groupIndex[cleanCell(it.group)] : '';
      const logo = keepLogo ? encodeUrl(it.logo, prefixMap) : '';
      const epg = keepLogo ? cleanCell(it.epgChannelId) : '';
      const added = it.addedAt ? String(it.addedAt) : '';
      rows[i] =
        cleanCell(it.streamId) + '\t' +
        cleanCell(it.title) + '\t' +
        gIdx + '\t' +
        logo + '\t' +
        epg + '\t' +
        added;
    }
  } else if (isXtreamSlice && categoryType === 'movies') {
    const keepCast = mode === 'full';
    for (let i = 0; i < safeItems.length; i += 1) {
      const it = safeItems[i];
      const gIdx = it.group && groupIndex[cleanCell(it.group)] !== undefined ? groupIndex[cleanCell(it.group)] : '';
      const logo = keepLogo ? encodeUrl(it.logo, prefixMap) : '';
      const rawExt = extractMovieExt(it);
      const ext = rawExt === 'mp4' ? '' : cleanCell(rawExt);
      const rating = cleanCell(it.rating);
      const added = it.addedAt ? String(it.addedAt) : '';
      const cast = keepCast ? cleanCell(it.cast) : '';
      const director = keepCast ? cleanCell(it.director) : '';
      rows[i] =
        cleanCell(it.streamId) + '\t' +
        cleanCell(it.title) + '\t' +
        gIdx + '\t' +
        logo + '\t' +
        ext + '\t' +
        rating + '\t' +
        added + '\t' +
        cast + '\t' +
        director;
    }
  } else if (isXtreamSlice && categoryType === 'series') {
    const keepPlot = mode === 'full';
    const keepCast = mode === 'full' || mode === 'slim';
    const keepRelease = mode !== 'bare';
    for (let i = 0; i < safeItems.length; i += 1) {
      const it = safeItems[i];
      const gIdx = it.group && groupIndex[cleanCell(it.group)] !== undefined ? groupIndex[cleanCell(it.group)] : '';
      const logo = keepLogo ? encodeUrl(it.logo, prefixMap) : '';
      const backdrop = keepBackdrop ? encodeUrl(it.backdrop, prefixMap) : '';
      const plot = keepPlot ? cleanCell(it.plot) : '';
      const cast = keepCast ? cleanCell(it.cast) : '';
      const director = keepCast ? cleanCell(it.director) : '';
      const genre = keepCast ? cleanCell(it.genre) : '';
      const rel = keepRelease ? cleanCell(it.releaseDate) : '';
      const rating = cleanCell(it.rating);
      const added = it.addedAt ? String(it.addedAt) : '';
      rows[i] =
        cleanCell(it.seriesId) + '\t' +
        cleanCell(it.title) + '\t' +
        gIdx + '\t' +
        logo + '\t' +
        backdrop + '\t' +
        plot + '\t' +
        cast + '\t' +
        director + '\t' +
        genre + '\t' +
        rel + '\t' +
        rating + '\t' +
        added;
    }
  } else {
    // M3U (or mixed) slice encoding
    const keepMeta = mode !== 'bare';
    for (let i = 0; i < safeItems.length; i += 1) {
      const it = safeItems[i];
      const gIdx = it.group && groupIndex[cleanCell(it.group)] !== undefined ? groupIndex[cleanCell(it.group)] : '';
      const logo = keepLogo ? encodeUrl(it.logo, prefixMap) : '';
      const urlEnc = encodeUrl(it.url, prefixMap);
      const rawUrlEnc = it.rawUrl && it.rawUrl !== it.url ? encodeUrl(it.rawUrl, prefixMap) : '';
      const tvgId = keepMeta ? cleanCell(it.tvgId) : '';
      const tvgName = keepMeta && it.tvgName && it.tvgName !== it.title ? cleanCell(it.tvgName) : '';
      rows[i] =
        cleanCell(it.id) + '\t' +
        cleanCell(it.title) + '\t' +
        gIdx + '\t' +
        logo + '\t' +
        urlEnc + '\t' +
        rawUrlEnc + '\t' +
        tvgId + '\t' +
        tvgName;
    }
  }

  return {
    v: 2,
    type: categoryType,
    source: isXtreamSlice ? 'xtream' : 'm3u',
    mode,
    groups: groupList,
    officialGroupCount,
    prefixes,
    rows: rows.join('\n'),
  };
}

/**
 * Unpack a v2 compact slice back into full Asyad TV catalog item objects.
 */
export function unpackCatalogSlice(packed, options = {}) {
  if (!packed || typeof packed !== 'object' || packed.v !== 2) {
    return { items: [], groups: [] };
  }

  const categoryType = packed.type || 'live';
  const groups = Array.isArray(packed.groups) ? packed.groups : [];
  const officialCount = typeof packed.officialGroupCount === 'number' ? packed.officialGroupCount : groups.length;
  const officialGroups = groups.slice(0, officialCount);
  const prefixes = Array.isArray(packed.prefixes) ? packed.prefixes : [];
  const rawRows = typeof packed.rows === 'string' && packed.rows.length > 0 ? packed.rows.split('\n') : [];

  const sourceConfig = options.sourceConfig || null;
  const xtreamCreds = options.xtreamCreds || (sourceConfig && sourceConfig.xtream) || null;
  const convertTs = options.convertTs !== undefined ? Boolean(options.convertTs) : true;
  const hasXtreamCreds = Boolean(xtreamCreds && xtreamCreds.serverUrl);

  const items = new Array(rawRows.length);

  if (packed.source === 'xtream' && categoryType === 'live') {
    for (let i = 0; i < rawRows.length; i += 1) {
      const cols = rawRows[i].split('\t');
      const streamId = parseMaybeNumber(cols[0]);
      const gIdx = cols[2] !== '' ? Number(cols[2]) : -1;
      items[i] = {
        id: 'xt_live_' + streamId,
        streamId,
        type: 'live',
        title: cols[1] || 'Live Channel',
        group: (gIdx >= 0 && groups[gIdx]) || 'Live TV',
        logo: decodeUrl(cols[3], prefixes),
        epgChannelId: cols[4] || '',
        addedAt: Number(cols[5]) || 0,
        orderIndex: i,
        url: hasXtreamCreds
          ? buildXtreamStreamUrl(xtreamCreds.serverUrl, xtreamCreds.username, xtreamCreds.password, 'live', streamId, 'ts', convertTs)
          : '',
        rawUrl: hasXtreamCreds
          ? buildXtreamStreamUrl(xtreamCreds.serverUrl, xtreamCreds.username, xtreamCreds.password, 'live', streamId, 'ts', false)
          : '',
        source: 'xtream',
      };
    }
  } else if (packed.source === 'xtream' && categoryType === 'movies') {
    for (let i = 0; i < rawRows.length; i += 1) {
      const cols = rawRows[i].split('\t');
      const streamId = parseMaybeNumber(cols[0]);
      const gIdx = cols[2] !== '' ? Number(cols[2]) : -1;
      const ext = cols[4] || 'mp4';
      items[i] = {
        id: 'xt_movie_' + streamId,
        streamId,
        type: 'movies',
        title: cols[1] || 'Movie',
        group: (gIdx >= 0 && groups[gIdx]) || 'Movies',
        logo: decodeUrl(cols[3], prefixes),
        ext,
        rating: cols[5] || '',
        cast: cols[7] || '',
        director: cols[8] || '',
        addedAt: Number(cols[6]) || 0,
        orderIndex: i,
        url: hasXtreamCreds
          ? buildXtreamStreamUrl(xtreamCreds.serverUrl, xtreamCreds.username, xtreamCreds.password, 'movies', streamId, ext, convertTs)
          : '',
        rawUrl: hasXtreamCreds
          ? buildXtreamStreamUrl(xtreamCreds.serverUrl, xtreamCreds.username, xtreamCreds.password, 'movies', streamId, ext, false)
          : '',
        source: 'xtream',
      };
    }
  } else if (packed.source === 'xtream' && categoryType === 'series') {
    for (let i = 0; i < rawRows.length; i += 1) {
      const cols = rawRows[i].split('\t');
      const seriesId = parseMaybeNumber(cols[0]);
      const gIdx = cols[2] !== '' ? Number(cols[2]) : -1;
      items[i] = {
        id: 'xt_series_' + seriesId,
        seriesId,
        type: 'series',
        title: cols[1] || 'Series',
        group: (gIdx >= 0 && groups[gIdx]) || 'Series',
        logo: decodeUrl(cols[3], prefixes),
        backdrop: decodeUrl(cols[4], prefixes),
        plot: cols[5] || '',
        cast: cols[6] || '',
        director: cols[7] || '',
        genre: cols[8] || '',
        releaseDate: cols[9] || '',
        rating: cols[10] || '',
        addedAt: Number(cols[11]) || 0,
        orderIndex: i,
        source: 'xtream',
        isSeriesContainer: true,
      };
    }
  } else {
    const defaultGroup = categoryType === 'live' ? 'Live TV' : categoryType === 'movies' ? 'Movies' : 'Series';
    for (let i = 0; i < rawRows.length; i += 1) {
      const cols = rawRows[i].split('\t');
      const gIdx = cols[2] !== '' ? Number(cols[2]) : -1;
      const title = cols[1] || 'Channel';
      const url = decodeUrl(cols[4], prefixes);
      const rawUrl = cols[5] ? decodeUrl(cols[5], prefixes) : url;
      items[i] = {
        id: cols[0] || (categoryType + '_' + i),
        type: categoryType,
        title,
        group: (gIdx >= 0 && groups[gIdx]) || defaultGroup,
        logo: decodeUrl(cols[3], prefixes),
        tvgId: cols[6] || '',
        tvgName: cols[7] || title,
        orderIndex: i,
        url,
        rawUrl,
        source: 'm3u',
      };
    }
  }

  return {
    items,
    groups: officialGroups,
  };
}

function openDb() {
  return new Promise(function (resolve, reject) {
    if (typeof window === 'undefined' || !window.indexedDB) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    let req;
    try {
      req = window.indexedDB.open(DB_NAME, 1);
    } catch (e) {
      reject(e);
      return;
    }
    req.onupgradeneeded = function () {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = function () { resolve(req.result); };
    req.onerror = function () { reject(req.error || new Error('IndexedDB open error')); };
    req.onblocked = function () { reject(new Error('IndexedDB blocked')); };
  });
}

function idbGet(db, key) {
  return new Promise(function (resolve) {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      let settled = false;
      const finish = function (val) {
        if (!settled) {
          settled = true;
          resolve(val);
        }
      };
      req.onsuccess = function () { finish(req.result !== undefined ? req.result : null); };
      req.onerror = function () { finish(null); };
      tx.onabort = function () { finish(null); };
      tx.onerror = function () { finish(null); };
    } catch (e) {
      resolve(null);
    }
  });
}

function idbPut(db, key, value) {
  return new Promise(function (resolve) {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      let settled = false;
      const finish = function (res) {
        if (!settled) {
          settled = true;
          resolve(res);
        }
      };
      const req = store.put(value, key);
      req.onerror = function () {
        const err = req.error || tx.error;
        finish({ ok: false, reason: (err && (err.name || err.message)) || 'PutError' });
      };
      tx.oncomplete = function () { finish({ ok: true }); };
      tx.onerror = function () {
        const err = tx.error || req.error;
        finish({ ok: false, reason: (err && (err.name || err.message)) || 'TxError' });
      };
      tx.onabort = function () {
        const err = tx.error || req.error;
        finish({ ok: false, reason: (err && (err.name || err.message)) || 'AbortError' });
      };
    } catch (e) {
      resolve({ ok: false, reason: (e && (e.name || e.message)) || 'Exception' });
    }
  });
}

function idbDeleteKeys(db, keys) {
  return new Promise(function (resolve) {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (let i = 0; i < keys.length; i += 1) {
        store.delete(keys[i]);
      }
      let settled = false;
      const finish = function (ok) {
        if (!settled) {
          settled = true;
          resolve(ok);
        }
      };
      tx.oncomplete = function () { finish(true); };
      tx.onerror = function () { finish(false); };
      tx.onabort = function () { finish(false); };
    } catch (e) {
      resolve(false);
    }
  });
}

function safeCloseDb(db) {
  if (!db) return;
  try {
    db.close();
  } catch (e) {
    /* ignore */
  }
}

function estimateSliceBytes(packed) {
  if (!packed) return 0;
  return (packed.rows ? packed.rows.length : 0) +
    JSON.stringify(packed.groups || []).length +
    JSON.stringify(packed.prefixes || []).length +
    64;
}

async function writeSliceWithFallback(db, categoryType, items, groups, options = {}) {
  const key = CATEGORY_KEYS[categoryType];
  const modes = MODE_FALLBACKS[categoryType] || ['full', 'bare'];
  let lastReason = 'Unknown';

  for (let i = 0; i < modes.length; i += 1) {
    const mode = modes[i];
    const packed = packCatalogSlice(categoryType, items, groups, {
      mode,
      sourceMode: options.sourceMode,
    });
    let res = await idbPut(db, key, packed);
    if (!res.ok && i === 0 && options.deleteBeforeRetry) {
      // On tight LevelDB quotas, deleting the old key frees space before retrying full mode
      await idbDeleteKeys(db, [key]);
      res = await idbPut(db, key, packed);
    }
    if (res.ok) {
      return {
        ok: true,
        mode,
        bytes: estimateSliceBytes(packed),
        count: Array.isArray(items) ? items.length : 0,
      };
    }
    lastReason = res.reason || lastReason;
  }

  return {
    ok: false,
    mode: 'none',
    bytes: 0,
    count: 0,
    reason: lastReason,
  };
}

function clearLocalStorageFallback() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(LS_META_KEY);
    window.localStorage.removeItem(LS_PREFIX + 'live');
    window.localStorage.removeItem(LS_PREFIX + 'movies');
    window.localStorage.removeItem(LS_PREFIX + 'series');
  } catch (e) {
    /* ignore */
  }
}

function saveToLocalStorageFallback(catalogObj, sourceConfig) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { ok: false, reason: 'localStorage unavailable' };
    }
    clearLocalStorageFallback();

    const sourceMode = (sourceConfig && sourceConfig.mode) || 'unknown';
    const categories = ['series', 'live', 'movies'];
    const serialized = {};
    const modes = {};
    let totalChars = 0;

    for (let i = 0; i < categories.length; i += 1) {
      const cat = categories[i];
      const list = (catalogObj && catalogObj[cat]) || [];
      const grps = (catalogObj && catalogObj.groups && catalogObj.groups[cat]) || [];
      const fallbackModes = MODE_FALLBACKS[cat] || ['full', 'bare'];
      let chosenJson = '';
      let chosenMode = '';
      for (let m = 0; m < fallbackModes.length; m += 1) {
        const packed = packCatalogSlice(cat, list, grps, { mode: fallbackModes[m], sourceMode });
        const str = JSON.stringify(packed);
        if (totalChars + str.length <= LS_MAX_TOTAL_CHARS) {
          chosenJson = str;
          chosenMode = fallbackModes[m];
          break;
        }
      }
      if (!chosenJson) {
        clearLocalStorageFallback();
        return { ok: false, reason: 'Exceeds localStorage safety cap' };
      }
      serialized[cat] = chosenJson;
      modes[cat] = chosenMode;
      totalChars += chosenJson.length;
    }

    const savedAt = Date.now();
    for (let i = 0; i < categories.length; i += 1) {
      window.localStorage.setItem(LS_PREFIX + categories[i], serialized[categories[i]]);
    }
    const meta = {
      v: 2,
      cachedAt: savedAt,
      sourceMode,
      sourceKey: getSourceCacheKey(sourceConfig),
      categories: {
        live: { count: (catalogObj.live || []).length, savedAt, mode: modes.live, bytes: serialized.live.length },
        movies: { count: (catalogObj.movies || []).length, savedAt, mode: modes.movies, bytes: serialized.movies.length },
        series: { count: (catalogObj.series || []).length, savedAt, mode: modes.series, bytes: serialized.series.length },
      },
    };
    window.localStorage.setItem(LS_META_KEY, JSON.stringify(meta));
    return {
      ok: true,
      savedCategories: ['live', 'movies', 'series'],
      modes,
      bytes: totalChars,
      engine: 'localstorage',
    };
  } catch (e) {
    clearLocalStorageFallback();
    return { ok: false, reason: (e && (e.name || e.message)) || 'localStorageError' };
  }
}

function loadFromLocalStorageFallback(options = {}) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const rawMeta = window.localStorage.getItem(LS_META_KEY);
    if (!rawMeta) return null;
    const meta = JSON.parse(rawMeta);
    if (!meta || meta.v !== 2) return null;

    const expectedKey = getSourceCacheKey(options.sourceConfig);
    if (expectedKey && meta.sourceKey && expectedKey !== meta.sourceKey) {
      return null;
    }

    const readSlice = function (cat) {
      const raw = window.localStorage.getItem(LS_PREFIX + cat);
      if (!raw) return { items: [], groups: [] };
      return unpackCatalogSlice(JSON.parse(raw), options);
    };

    const liveRes = readSlice('live');
    const moviesRes = readSlice('movies');
    const seriesRes = readSlice('series');
    const items = liveRes.items.concat(moviesRes.items, seriesRes.items);
    if (items.length === 0) return null;

    return {
      items,
      live: liveRes.items,
      movies: moviesRes.items,
      series: seriesRes.items,
      groups: {
        live: liveRes.groups,
        movies: moviesRes.groups,
        series: seriesRes.groups,
      },
      cachedAt: meta.cachedAt || 0,
      sourceMode: meta.sourceMode || 'unknown',
      engine: 'localstorage',
    };
  } catch (e) {
    return null;
  }
}

function enqueueWrite(fn) {
  const next = writeChain.then(fn, fn);
  writeChain = next.catch(function () { /* keep chain alive */ });
  return next;
}

export function waitForPendingCacheWrites(timeoutMs = 800) {
  return new Promise(function (resolve) {
    let done = false;
    const timer = setTimeout(function () {
      if (!done) {
        done = true;
        resolve();
      }
    }, timeoutMs);
    writeChain.then(function () {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve();
      }
    });
  });
}

export async function loadCachedCatalog(options = {}) {
  const expectedKey = getSourceCacheKey(options.sourceConfig);
  let db = null;
  try {
    db = await openDb();
    const meta = await idbGet(db, KEY_META);
    if (meta && meta.v === 2) {
      if (expectedKey && meta.sourceKey && expectedKey !== meta.sourceKey) {
        return null;
      }
      const [packedLive, packedMovies, packedSeries] = await Promise.all([
        idbGet(db, CATEGORY_KEYS.live),
        idbGet(db, CATEGORY_KEYS.movies),
        idbGet(db, CATEGORY_KEYS.series),
      ]);
      const liveRes = unpackCatalogSlice(packedLive, options);
      const moviesRes = unpackCatalogSlice(packedMovies, options);
      const seriesRes = unpackCatalogSlice(packedSeries, options);
      const items = liveRes.items.concat(moviesRes.items, seriesRes.items);
      if (items.length > 0) {
        return {
          items,
          live: liveRes.items,
          movies: moviesRes.items,
          series: seriesRes.items,
          groups: {
            live: liveRes.groups,
            movies: moviesRes.groups,
            series: seriesRes.groups,
          },
          cachedAt: meta.cachedAt || 0,
          sourceMode: meta.sourceMode || 'unknown',
          engine: 'indexeddb',
        };
      }
    }

    // Legacy v1 fallback (migrates transparently to compact v2 in background)
    const legacy = await idbGet(db, LEGACY_CACHE_KEY);
    if (legacy && Array.isArray(legacy.items) && legacy.items.length > 0) {
      const normalized = {
        items: legacy.items,
        live: Array.isArray(legacy.live) ? legacy.live : [],
        movies: Array.isArray(legacy.movies) ? legacy.movies : [],
        series: Array.isArray(legacy.series) ? legacy.series : [],
        groups: legacy.groups || { live: [], movies: [], series: [] },
        cachedAt: legacy.cachedAt || 0,
        engine: 'indexeddb_v1',
      };
      // Trigger compact v2 migration asynchronously to reclaim webOS 4.0 quota
      saveCachedCatalog(normalized, { sourceConfig: options.sourceConfig });
      return normalized;
    }
  } catch (e) {
    // Fall through to localStorage fallback
  } finally {
    safeCloseDb(db);
  }

  return loadFromLocalStorageFallback(options);
}

export function saveCachedCatalog(catalogObj, options = {}) {
  return enqueueWrite(async function () {
    const sourceConfig = options.sourceConfig || null;
    const sourceMode = (sourceConfig && sourceConfig.mode) || 'unknown';
    const sourceKey = getSourceCacheKey(sourceConfig);
    const savedAt = Date.now();
    let db = null;

    try {
      db = await openDb();
      // Free old bloated v1 blob & previous slices first so LevelDB stays under tight webOS 4.0 quota
      await idbDeleteKeys(db, [
        LEGACY_CACHE_KEY,
        KEY_META,
        CATEGORY_KEYS.live,
        CATEGORY_KEYS.movies,
        CATEGORY_KEYS.series,
      ]);

      // Write smallest/richest slices first (`series`, `live`, then `movies`)
      const order = ['series', 'live', 'movies'];
      const results = {};
      const savedCategories = [];
      const modes = {};
      let totalBytes = 0;
      let firstReason = '';

      for (let i = 0; i < order.length; i += 1) {
        const cat = order[i];
        const list = (catalogObj && catalogObj[cat]) || [];
        const grps = (catalogObj && catalogObj.groups && catalogObj.groups[cat]) || [];
        const res = await writeSliceWithFallback(db, cat, list, grps, { sourceMode });
        results[cat] = res;
        if (res.ok) {
          savedCategories.push(cat);
          modes[cat] = res.mode;
          totalBytes += res.bytes;
        } else if (!firstReason) {
          firstReason = res.reason || 'WriteFailed';
        }
      }

      if (savedCategories.length > 0) {
        const meta = {
          v: 2,
          cachedAt: savedAt,
          sourceMode,
          sourceKey,
          categories: {
            live: {
              count: results.live.count,
              savedAt,
              mode: results.live.mode,
              bytes: results.live.bytes,
            },
            movies: {
              count: results.movies.count,
              savedAt,
              mode: results.movies.mode,
              bytes: results.movies.bytes,
            },
            series: {
              count: results.series.count,
              savedAt,
              mode: results.series.mode,
              bytes: results.series.bytes,
            },
          },
        };
        const metaRes = await idbPut(db, KEY_META, meta);
        if (metaRes.ok) {
          clearLocalStorageFallback();
          return {
            ok: savedCategories.length === 3,
            partial: savedCategories.length < 3,
            savedCategories,
            modes,
            bytes: totalBytes,
            engine: 'indexeddb',
            reason: firstReason || '',
          };
        }
        firstReason = metaRes.reason || firstReason;
      }

      safeCloseDb(db);
      db = null;
      const lsRes = saveToLocalStorageFallback(catalogObj, sourceConfig);
      if (lsRes.ok) return lsRes;
      return {
        ok: false,
        savedCategories,
        modes,
        bytes: totalBytes,
        engine: 'indexeddb',
        reason: firstReason || lsRes.reason || 'QuotaExceededError',
      };
    } catch (e) {
      safeCloseDb(db);
      db = null;
      const lsRes = saveToLocalStorageFallback(catalogObj, sourceConfig);
      if (lsRes.ok) return lsRes;
      return {
        ok: false,
        savedCategories: [],
        modes: {},
        bytes: 0,
        engine: 'none',
        reason: (e && (e.name || e.message)) || lsRes.reason || 'StorageUnavailable',
      };
    } finally {
      safeCloseDb(db);
    }
  });
}

/**
 * Fast single-category cache update used by Home Screen "Sync Now" buttons.
 * Rewrites ONLY the synced category key + metadata without touching other buckets.
 */
export function saveCachedCategory(categoryType, items, groups, options = {}) {
  return enqueueWrite(async function () {
    if (!CATEGORY_KEYS[categoryType]) {
      return { ok: false, reason: 'Invalid category' };
    }
    const sourceConfig = options.sourceConfig || null;
    const sourceMode = (sourceConfig && sourceConfig.mode) || 'unknown';
    const sourceKey = getSourceCacheKey(sourceConfig);
    const savedAt = Date.now();
    let db = null;

    try {
      db = await openDb();
      // Remove legacy v1 blob if it still exists so space is reclaimed
      await idbDeleteKeys(db, [LEGACY_CACHE_KEY]);

      const sliceRes = await writeSliceWithFallback(db, categoryType, items, groups, {
        sourceMode,
        deleteBeforeRetry: true,
      });
      if (!sliceRes.ok) {
        return {
          ok: false,
          mode: 'none',
          bytes: 0,
          engine: 'indexeddb',
          reason: sliceRes.reason || 'QuotaExceededError',
        };
      }

      const prevMeta = (await idbGet(db, KEY_META)) || {};
      const prevCats = (prevMeta && prevMeta.categories) || {};
      const nextMeta = {
        v: 2,
        cachedAt: savedAt,
        sourceMode,
        sourceKey: sourceKey || prevMeta.sourceKey || '',
        categories: Object.assign(
          {
            live: { count: 0, savedAt: 0, mode: 'none', bytes: 0 },
            movies: { count: 0, savedAt: 0, mode: 'none', bytes: 0 },
            series: { count: 0, savedAt: 0, mode: 'none', bytes: 0 },
          },
          prevCats,
          {
            [categoryType]: {
              count: sliceRes.count,
              savedAt,
              mode: sliceRes.mode,
              bytes: sliceRes.bytes,
            },
          }
        ),
      };

      const metaRes = await idbPut(db, KEY_META, nextMeta);
      return {
        ok: metaRes.ok,
        mode: sliceRes.mode,
        bytes: sliceRes.bytes,
        engine: 'indexeddb',
        reason: metaRes.ok ? '' : (metaRes.reason || 'MetaWriteFailed'),
      };
    } catch (e) {
      return {
        ok: false,
        mode: 'none',
        bytes: 0,
        engine: 'none',
        reason: (e && (e.name || e.message)) || 'StorageUnavailable',
      };
    } finally {
      safeCloseDb(db);
    }
  });
}

export function clearCachedCatalog() {
  return enqueueWrite(async function () {
    clearLocalStorageFallback();
    let db = null;
    try {
      db = await openDb();
      return await idbDeleteKeys(db, [
        LEGACY_CACHE_KEY,
        KEY_META,
        CATEGORY_KEYS.live,
        CATEGORY_KEYS.movies,
        CATEGORY_KEYS.series,
      ]);
    } catch (e) {
      return false;
    } finally {
      safeCloseDb(db);
    }
  });
}
