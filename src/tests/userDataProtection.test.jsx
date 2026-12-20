import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readStorage, writeStorage, removeStorage } from '../utils/storage.js';
import {
  syncVaultWithLocalStorage,
  waitForPendingVaultWrites,
  exportBackupSnapshot,
  importBackupSnapshot,
  backupToGitHubGist,
  restoreFromGitHubGist,
  saveCloudBackupConfig,
  CLOUD_BACKUP_CONFIG_KEY,
} from '../utils/userDataVault.js';
import SettingsView from '../components/SettingsView.jsx';

function createMemoryIndexedDB() {
  const databases = Object.create(null);

  return {
    _databases: databases,
    open(dbName) {
      const req = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };
      setTimeout(() => {
        const isNew = !databases[dbName];
        if (isNew) databases[dbName] = Object.create(null);
        const stores = databases[dbName];
        const db = {
          objectStoreNames: {
            contains(name) {
              return Boolean(stores[name]);
            },
          },
          createObjectStore(name) {
            if (!stores[name]) stores[name] = new Map();
            return stores[name];
          },
          transaction(storeName) {
            if (!stores[storeName]) stores[storeName] = new Map();
            const map = stores[storeName];
            const tx = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              error: null,
              objectStore() {
                return {
                  get(key) {
                    const getReq = { result: undefined, onsuccess: null, onerror: null };
                    setTimeout(() => {
                      getReq.result = map.has(key) ? JSON.parse(JSON.stringify(map.get(key))) : undefined;
                      if (getReq.onsuccess) getReq.onsuccess();
                      if (tx.oncomplete) tx.oncomplete();
                    }, 0);
                    return getReq;
                  },
                  put(val, key) {
                    const putReq = { onsuccess: null, onerror: null, error: null };
                    map.set(key, JSON.parse(JSON.stringify(val)));
                    return putReq;
                  },
                  delete(key) {
                    map.delete(key);
                  },
                };
              },
            };
            setTimeout(() => {
              if (tx.oncomplete) tx.oncomplete();
            }, 0);
            return tx;
          },
          close() {},
        };
        req.result = db;
        if (isNew && req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      }, 0);
      return req;
    },
  };
}

function findButtonByText(rootEl, matcher) {
  const buttons = rootEl.querySelectorAll('button');
  for (let i = 0; i < buttons.length; i += 1) {
    const txt = (buttons[i].textContent || '').trim();
    if (typeof matcher === 'string' ? txt === matcher : matcher.test(txt)) {
      return buttons[i];
    }
  }
  return null;
}

