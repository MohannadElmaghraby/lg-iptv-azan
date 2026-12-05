/**
 * Ultra-lightweight, zero-lag IndexedDB catalog cache for LG webOS 4.0 (Chromium 53).
 *
 * Design principles for 2018 LG OLED E8 (slow ARM CPU + tight IndexedDB quota):
 * 1. ZERO synchronous JS packing/regex/URL loops — passes plain JS arrays straight to
 *    Chromium's native C++ Structured Clone so the Home Screen never lags or freezes.
 * 2. NEVER writes catalog data to synchronous `localStorage` (cleans up any leftover
 *    v2 localStorage keys automatically on startup).
 * 3. NEVER stores the duplicated `items` array (reconstructed via `.concat()` on load,
 *    cutting IndexedDB storage in half immediately with zero CPU overhead).
 * 4. Splits `live`, `movies`, `series`, and `meta` into 4 separate IndexedDB keys so
 *    each transaction is small and Home Screen "Sync Now" only rewrites 1 category.
 * 5. Handles `tx.onabort` + `tx.onerror` + `db.close()` cleanly, and never runs
 *    background migrations while the user is navigating the Home Screen.
 */

import { normalizeServerUrl } from './xtreamClient.js';

const DB_NAME = 'asyadtv_cache_db';
const STORE_NAME = 'catalog_store';

const LEGACY_KEYS = [
  'active_catalog_v1',
  'cat_meta_v2',
  'cat_live_v2',
  'cat_movies_v2',
  'cat_series_v2',
];

const KEY_META = 'cat_meta_v3';
const CATEGORY_KEYS = {
  live: 'cat_live_v3',
  movies: 'cat_movies_v3',
  series: 'cat_series_v3',
};

const OLD_LS_KEYS = [
  'asyadtv_ls_cat_v2_meta',
  'asyadtv_ls_cat_v2_live',
  'asyadtv_ls_cat_v2_movies',
  'asyadtv_ls_cat_v2_series',
];

let writeChain = Promise.resolve();

function cleanupOldLocalStorageCatalog() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    for (let i = 0; i < OLD_LS_KEYS.length; i += 1) {
      if (window.localStorage.getItem(OLD_LS_KEYS[i]) !== null) {
        window.localStorage.removeItem(OLD_LS_KEYS[i]);
      }
    }
  } catch (e) {
    /* ignore */
  }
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

function safeCloseDb(db) {
  if (!db) return;
  try {
    db.close();
  } catch (e) {
    /* ignore */
  }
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
  // Always clean up any old v2 localStorage fallback keys so localStorage stays tiny and instant
  cleanupOldLocalStorageCatalog();

  const expectedKey = getSourceCacheKey(options.sourceConfig);
  let db = null;
  try {
    db = await openDb();
    const meta = await idbGet(db, KEY_META);
    if (meta && meta.v === 3) {
      if (expectedKey && meta.sourceKey && expectedKey !== meta.sourceKey) {
        return null;
      }
      const [liveRec, moviesRec, seriesRec] = await Promise.all([
        idbGet(db, CATEGORY_KEYS.live),
        idbGet(db, CATEGORY_KEYS.movies),
        idbGet(db, CATEGORY_KEYS.series),
      ]);
      const live = liveRec && Array.isArray(liveRec.items) ? liveRec.items : [];
      const movies = moviesRec && Array.isArray(moviesRec.items) ? moviesRec.items : [];
      const series = seriesRec && Array.isArray(seriesRec.items) ? seriesRec.items : [];
      const items = live.concat(movies, series);
      if (items.length > 0) {
        const expected = (meta && meta.expectedCounts) || {};
        const missingCategories = [];
        if ((expected.live || 0) > 0 && live.length === 0) missingCategories.push('live');
        if ((expected.movies || 0) > 0 && movies.length === 0) missingCategories.push('movies');
        if ((expected.series || 0) > 0 && series.length === 0) missingCategories.push('series');
        return {
          items,
          live,
          movies,
          series,
          groups: {
            live: (liveRec && Array.isArray(liveRec.groups)) ? liveRec.groups : [],
            movies: (moviesRec && Array.isArray(moviesRec.groups)) ? moviesRec.groups : [],
            series: (seriesRec && Array.isArray(seriesRec.groups)) ? seriesRec.groups : [],
          },
          cachedAt: meta.cachedAt || 0,
          missingCategories,
        };
      }
    }

    // Legacy v1 fallback (read-only: zero background write on startup so Home Screen never lags)
    const legacy = await idbGet(db, 'active_catalog_v1');
    if (legacy && Array.isArray(legacy.items) && legacy.items.length > 0) {
      return {
        items: legacy.items,
        live: Array.isArray(legacy.live) ? legacy.live : [],
        movies: Array.isArray(legacy.movies) ? legacy.movies : [],
        series: Array.isArray(legacy.series) ? legacy.series : [],
        groups: legacy.groups || { live: [], movies: [], series: [] },
        cachedAt: legacy.cachedAt || 0,
        missingCategories: [],
      };
    }

    return null;
  } catch (e) {
    return null;
  } finally {
    safeCloseDb(db);
  }
}

