/**
 * Dual-Storage User Data Vault & Backup/Restore for Asyad TV (LG webOS 4.0 / Chromium 53).
 *
 * Why this exists:
 * - On LG webOS TVs, browser `localStorage` can occasionally be evicted independently of
 *   IndexedDB (or vice versa), and a full reinstall / Developer Mode reset wipes local
 *   storage altogether.
 * - This module mirrors all critical small user data (IPTV provider config, Continue Watching,
 *   watch history, Favorites, Pinned Categories, Azan settings, Parent PIN, Kids stars) into a
 *   dedicated IndexedDB database (`asyadtv_userdata_vault_db`) completely isolated from the
 *   large catalog cache (`asyadtv_cache_db`).
 * - Also provides offline JSON Backup/Restore and optional Private GitHub Gist Cloud Backup
 *   so users can recover everything in one click even after a full TV reinstall.
 */

const PREFIX = 'asyadtv_';
const VAULT_DB_NAME = 'asyadtv_userdata_vault_db';
const VAULT_STORE_NAME = 'userdata_store';
const BACKUP_FILE_NAME = 'asyadtv-backup.json';

export const CLOUD_BACKUP_CONFIG_KEY = 'cloud_backup_config_v1';

export const PROTECTED_KEYS = [
  'source_config_v1',
  'last_xtream_v1',
  'convert_ts_m3u8_v1',
  'watch_progress_v1',
  'watch_history_v1',
  'favorites_v1',
  'pinned_categories_v1',
  'azan_settings_v1',
  'kids_parent_pin_v1',
  'kids_stars_v1',
  'kids_active_player_v1',
  'cat_sort_prefs_v1',
  'last_synced_v1',
  CLOUD_BACKUP_CONFIG_KEY,
];

const PROTECTED_SET = Object.create(null);
for (let i = 0; i < PROTECTED_KEYS.length; i += 1) {
  PROTECTED_SET[PROTECTED_KEYS[i]] = true;
}

// Keys included in portable JSON/Cloud backups (excludes GitHub token itself so backups stay safe)
const BACKUP_EXPORT_KEYS = PROTECTED_KEYS.filter(function (k) {
  return k !== CLOUD_BACKUP_CONFIG_KEY;
});

let vaultWriteChain = Promise.resolve();

export function isProtectedKey(key) {
  return Boolean(key && PROTECTED_SET[String(key)]);
}

function enqueueVaultWrite(fn) {
  const next = vaultWriteChain.then(fn, fn);
  vaultWriteChain = next.catch(function () { /* keep chain alive */ });
  return next;
}

export function waitForPendingVaultWrites(timeoutMs) {
  const limit = typeof timeoutMs === 'number' ? timeoutMs : 800;
  return new Promise(function (resolve) {
    let done = false;
    const timer = setTimeout(function () {
      if (!done) {
        done = true;
        resolve();
      }
    }, limit);
    vaultWriteChain.then(function () {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve();
      }
    });
  });
}