describe('Dual-Storage User Data Vault, Backup & Protected Provider Settings', () => {
  let originalIdb;
  let container;
  let root;

  beforeEach(() => {
    window.localStorage.clear();
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    originalIdb = window.indexedDB;
    Object.defineProperty(window, 'indexedDB', {
      configurable: true,
      writable: true,
      value: createMemoryIndexedDB(),
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      if (root) root.unmount();
    });
    if (container && container.parentNode) container.parentNode.removeChild(container);
    vi.restoreAllMocks();
    Object.defineProperty(window, 'indexedDB', {
      configurable: true,
      writable: true,
      value: originalIdb,
    });
  });

  it('auto-mirrors protected keys to IndexedDB Vault and recovers them if localStorage is wiped by webOS', async () => {
    const provider = {
      mode: 'xtream',
      xtream: { serverUrl: 'http://tv.example.com:8080', username: 'family', password: 'secret' },
      label: 'Xtream Codes (family)',
    };
    const progress = [
      { id: 'ep_101', type: 'series', title: 'S02E05', seriesId: '55', currentTime: 620, duration: 2400 },
    ];
    const favorites = [{ id: 'ch_1', type: 'live', title: 'beIN Sports 1' }];
    const pinned = { live: ['beIN Sports'], movies: ['Arabic Cinema'], series: [] };

    writeStorage('source_config_v1', provider);
    writeStorage('watch_progress_v1', progress);
    writeStorage('favorites_v1', favorites);
    writeStorage('pinned_categories_v1', pinned);
    await waitForPendingVaultWrites(1000);

    // Simulate LG webOS clearing localStorage while IndexedDB survives
    window.localStorage.clear();
    expect(readStorage('source_config_v1', null)).toBeNull();
    expect(readStorage('watch_progress_v1', [])).toEqual([]);

    const res = await syncVaultWithLocalStorage();
    expect(res.ok).toBe(true);
    expect(res.restoredKeys).toContain('source_config_v1');
    expect(res.restoredKeys).toContain('watch_progress_v1');
    expect(res.restoredKeys).toContain('favorites_v1');
    expect(res.restoredKeys).toContain('pinned_categories_v1');

    expect(readStorage('source_config_v1', null)).toEqual(provider);
    expect(readStorage('watch_progress_v1', [])).toEqual(progress);
    expect(readStorage('favorites_v1', [])).toEqual(favorites);
    expect(readStorage('pinned_categories_v1', null)).toEqual(pinned);
  });

  it('deletes explicitly cleared source from Vault while keeping Continue Watching & Favorites intact', async () => {
    writeStorage('source_config_v1', { mode: 'm3u_url', m3uUrl: 'http://x/list.m3u', label: 'M3U URL' });
    writeStorage('watch_progress_v1', [{ id: 'm1', type: 'movies', title: 'Movie 1', currentTime: 300, duration: 3600 }]);
    await waitForPendingVaultWrites(1000);

    // Intentional user removal of provider source
    removeStorage('source_config_v1');
    await waitForPendingVaultWrites(1000);

    // Even if localStorage clears afterward, removed source stays removed, while Continue Watching recovers
    window.localStorage.clear();
    await syncVaultWithLocalStorage();

    expect(readStorage('source_config_v1', null)).toBeNull();
    expect(readStorage('watch_progress_v1', [])).toHaveLength(1);
  });

  it('exports portable JSON backup without leaking GitHub token and restores everything after full wipe', async () => {
    writeStorage('source_config_v1', { mode: 'xtream', xtream: { serverUrl: 'http://s', username: 'u', password: 'p' }, label: 'Xtream' });
    writeStorage('watch_progress_v1', [{ id: 'ep1', type: 'series', title: 'Ep 1', currentTime: 120, duration: 1000 }]);
    writeStorage('favorites_v1', [{ id: 'f1', type: 'movies', title: 'Fav Movie' }]);
    saveCloudBackupConfig({ token: 'ghp_SUPER_SECRET_TOKEN', gistId: 'abc123', lastBackupAt: 1000 });
    await waitForPendingVaultWrites(1000);

    const snapshot = exportBackupSnapshot();
    expect(snapshot.app).toBe('asyad-tv');
    expect(snapshot.data.source_config_v1.label).toBe('Xtream');
    expect(snapshot.data.watch_progress_v1).toHaveLength(1);
    expect(snapshot.data[CLOUD_BACKUP_CONFIG_KEY]).toBeUndefined();

    // Simulate complete TV reinstall wiping BOTH localStorage and IndexedDB
    window.localStorage.clear();
    Object.defineProperty(window, 'indexedDB', {
      configurable: true,
      writable: true,
      value: createMemoryIndexedDB(),
    });

    const imported = await importBackupSnapshot(JSON.stringify(snapshot));
    expect(imported.ok).toBe(true);
    expect(imported.summary.hasProvider).toBe(true);
    expect(imported.summary.continueCount).toBe(1);
    expect(imported.summary.favoritesCount).toBe(1);
    expect(readStorage('source_config_v1', null).label).toBe('Xtream');
  });

  it('backs up to and restores from a private GitHub Gist', async () => {
    writeStorage('source_config_v1', { mode: 'm3u_url', m3uUrl: 'http://my.tv/p.m3u', label: 'My TV' });
    writeStorage('watch_progress_v1', [{ id: 'm9', type: 'movies', title: 'Film 9', currentTime: 400, duration: 5000 }]);
    let savedGistBody = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts) => {
      if (opts && opts.method === 'POST') {
        savedGistBody = JSON.parse(opts.body);
        expect(savedGistBody.public).toBe(false);
        return {
          ok: true,
          status: 201,
          json: async () => ({ id: 'gist_999' }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'gist_999',
          files: {
            'asyadtv-backup.json': {
              content: savedGistBody.files['asyadtv-backup.json'].content,
            },
          },
        }),
      };
    });

    const bRes = await backupToGitHubGist('ghp_testtoken', '');
    expect(bRes.ok).toBe(true);
    expect(bRes.gistId).toBe('gist_999');

    window.localStorage.clear();
    const rRes = await restoreFromGitHubGist('ghp_testtoken', 'gist_999');
    expect(rRes.ok).toBe(true);
    expect(readStorage('source_config_v1', null).label).toBe('My TV');
    expect(readStorage('watch_progress_v1', [])).toHaveLength(1);
  });

  it('SettingsView hides provider credentials and Clear button behind Parent PIN + 2-step confirmation when configured', () => {
    const onClearCatalog = vi.fn();
    act(() => {
      root.render(
        <SettingsView
          sourceConfig={{
            mode: 'xtream',
            xtream: { serverUrl: 'http://tv.test:8080', username: 'user1', password: 'pw1' },
            label: 'Xtream Codes (user1)',
          }}
          catalog={{ live: [1, 2], movies: [1, 2, 3], series: [1] }}
          parentPin="2468"
          convertTsToM3u8={true}
          loadingSource={false}
          sourceStatus={null}
          onToggleConvertTs={vi.fn()}
          onLoadM3uUrl={vi.fn()}
          onLoadM3uFileText={vi.fn()}
          onLoadXtream={vi.fn()}
          onClearCatalog={onClearCatalog}
          onAddKidsChannels={vi.fn()}
          onBackupRestored={vi.fn()}
        />
      );
    });

    // Locked by default: Clear Saved Source and Xtream/M3U forms are hidden
    expect(container.textContent).toContain('IPTV Provider Connected & Protected');
    expect(findButtonByText(container, 'Clear Saved Source')).toBeNull();
    expect(findButtonByText(container, 'Connect & Save Xtream Codes')).toBeNull();

    // Open PIN modal
    act(() => {
      findButtonByText(container, /Unlock & Manage Provider/i).click();
    });
    expect(container.textContent).toContain('Unlock Provider Settings');

    // Wrong PIN does NOT unlock
    act(() => {
      findButtonByText(container, '1').click();
      findButtonByText(container, '1').click();
      findButtonByText(container, '1').click();
      findButtonByText(container, '1').click();
    });
    expect(container.textContent).toContain('Incorrect PIN');
    expect(findButtonByText(container, 'Clear Saved Source')).toBeNull();

    // Reopen & enter correct PIN
    act(() => {
      findButtonByText(container, 'Cancel').click();
    });
    act(() => {
      findButtonByText(container, /Unlock & Manage Provider/i).click();
    });
    act(() => {
      findButtonByText(container, '2').click();
    });
    act(() => {
      findButtonByText(container, '4').click();
    });
    act(() => {
      findButtonByText(container, '6').click();
    });
    act(() => {
      findButtonByText(container, '8').click();
    });

    // Now Danger Zone & Clear Saved Source are visible
    expect(findButtonByText(container, 'Connect & Save Xtream Codes')).toBeTruthy();
    const clearBtn = findButtonByText(container, 'Clear Saved Source');
    expect(clearBtn).toBeTruthy();

    // Clicking Clear Saved Source opens 2-step confirmation — MUST NOT clear immediately
    act(() => {
      clearBtn.click();
    });
    expect(onClearCatalog).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Clear Saved IPTV Provider?');

    // Clicking "No, Keep Provider" cancels safely
    act(() => {
      findButtonByText(container, 'No, Keep Provider').click();
    });
    expect(onClearCatalog).not.toHaveBeenCalled();

    // Clicking Clear -> "Yes, Clear Source" finally invokes onClearCatalog
    act(() => {
      findButtonByText(container, 'Clear Saved Source').click();
    });
    act(() => {
      findButtonByText(container, 'Yes, Clear Source').click();
    });
    expect(onClearCatalog).toHaveBeenCalledTimes(1);
  });

  it('SettingsView shows setup forms immediately with no PIN lock when no provider is configured yet', () => {
    act(() => {
      root.render(
        <SettingsView
          sourceConfig={null}
          catalog={{ live: [], movies: [], series: [] }}
          parentPin="0000"
          convertTsToM3u8={true}
          loadingSource={false}
          sourceStatus={null}
          onToggleConvertTs={vi.fn()}
          onLoadM3uUrl={vi.fn()}
          onLoadM3uFileText={vi.fn()}
          onLoadXtream={vi.fn()}
          onClearCatalog={vi.fn()}
          onAddKidsChannels={vi.fn()}
          onBackupRestored={vi.fn()}
        />
      );
    });

    expect(findButtonByText(container, 'Connect & Save Xtream Codes')).toBeTruthy();
    expect(findButtonByText(container, 'Load & Save M3U URL')).toBeTruthy();
    expect(findButtonByText(container, 'Clear Saved Source')).toBeNull();
    expect(findButtonByText(container, /Unlock & Manage Provider/i)).toBeNull();
  });
});