export function saveCachedCatalog(catalogObj, options = {}) {
  return enqueueWrite(async function () {
    cleanupOldLocalStorageCatalog();
    const sourceConfig = options.sourceConfig || null;
    const sourceKey = getSourceCacheKey(sourceConfig);
    const savedAt = Date.now();
    let db = null;

    try {
      db = await openDb();
      // Remove any legacy bloated v1/v2 keys first to reclaim webOS 4.0 quota
      await idbDeleteKeys(db, LEGACY_KEYS);

      const order = ['series', 'live', 'movies'];
      const savedCategories = [];
      let firstReason = '';
      const expectedCounts = {
        live: (catalogObj && Array.isArray(catalogObj.live)) ? catalogObj.live.length : 0,
        movies: (catalogObj && Array.isArray(catalogObj.movies)) ? catalogObj.movies.length : 0,
        series: (catalogObj && Array.isArray(catalogObj.series)) ? catalogObj.series.length : 0,
      };

      for (let i = 0; i < order.length; i += 1) {
        const cat = order[i];
        const payload = {
          items: (catalogObj && Array.isArray(catalogObj[cat])) ? catalogObj[cat] : [],
          groups: (catalogObj && catalogObj.groups && Array.isArray(catalogObj.groups[cat]))
            ? catalogObj.groups[cat]
            : [],
        };
        let res = await idbPut(db, CATEGORY_KEYS[cat], payload);
        if (!res.ok) {
          // If quota is tight, delete old bucket and retry once
          await idbDeleteKeys(db, [CATEGORY_KEYS[cat]]);
          res = await idbPut(db, CATEGORY_KEYS[cat], payload);
        }
        if (res.ok) {
          savedCategories.push(cat);
        } else if (!firstReason) {
          firstReason = res.reason || 'WriteFailed';
        }
      }

      if (savedCategories.length === 0) {
        return {
          ok: false,
          partial: false,
          savedCategories: [],
          reason: firstReason || 'QuotaExceededError',
        };
      }

      const metaRes = await idbPut(db, KEY_META, {
        v: 3,
        cachedAt: savedAt,
        sourceKey,
        savedCategories,
        expectedCounts,
      });

      return {
        ok: metaRes.ok && savedCategories.length === 3,
        partial: metaRes.ok && savedCategories.length < 3,
        savedCategories,
        reason: metaRes.ok ? firstReason : (metaRes.reason || firstReason || 'MetaWriteFailed'),
      };
    } catch (e) {
      return {
        ok: false,
        partial: false,
        savedCategories: [],
        reason: (e && (e.name || e.message)) || 'StorageUnavailable',
      };
    } finally {
      safeCloseDb(db);
    }
  });
}

export function saveCachedCategory(categoryType, items, groups, options = {}) {
  return enqueueWrite(async function () {
    if (!CATEGORY_KEYS[categoryType]) {
      return { ok: false, reason: 'Invalid category' };
    }
    cleanupOldLocalStorageCatalog();
    const sourceConfig = options.sourceConfig || null;
    const sourceKey = getSourceCacheKey(sourceConfig);
    const savedAt = Date.now();
    let db = null;

    try {
      db = await openDb();
      await idbDeleteKeys(db, LEGACY_KEYS);

      const safeItems = Array.isArray(items) ? items : [];
      const payload = {
        items: safeItems,
        groups: Array.isArray(groups) ? groups : [],
      };
      let res = await idbPut(db, CATEGORY_KEYS[categoryType], payload);
      if (!res.ok) {
        await idbDeleteKeys(db, [CATEGORY_KEYS[categoryType]]);
        res = await idbPut(db, CATEGORY_KEYS[categoryType], payload);
      }
      if (!res.ok) {
        return { ok: false, reason: res.reason || 'QuotaExceededError' };
      }

      const prevMeta = (await idbGet(db, KEY_META)) || {};
      const prevExpected = (prevMeta && prevMeta.expectedCounts) || { live: 0, movies: 0, series: 0 };
      const metaRes = await idbPut(db, KEY_META, {
        v: 3,
        cachedAt: savedAt,
        sourceKey: sourceKey || prevMeta.sourceKey || '',
        expectedCounts: Object.assign({}, prevExpected, {
          [categoryType]: safeItems.length,
        }),
      });
      return {
        ok: metaRes.ok,
        reason: metaRes.ok ? '' : (metaRes.reason || 'MetaWriteFailed'),
      };
    } catch (e) {
      return {
        ok: false,
        reason: (e && (e.name || e.message)) || 'StorageUnavailable',
      };
    } finally {
      safeCloseDb(db);
    }
  });
}

export function clearCachedCatalog() {
  return enqueueWrite(async function () {
    cleanupOldLocalStorageCatalog();
    let db = null;
    try {
      db = await openDb();
      return await idbDeleteKeys(db, LEGACY_KEYS.concat([
        KEY_META,
        CATEGORY_KEYS.live,
        CATEGORY_KEYS.movies,
        CATEGORY_KEYS.series,
      ]));
    } catch (e) {
      return false;
    } finally {
      safeCloseDb(db);
    }
  });
}