function openVaultDb() {
  return new Promise(function (resolve, reject) {
    if (typeof window === 'undefined' || !window.indexedDB) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    let req;
    try {
      req = window.indexedDB.open(VAULT_DB_NAME, 1);
    } catch (e) {
      reject(e);
      return;
    }
    req.onupgradeneeded = function () {
      const db = req.result;
      if (!db.objectStoreNames.contains(VAULT_STORE_NAME)) {
        db.createObjectStore(VAULT_STORE_NAME);
      }
    };
    req.onsuccess = function () { resolve(req.result); };
    req.onerror = function () { reject(req.error || new Error('Vault open error')); };
    req.onblocked = function () { reject(new Error('Vault blocked')); };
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

function vaultGet(db, key) {
  return new Promise(function (resolve) {
    try {
      const tx = db.transaction(VAULT_STORE_NAME, 'readonly');
      const store = tx.objectStore(VAULT_STORE_NAME);
      const req = store.get(key);
      let settled = false;
      const finish = function (val) {
        if (!settled) {
          settled = true;
          resolve(val);
        }
      };
      req.onsuccess = function () {
        finish(req.result !== undefined ? req.result : null);
      };
      req.onerror = function () { finish(null); };
      tx.onabort = function () { finish(null); };
      tx.onerror = function () { finish(null); };
    } catch (e) {
      resolve(null);
    }
  });
}

function vaultPutMany(db, entries) {
  return new Promise(function (resolve) {
    if (!entries || entries.length === 0) {
      resolve(true);
      return;
    }
    try {
      const tx = db.transaction(VAULT_STORE_NAME, 'readwrite');
      const store = tx.objectStore(VAULT_STORE_NAME);
      for (let i = 0; i < entries.length; i += 1) {
        store.put(entries[i].value, entries[i].key);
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

function vaultDeleteMany(db, keys) {
  return new Promise(function (resolve) {
    if (!keys || keys.length === 0) {
      resolve(true);
      return;
    }
    try {
      const tx = db.transaction(VAULT_STORE_NAME, 'readwrite');
      const store = tx.objectStore(VAULT_STORE_NAME);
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

function readRawLocal(key) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { exists: false, value: null };
    }
    const raw = window.localStorage.getItem(PREFIX + key);
    if (raw === null || raw === undefined) {
      return { exists: false, value: null };
    }
    return { exists: true, value: JSON.parse(raw) };
  } catch (e) {
    return { exists: false, value: null };
  }
}

function writeRawLocal(key, value) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return false;
    }
    window.localStorage.setItem(PREFIX + key, JSON.stringify(value));
    return true;
  } catch (e) {
    return false;
  }
}

export function mirrorKeyToVault(key, value) {
  if (!isProtectedKey(key)) return Promise.resolve(false);
  return enqueueVaultWrite(async function () {
    let db = null;
    try {
      db = await openVaultDb();
      return await vaultPutMany(db, [{
        key: String(key),
        value: {
          v: 1,
          updatedAt: Date.now(),
          data: value,
        },
      }]);
    } catch (e) {
      return false;
    } finally {
      safeCloseDb(db);
    }
  });
}

export function deleteKeyFromVault(key) {
  if (!isProtectedKey(key)) return Promise.resolve(false);
  return enqueueVaultWrite(async function () {
    let db = null;
    try {
      db = await openVaultDb();
      return await vaultDeleteMany(db, [String(key)]);
    } catch (e) {
      return false;
    } finally {
      safeCloseDb(db);
    }
  });
}

/**
 * Bidirectional startup sync between `localStorage` and the isolated IndexedDB Vault.
 * - Any protected key missing from `localStorage` but present in the Vault is restored
 *   to `localStorage` immediately (survives webOS `localStorage` clears).
 * - Any protected key present in `localStorage` but missing in the Vault is seeded into
 *   the Vault (protects existing users on first launch after upgrading).
 */
export async function syncVaultWithLocalStorage() {
  const restoredKeys = [];
  const restoredData = {};
  const toSeed = [];
  let db = null;

  try {
    await waitForPendingVaultWrites(400);
    db = await openVaultDb();

    for (let i = 0; i < PROTECTED_KEYS.length; i += 1) {
      const key = PROTECTED_KEYS[i];
      const ls = readRawLocal(key);
      const vaultRec = await vaultGet(db, key);
      const hasVault = Boolean(vaultRec && typeof vaultRec === 'object' && Object.prototype.hasOwnProperty.call(vaultRec, 'data'));

      if (!ls.exists && hasVault) {
        writeRawLocal(key, vaultRec.data);
        restoredKeys.push(key);
        restoredData[key] = vaultRec.data;
      } else if (ls.exists && !hasVault) {
        toSeed.push({
          key,
          value: {
            v: 1,
            updatedAt: Date.now(),
            data: ls.value,
          },
        });
      }
    }

    if (toSeed.length > 0) {
      await vaultPutMany(db, toSeed);
    }

    return {
      ok: true,
      restoredKeys,
      restoredData,
      seededCount: toSeed.length,
    };
  } catch (e) {
    return {
      ok: false,
      restoredKeys: [],
      restoredData: {},
      seededCount: 0,
    };
  } finally {
    safeCloseDb(db);
  }
}

export function getProtectedDataSummary() {
  const src = readRawLocal('source_config_v1');
  const wp = readRawLocal('watch_progress_v1');
  const fav = readRawLocal('favorites_v1');
  const pin = readRawLocal('pinned_categories_v1');
  let pinnedTotal = 0;
  if (pin.exists && pin.value && typeof pin.value === 'object') {
    const sections = ['live', 'movies', 'series'];
    for (let i = 0; i < sections.length; i += 1) {
      if (Array.isArray(pin.value[sections[i]])) {
        pinnedTotal += pin.value[sections[i]].length;
      }
    }
  }
  return {
    hasProvider: Boolean(src.exists && src.value),
    continueCount: wp.exists && Array.isArray(wp.value) ? wp.value.length : 0,
    favoritesCount: fav.exists && Array.isArray(fav.value) ? fav.value.length : 0,
    pinnedCount: pinnedTotal,
  };
}

export function exportBackupSnapshot() {
  const data = {};
  for (let i = 0; i < BACKUP_EXPORT_KEYS.length; i += 1) {
    const key = BACKUP_EXPORT_KEYS[i];
    const ls = readRawLocal(key);
    if (ls.exists) {
      data[key] = ls.value;
    }
  }
  return {
    app: 'asyad-tv',
    schemaVersion: 1,
    exportedAt: Date.now(),
    data,
  };
}

export async function importBackupSnapshot(rawPayload) {
  let payload = rawPayload;
  if (typeof rawPayload === 'string') {
    try {
      payload = JSON.parse(rawPayload);
    } catch (e) {
      return { ok: false, error: 'Invalid JSON backup file.' };
    }
  }

  if (!payload || typeof payload !== 'object' || !payload.data || typeof payload.data !== 'object') {
    return { ok: false, error: 'Not a valid Asyad TV backup file.' };
  }

  const restoredKeys = [];
  const entries = [];
  const data = payload.data;

  for (let i = 0; i < BACKUP_EXPORT_KEYS.length; i += 1) {
    const key = BACKUP_EXPORT_KEYS[i];
    if (Object.prototype.hasOwnProperty.call(data, key) && data[key] !== undefined) {
      writeRawLocal(key, data[key]);
      restoredKeys.push(key);
      entries.push({
        key,
        value: {
          v: 1,
          updatedAt: Date.now(),
          data: data[key],
        },
      });
    }
  }

  if (restoredKeys.length === 0) {
    return { ok: false, error: 'Backup file contained no recognizable Asyad TV settings.' };
  }

  await enqueueVaultWrite(async function () {
    let db = null;
    try {
      db = await openVaultDb();
      return await vaultPutMany(db, entries);
    } catch (e) {
      return false;
    } finally {
      safeCloseDb(db);
    }
  });

  return {
    ok: true,
    restoredKeys,
    summary: getProtectedDataSummary(),
  };
}

export function loadCloudBackupConfig() {
  const res = readRawLocal(CLOUD_BACKUP_CONFIG_KEY);
  if (res.exists && res.value && typeof res.value === 'object') {
    return {
      token: String(res.value.token || ''),
      gistId: String(res.value.gistId || ''),
      lastBackupAt: Number(res.value.lastBackupAt) || 0,
    };
  }
  return { token: '', gistId: '', lastBackupAt: 0 };
}

export function saveCloudBackupConfig(cfg) {
  const safe = {
    token: String((cfg && cfg.token) || '').trim(),
    gistId: String((cfg && cfg.gistId) || '').trim(),
    lastBackupAt: Number(cfg && cfg.lastBackupAt) || 0,
  };
  writeRawLocal(CLOUD_BACKUP_CONFIG_KEY, safe);
  mirrorKeyToVault(CLOUD_BACKUP_CONFIG_KEY, safe);
  return safe;
}

export async function backupToGitHubGist(token, existingGistId) {
  const cleanToken = String(token || '').trim();
  const cleanGistId = String(existingGistId || '').trim();
  if (!cleanToken) {
    return { ok: false, error: 'Enter a GitHub Personal Access Token (gist scope) first.' };
  }

  const snapshot = exportBackupSnapshot();
  const filesPayload = {};
  filesPayload[BACKUP_FILE_NAME] = {
    content: JSON.stringify(snapshot, null, 2),
  };

  const url = cleanGistId
    ? ('https://api.github.com/gists/' + encodeURIComponent(cleanGistId))
    : 'https://api.github.com/gists';
  const method = cleanGistId ? 'PATCH' : 'POST';

  try {
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: 'token ' + cleanToken,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        description: 'Asyad TV Backup (Provider, Continue Watching, Favorites, Pinned Categories)',
        public: false,
        files: filesPayload,
      }),
    });

    if (!res.ok) {
      let msg = 'HTTP ' + res.status;
      try {
        const errJson = await res.json();
        if (errJson && errJson.message) msg = errJson.message;
      } catch (e) { /* ignore */ }
      return { ok: false, error: 'GitHub backup failed: ' + msg };
    }

    const json = await res.json();
    const gistId = (json && json.id) ? String(json.id) : cleanGistId;
    const now = Date.now();
    saveCloudBackupConfig({ token: cleanToken, gistId, lastBackupAt: now });

    return {
      ok: true,
      gistId,
      updatedAt: now,
      summary: getProtectedDataSummary(),
    };
  } catch (err) {
    return {
      ok: false,
      error: 'Cloud backup network error: ' + ((err && err.message) || 'Check TV internet'),
    };
  }
}

export async function restoreFromGitHubGist(token, gistId) {
  const cleanToken = String(token || '').trim();
  const cleanGistId = String(gistId || '').trim();
  if (!cleanGistId) {
    return { ok: false, error: 'Enter your Gist ID to restore from Cloud.' };
  }

  const headers = {
    Accept: 'application/vnd.github+json',
  };
  if (cleanToken) {
    headers.Authorization = 'token ' + cleanToken;
  }

  try {
    const res = await fetch('https://api.github.com/gists/' + encodeURIComponent(cleanGistId), {
      method: 'GET',
      headers,
    });

    if (!res.ok) {
      let msg = 'HTTP ' + res.status;
      try {
        const errJson = await res.json();
        if (errJson && errJson.message) msg = errJson.message;
      } catch (e) { /* ignore */ }
      return { ok: false, error: 'Cloud restore failed: ' + msg };
    }

    const json = await res.json();
    const fileObj = json && json.files && json.files[BACKUP_FILE_NAME];
    if (!fileObj || typeof fileObj.content !== 'string') {
      return { ok: false, error: 'Backup file "' + BACKUP_FILE_NAME + '" was not found in that Gist.' };
    }

    const imported = await importBackupSnapshot(fileObj.content);
    if (!imported.ok) {
      return imported;
    }

    saveCloudBackupConfig({
      token: cleanToken,
      gistId: cleanGistId,
      lastBackupAt: Date.now(),
    });

    return {
      ok: true,
      gistId: cleanGistId,
      restoredKeys: imported.restoredKeys,
      summary: imported.summary,
    };
  } catch (err) {
    return {
      ok: false,
      error: 'Cloud restore network error: ' + ((err && err.message) || 'Check TV internet'),
    };
  }
}
