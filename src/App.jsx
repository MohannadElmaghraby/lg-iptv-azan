import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { NAV_ITEMS } from './components/Sidebar.jsx';
import TopBar from './components/TopBar.jsx';
import EntryHubView from './components/EntryHubView.jsx';
import CategoryView from './components/CategoryView.jsx';
import LiveTvView from './components/LiveTvView.jsx';
import SearchView from './components/SearchView.jsx';
import FavoritesView from './components/FavoritesView.jsx';
import KidsTimerView from './components/KidsTimerView.jsx';
import PrayerAzanView from './components/PrayerAzanView.jsx';
import SettingsView, { LAST_XTREAM_KEY } from './components/SettingsView.jsx';
import VideoPlayer from './components/VideoPlayer.jsx';
import KidsLearningPlayer from './components/KidsLearningPlayer.jsx';
import KidsGamePlayer from './components/KidsGamePlayer.jsx';
import KidsCountingStudio from './components/KidsCountingStudio.jsx';
import AzanOverlay from './components/AzanOverlay.jsx';
import KidsLockOverlay from './components/KidsLockOverlay.jsx';
import { ResumePromptModal, SeriesModal } from './components/SeriesModal.jsx';
import DetailsView from './components/DetailsView.jsx';
import LoadingSpinner from './components/LoadingSpinner.jsx';

import { readStorage, writeStorage, removeStorage } from './utils/storage.js';
import { parseM3U } from './utils/m3uParser.js';
import { fetchXtreamCatalog, fetchXtreamCategory } from './utils/xtreamClient.js';
import {
  loadCachedCatalog,
  saveCachedCatalog,
  saveCachedCategory,
  clearCachedCatalog,
  waitForPendingCacheWrites,
} from './utils/catalogCache.js';
import {
  syncVaultWithLocalStorage,
  waitForPendingVaultWrites,
} from './utils/userDataVault.js';
import { loadFavorites, toggleFavoriteItem } from './utils/favorites.js';
import {
  loadWatchProgress,
  upsertWatchProgress,
  findWatchProgressForItem,
  isResumableProgress,
  removeWatchProgressById,
  removeWatchProgressForEntry,
  clearAllWatchProgress,
  loadWatchHistory,
  upsertWatchHistory,
  resetWatchHistoryForItem,
} from './utils/watchProgress.js';
import {
  loadAzanSettings,
  saveAzanSettings,
  getNextPrayerInfo,
  playAzanAudio,
} from './utils/azan.js';
import {
  WEBOS_KEYS,
  isTextEntryElement,
  moveSpatialFocus,
  focusElement,
  getFocusableElements,
} from './utils/spatialNav.js';
import { KIDS_LEARNING_LESSONS } from './data/kidsLessons.js';

const SOURCE_CONFIG_KEY = 'source_config_v1';
const CONVERT_TS_KEY = 'convert_ts_m3u8_v1';
const PARENT_PIN_KEY = 'kids_parent_pin_v1';
const LOCAL_M3U_CACHE_KEY = 'local_m3u_cache_v1';
const LAST_SYNCED_KEY = 'last_synced_v1';

const EMPTY_CATALOG = {
  items: [],
  live: [],
  movies: [],
  series: [],
  groups: { live: [], movies: [], series: [] },
};

export default function App() {
  const [activeTab, setActiveTab] = useState('home');
  const [catalog, setCatalog] = useState(EMPTY_CATALOG);
  const [sourceConfig, setSourceConfig] = useState(function () {
    return readStorage(SOURCE_CONFIG_KEY, null);
  });
  const [convertTsToM3u8, setConvertTsToM3u8] = useState(function () {
    return readStorage(CONVERT_TS_KEY, true);
  });
  const [loadingSource, setLoadingSource] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState('');
  const [sourceStatus, setSourceStatus] = useState(null);
  const [lastSynced, setLastSynced] = useState(function () {
    const raw = readStorage(LAST_SYNCED_KEY, null);
    return raw && typeof raw === 'object' ? raw : { live: 0, movies: 0, series: 0 };
  });
  const [syncingMap, setSyncingMap] = useState({ live: false, movies: false, series: false });

  const [favorites, setFavorites] = useState(loadFavorites);
  const [watchProgress, setWatchProgress] = useState(loadWatchProgress);
  const watchProgressRef = useRef(watchProgress);
  watchProgressRef.current = watchProgress;
  const [watchHistory, setWatchHistory] = useState(loadWatchHistory);

  // Playback & Full-Page Details / Modals
  const [playingItem, setPlayingItem] = useState(null);
  const [playingStartSec, setPlayingStartSec] = useState(0);
  const [playingEpisodeQueue, setPlayingEpisodeQueue] = useState([]);
  const [activeLesson, setActiveLesson] = useState(null);
  const [activeGame, setActiveGame] = useState(null);
  const [detailsStack, setDetailsStack] = useState([]);
  const topDetailsEntry = detailsStack.length > 0 ? detailsStack[detailsStack.length - 1] : null;
  const detailsItem = topDetailsEntry ? topDetailsEntry.item : null;
  const detailsPerson = topDetailsEntry ? topDetailsEntry.person : null;
  const [resumePromptEntry, setResumePromptEntry] = useState(null);
  const [seriesModalItem, setSeriesModalItem] = useState(null);
  const [confirmRemoveContinue, setConfirmRemoveContinue] = useState(null);
  const [showExitConfirm, setShowExitConfirm] = useState(false);
  const [exitHintToast, setExitHintToast] = useState(false);
  const lastHomeBackAtRef = useRef(0);
  const exitHintTimerRef = useRef(null);
  const [favToast, setFavToast] = useState('');
  const favToastTimerRef = useRef(null);

  // Azan State
  const [azanSettings, setAzanSettings] = useState(loadAzanSettings);
  const [now, setNow] = useState(function () { return new Date(); });
  const [activeAzanPrayer, setActiveAzanPrayer] = useState(null);
  const azanAudioHandleRef = useRef(null);
  const firedPrayersRef = useRef({});

  // Kids Watch Timer & Lock State
  const [parentPin, setParentPin] = useState(function () {
    return readStorage(PARENT_PIN_KEY, '0000');
  });
  const [kidsTimer, setKidsTimer] = useState({ active: false, remainingSeconds: 0 });
  const [kidsLocked, setKidsLocked] = useState(false);

  const convertTsRef = useRef(convertTsToM3u8);
  convertTsRef.current = convertTsToM3u8;
  const sourceConfigRef = useRef(sourceConfig);
  sourceConfigRef.current = sourceConfig;

  const stampSyncedCategories = useCallback(function (categories, ts) {
    const stamp = ts || Date.now();
    setLastSynced(function (prev) {
      const next = Object.assign({ live: 0, movies: 0, series: 0 }, prev || {});
      for (let i = 0; i < categories.length; i += 1) {
        next[categories[i]] = stamp;
      }
      writeStorage(LAST_SYNCED_KEY, next);
      return next;
    });
  }, []);

  const applyM3uText = useCallback(async function (text, label, persistConfig) {
    const parsed = parseM3U(text, { convertTs: convertTsRef.current });
    const effectiveConfig = persistConfig || sourceConfigRef.current || null;
    if (persistConfig) {
      writeStorage(SOURCE_CONFIG_KEY, persistConfig);
      setSourceConfig(persistConfig);
    }
    const cacheRes = await saveCachedCatalog(parsed, { sourceConfig: effectiveConfig });
    setCatalog(parsed);
    stampSyncedCategories(['live', 'movies', 'series']);
    const cacheNote = cacheRes && cacheRes.ok
      ? ' • Cached offline'
      : (cacheRes && cacheRes.partial
        ? ' • Partially cached offline (' + (cacheRes.savedCategories || []).join(', ') + ')'
        : (cacheRes && cacheRes.reason ? ' • Cache warning: ' + cacheRes.reason : ''));
    setSourceStatus({
      error: false,
      message:
        'Loaded ' +
        parsed.items.length.toLocaleString() +
        ' items (' +
        parsed.live.length.toLocaleString() +
        ' Live, ' +
        parsed.movies.length.toLocaleString() +
        ' Movies, ' +
        parsed.series.length.toLocaleString() +
        ' Series) from ' +
        label +
        cacheNote,
    });
  }, [stampSyncedCategories]);

  const handleLoadM3uUrl = useCallback(async function (url) {
    setLoadingSource(true);
    setLoadingMessage('Downloading M3U playlist from your server...');
    setSourceStatus(null);
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status + ' fetching playlist');
      const text = await res.text();
      setLoadingMessage('Organizing & saving Live TV, Movies & Series...');
      await applyM3uText(text, url, { mode: 'm3u_url', m3uUrl: url, label: 'M3U URL' });
    } catch (err) {
      setSourceStatus({
        error: true,
        message: 'Failed to load M3U URL: ' + (err.message || 'Network/CORS error'),
      });
    } finally {
      setLoadingSource(false);
      setLoadingMessage('');
    }
  }, [applyM3uText]);

  const handleLoadM3uFileText = useCallback(function (text, fileName) {
    writeStorage(LOCAL_M3U_CACHE_KEY, text);
    applyM3uText(text, fileName || 'Local M3U File', {
      mode: 'm3u_file',
      fileName: fileName || 'playlist.m3u',
      label: fileName || 'Local M3U',
    });
  }, [applyM3uText]);

  const handleLoadXtream = useCallback(async function (creds) {
    setLoadingSource(true);
    setLoadingMessage('Downloading Live TV, Movies & Series...');
    setSourceStatus(null);
    try {
      const data = await fetchXtreamCatalog(creds, { convertTs: convertTsRef.current });
      const nextCat = {
        items: data.items,
        live: data.live,
        movies: data.movies,
        series: data.series,
        groups: data.groups,
      };
      const cfg = {
        mode: 'xtream',
        xtream: creds,
        label: 'Xtream Codes (' + creds.username + ')',
      };
      writeStorage(SOURCE_CONFIG_KEY, cfg);
      writeStorage(LAST_XTREAM_KEY, creds);
      setSourceConfig(cfg);
      setLoadingMessage('Saving catalog offline...');
      const cacheRes = await saveCachedCatalog(nextCat, { sourceConfig: cfg });
      setCatalog(nextCat);
      stampSyncedCategories(['live', 'movies', 'series']);
      const cacheNote = cacheRes && cacheRes.ok
        ? ' • Cached offline'
        : (cacheRes && cacheRes.partial
          ? ' • Partially cached offline (' + (cacheRes.savedCategories || []).join(', ') + ')'
          : (cacheRes && cacheRes.reason ? ' • Offline cache skipped (' + cacheRes.reason + ')' : ''));
      setSourceStatus({
        error: false,
        message:
          'Connected Xtream Codes: ' +
          data.live.length.toLocaleString() +
          ' Live, ' +
          data.movies.length.toLocaleString() +
          ' Movies, ' +
          data.series.length.toLocaleString() +
          ' Series.' +
          cacheNote,
      });
    } catch (err) {
      setSourceStatus({
        error: true,
        message: 'Xtream Codes connection failed: ' + (err.message || 'Unknown error'),
      });
    } finally {
      setLoadingSource(false);
      setLoadingMessage('');
    }
  }, [stampSyncedCategories]);

  // Free public kids playlists (iptv-org) are ADDED to Live TV as their own group.
  // They must never replace the saved provider (Xtream credentials / M3U source) or its offline cache.
  const handleAddKidsChannels = useCallback(async function (url, title) {
    const groupName = 'Kids • ' + String(title || 'Public Channels').replace(/^iptv-org\s+/i, '');
    setLoadingSource(true);
    setLoadingMessage('Adding free kids channels to Live TV...');
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const text = await res.text();
      const parsed = parseM3U(text, { convertTs: convertTsRef.current });
      const added = parsed.items.map(function (it, idx) {
        return Object.assign({}, it, {
          id: 'kidspub_' + it.id,
          type: 'live',
          group: groupName,
          orderIndex: idx,
          source: 'kids_public',
        });
      });
      setCatalog(function (prev) {
        const base = prev || EMPTY_CATALOG;
        const keptLive = (base.live || []).filter(function (it) { return it.group !== groupName; });
        const nextLive = added.concat(keptLive);
        const prevGroups = base.groups || { live: [], movies: [], series: [] };
        const nextLiveGroups = [groupName].concat((prevGroups.live || []).filter(function (g) { return g !== groupName; }));
        return Object.assign({}, base, {
          items: nextLive.concat(base.movies || [], base.series || []),
          live: nextLive,
          groups: Object.assign({}, prevGroups, { live: nextLiveGroups }),
        });
      });
      setFavToast('Added ' + added.length.toLocaleString() + ' channels to Live TV • ' + groupName);
      if (favToastTimerRef.current) clearTimeout(favToastTimerRef.current);
      favToastTimerRef.current = setTimeout(function () { setFavToast(''); }, 3000);
      return true;
    } catch (err) {
      setFavToast('Could not load kids channels: ' + (err.message || 'Network error'));
      if (favToastTimerRef.current) clearTimeout(favToastTimerRef.current);
      favToastTimerRef.current = setTimeout(function () { setFavToast(''); }, 3200);
      return false;
    } finally {
      setLoadingSource(false);
      setLoadingMessage('');
    }
  }, []);

  // Per-category Sync Now (Live TV, Movies, or Series) from Home Screen
  const handleSyncCategory = useCallback(async function (categoryType) {
    if (!sourceConfig) {
      setActiveTab('settings');
      return;
    }

    if (sourceConfig.mode === 'xtream' && sourceConfig.xtream) {
      setSyncingMap(function (prev) {
        return Object.assign({}, prev, { [categoryType]: true });
      });
      try {
        const fresh = await fetchXtreamCategory(sourceConfig.xtream, categoryType, {
          convertTs: convertTsRef.current,
        });
        const prevCat = catalogRef.current || EMPTY_CATALOG;
        const nextLive = categoryType === 'live' ? fresh.items : (prevCat.live || []);
        const nextMovies = categoryType === 'movies' ? fresh.items : (prevCat.movies || []);
        const nextSeries = categoryType === 'series' ? fresh.items : (prevCat.series || []);
        const nextGroups = Object.assign({}, prevCat.groups || { live: [], movies: [], series: [] }, {
          [categoryType]: fresh.groups || [],
        });
        const nextCat = {
          items: nextLive.concat(nextMovies, nextSeries),
          live: nextLive,
          movies: nextMovies,
          series: nextSeries,
          groups: nextGroups,
        };
        await saveCachedCategory(categoryType, fresh.items, fresh.groups || [], {
          sourceConfig,
        });
        setCatalog(nextCat);
        stampSyncedCategories([categoryType]);
        const label = categoryType === 'live' ? 'Live TV' : categoryType === 'movies' ? 'Movies' : 'Series';
        setFavToast('✓ Synced ' + fresh.items.length.toLocaleString() + ' ' + label);
        if (favToastTimerRef.current) clearTimeout(favToastTimerRef.current);
        favToastTimerRef.current = setTimeout(function () { setFavToast(''); }, 2400);
      } catch (err) {
        setFavToast('✕ Sync failed: ' + (err.message || 'Check server connection'));
        if (favToastTimerRef.current) clearTimeout(favToastTimerRef.current);
        favToastTimerRef.current = setTimeout(function () { setFavToast(''); }, 3000);
      } finally {
        setSyncingMap(function (prev) {
          return Object.assign({}, prev, { [categoryType]: false });
        });
      }
      return;
    }

    if (sourceConfig.mode === 'm3u_url' && sourceConfig.m3uUrl) {
      setSyncingMap(function (prev) {
        return Object.assign({}, prev, { [categoryType]: true });
      });
      try {
        await handleLoadM3uUrl(sourceConfig.m3uUrl);
        setFavToast('✓ Synced M3U playlist');
        if (favToastTimerRef.current) clearTimeout(favToastTimerRef.current);
        favToastTimerRef.current = setTimeout(function () { setFavToast(''); }, 2400);
      } finally {
        setSyncingMap(function (prev) {
          return Object.assign({}, prev, { [categoryType]: false });
        });
      }
      return;
    }

    setActiveTab('settings');
  }, [sourceConfig, stampSyncedCategories, handleLoadM3uUrl]);

  const hydrateUserStateFromStorage = useCallback(function () {
    const nextSource = readStorage(SOURCE_CONFIG_KEY, null);
    setSourceConfig(nextSource);
    sourceConfigRef.current = nextSource;

    const nextConvert = readStorage(CONVERT_TS_KEY, true);
    setConvertTsToM3u8(nextConvert);
    convertTsRef.current = nextConvert;

    const rawSynced = readStorage(LAST_SYNCED_KEY, null);
    setLastSynced(rawSynced && typeof rawSynced === 'object' ? rawSynced : { live: 0, movies: 0, series: 0 });

    setFavorites(loadFavorites());
    const nextProgress = loadWatchProgress();
    setWatchProgress(nextProgress);
    watchProgressRef.current = nextProgress;
    setWatchHistory(loadWatchHistory());
    setAzanSettings(loadAzanSettings());
    setParentPin(readStorage(PARENT_PIN_KEY, '0000'));
    return nextSource;
  }, []);

  const handleBackupRestored = useCallback(function () {
    const restoredSource = hydrateUserStateFromStorage();
    setFavToast('✓ Restored provider, Continue Watching & Favorites');
    if (favToastTimerRef.current) clearTimeout(favToastTimerRef.current);
    favToastTimerRef.current = setTimeout(function () { setFavToast(''); }, 3200);

    if (!restoredSource) return;
    if (restoredSource.mode === 'xtream' && restoredSource.xtream) {
      handleLoadXtream(restoredSource.xtream);
    } else if (restoredSource.mode === 'm3u_url' && restoredSource.m3uUrl) {
      handleLoadM3uUrl(restoredSource.m3uUrl);
    }
  }, [hydrateUserStateFromStorage, handleLoadXtream, handleLoadM3uUrl]);

  // Instant startup: sync isolated IndexedDB Vault first (auto-recovers if webOS wiped localStorage),
  // then load compact cached catalog (<150ms) without auto-reloading over the network when cached.
  useEffect(function () {
    let mounted = true;

    syncVaultWithLocalStorage().then(function (vaultRes) {
      if (!mounted) return;
      if (vaultRes && Array.isArray(vaultRes.restoredKeys) && vaultRes.restoredKeys.length > 0) {
        hydrateUserStateFromStorage();
        setFavToast('✓ Recovered saved provider & Continue Watching from TV Vault');
        if (favToastTimerRef.current) clearTimeout(favToastTimerRef.current);
        favToastTimerRef.current = setTimeout(function () { setFavToast(''); }, 3600);
      }

      const saved = readStorage(SOURCE_CONFIG_KEY, null);
      if (saved && saved.mode === 'xtream' && saved.xtream) {
        writeStorage(LAST_XTREAM_KEY, saved.xtream);
      }

      loadCachedCatalog({
        sourceConfig: saved,
        convertTs: convertTsRef.current,
      }).then(function (cached) {
        if (!mounted) return;
        const hasCachedItems = Boolean(
          cached &&
          ((cached.live && cached.live.length > 0) ||
            (cached.movies && cached.movies.length > 0) ||
            (cached.series && cached.series.length > 0))
        );
        if (hasCachedItems) {
          setCatalog(cached);
          // Hydrate per-category timestamps from cachedAt if this device upgraded from an older version
          if (cached.cachedAt) {
            setLastSynced(function (prev) {
              if (prev && (prev.live || prev.movies || prev.series)) return prev;
              const seeded = { live: cached.cachedAt, movies: cached.cachedAt, series: cached.cachedAt };
              writeStorage(LAST_SYNCED_KEY, seeded);
              return seeded;
            });
          }
          // If a tight TV storage quota skipped one category on save, silently refresh ONLY that missing bucket
          const missing = Array.isArray(cached.missingCategories) ? cached.missingCategories : [];
          if (missing.length > 0 && saved && saved.mode === 'xtream' && saved.xtream) {
            missing.forEach(function (catType) {
              setSyncingMap(function (prev) {
                return Object.assign({}, prev, { [catType]: true });
              });
              fetchXtreamCategory(saved.xtream, catType, { convertTs: convertTsRef.current })
                .then(function (fresh) {
                  if (!mounted) return;
                  setCatalog(function (prev) {
                    const nextLive = catType === 'live' ? fresh.items : (prev.live || []);
                    const nextMovies = catType === 'movies' ? fresh.items : (prev.movies || []);
                    const nextSeries = catType === 'series' ? fresh.items : (prev.series || []);
                    const nextGroups = Object.assign({}, prev.groups || { live: [], movies: [], series: [] }, {
                      [catType]: fresh.groups || [],
                    });
                    return {
                      items: nextLive.concat(nextMovies, nextSeries),
                      live: nextLive,
                      movies: nextMovies,
                      series: nextSeries,
                      groups: nextGroups,
                    };
                  });
                  stampSyncedCategories([catType]);
                })
                .catch(function () { /* keep other cached categories usable */ })
                .finally(function () {
                  if (!mounted) return;
                  setSyncingMap(function (prev) {
                    return Object.assign({}, prev, { [catType]: false });
                  });
                });
            });
          }
          return;
        }

        if (!saved) return;

        if (saved.mode === 'm3u_url' && saved.m3uUrl) {
          handleLoadM3uUrl(saved.m3uUrl);
        } else if (saved.mode === 'm3u_file') {
          const cachedText = readStorage(LOCAL_M3U_CACHE_KEY, '');
          if (cachedText) {
            applyM3uText(cachedText, saved.fileName || 'Saved M3U File', null);
          }
        } else if (saved.mode === 'xtream' && saved.xtream) {
          handleLoadXtream(saved.xtream);
        }
      });
    });

    return function () { mounted = false; };
  }, [handleLoadM3uUrl, handleLoadXtream, applyM3uText, stampSyncedCategories, hydrateUserStateFromStorage]);

  const handleToggleConvertTs = function (nextVal) {
    setConvertTsToM3u8(nextVal);
    convertTsRef.current = nextVal;
    writeStorage(CONVERT_TS_KEY, nextVal);
    if (sourceConfig && sourceConfig.mode === 'm3u_url' && sourceConfig.m3uUrl) {
      handleLoadM3uUrl(sourceConfig.m3uUrl);
    } else if (sourceConfig && sourceConfig.mode === 'xtream' && sourceConfig.xtream) {
      handleLoadXtream(sourceConfig.xtream);
    } else if (sourceConfig && sourceConfig.mode === 'm3u_file') {
      const cachedText = readStorage(LOCAL_M3U_CACHE_KEY, '');
      if (cachedText) applyM3uText(cachedText, sourceConfig.fileName, null);
    }
  };

  const handleClearCatalog = function () {
    removeStorage(SOURCE_CONFIG_KEY);
    removeStorage(LAST_XTREAM_KEY);
    removeStorage(LOCAL_M3U_CACHE_KEY);
    removeStorage(LAST_SYNCED_KEY);
    clearCachedCatalog();
    setSourceConfig(null);
    setCatalog(EMPTY_CATALOG);
    setLastSynced({ live: 0, movies: 0, series: 0 });
    setSourceStatus({ error: false, message: 'Saved IPTV source cleared.' });
  };

  // Azan triggers & dismiss
  const dismissAzan = useCallback(function () {
    if (azanAudioHandleRef.current) {
      azanAudioHandleRef.current.stop();
      azanAudioHandleRef.current = null;
    }
    setActiveAzanPrayer(null);
  }, []);

  const triggerAzan = useCallback(function (prayer) {
    const targetPrayer = prayer || {
      key: 'dhuhr',
      en: 'Dhuhr',
      ar: 'الظهر',
      time: new Date(),
    };
    if (azanAudioHandleRef.current) {
      azanAudioHandleRef.current.stop();
    }
    setActiveAzanPrayer(targetPrayer);
    azanAudioHandleRef.current = playAzanAudio(azanSettings.customAudioUrl, function () {
      azanAudioHandleRef.current = null;
      setActiveAzanPrayer(null);
    });
  }, [azanSettings.customAudioUrl]);

  const handleTestAzanWithVideo = function () {
    if (catalog.live && catalog.live.length > 0) {
      setPlayingStartSec(0);
      setPlayingItem(catalog.live[0]);
    } else {
      setActiveLesson(KIDS_LEARNING_LESSONS[0]);
    }
    setTimeout(function () {
      const info = getNextPrayerInfo(new Date(), azanSettings);
      triggerAzan(info.prayer);
    }, 1500);
  };

  // 1-second global clock for Next Prayer countdown, Azan arrival & Kids Watch Timer
  useEffect(function () {
    const interval = setInterval(function () {
      const current = new Date();
      setNow(current);

      const info = getNextPrayerInfo(current, azanSettings);
      const dayStamp = current.getFullYear() + '-' + current.getMonth() + '-' + current.getDate();
      for (let i = 0; i < info.schedule.length; i += 1) {
        const p = info.schedule[i];
        if (!p.enabled) continue;
        const diff = current.getTime() - p.time.getTime();
        const fireKey = dayStamp + '_' + p.key;
        if (diff >= 0 && diff < 2500 && !firedPrayersRef.current[fireKey]) {
          firedPrayersRef.current[fireKey] = true;
          triggerAzan(p);
          break;
        }
      }

      setKidsTimer(function (prev) {
        if (!prev.active) return prev;
        if (prev.remainingSeconds <= 1) {
          setKidsLocked(true);
          return { active: false, remainingSeconds: 0 };
        }
        return { active: true, remainingSeconds: prev.remainingSeconds - 1 };
      });
    }, 1000);

    return function () { clearInterval(interval); };
  }, [azanSettings, triggerAzan]);

  const nextPrayerInfo = useMemo(function () {
    return getNextPrayerInfo(now, azanSettings);
  }, [now, azanSettings]);

  const handleToggleFavorite = useCallback(function (item) {
    if (!item) return;
    setFavorites(function (prev) {
      const wasFav = prev.some(function (f) { return f.id === item.id; });
      const label = (item.title || 'Item').slice(0, 38);
      setFavToast(wasFav ? ('☆ Removed "' + label + '" from Favorites') : ('★ Added "' + label + '" to Favorites'));
      if (favToastTimerRef.current) clearTimeout(favToastTimerRef.current);
      favToastTimerRef.current = setTimeout(function () {
        setFavToast('');
      }, 2200);
      return toggleFavoriteItem(prev, item);
    });
  }, []);

  const handleSaveProgress = useCallback(function (payload) {
    setWatchProgress(function (prev) {
      return upsertWatchProgress(prev, payload);
    });
    setWatchHistory(function (prev) {
      return upsertWatchHistory(prev, payload);
    });
  }, []);

  const lastRemoveOpenerRef = useRef(null);

  const handleRemoveContinueItem = useCallback(function (id) {
    if (!id) return;
    const list = watchProgressRef.current || [];
    const matched = list.find(function (w) { return w && w.id === id; });
    const title = (matched && (matched.seriesTitle || matched.title)) || 'this item';
    lastRemoveOpenerRef.current = document.activeElement && document.activeElement !== document.body
      ? document.activeElement
      : null;
    setConfirmRemoveContinue({ kind: 'id', id, title });
  }, []);

  const handleRemoveContinueEntry = useCallback(function (entry) {
    if (!entry) return;
    const title = (entry.seriesTitle || entry.title) || 'this item';
    lastRemoveOpenerRef.current = document.activeElement && document.activeElement !== document.body
      ? document.activeElement
      : null;
    setConfirmRemoveContinue({ kind: 'entry', entry, title });
  }, []);

  const handleCancelRemoveContinue = useCallback(function () {
    setConfirmRemoveContinue(null);
  }, []);

  const handleConfirmRemoveContinue = useCallback(function () {
    setConfirmRemoveContinue(function (pending) {
      if (!pending) return null;
      if (pending.kind === 'id') {
        setWatchProgress(function (prev) {
          return removeWatchProgressById(prev, pending.id);
        });
      } else if (pending.kind === 'entry' && pending.entry) {
        setWatchProgress(function (prev) {
          return removeWatchProgressForEntry(prev, pending.entry);
        });
      }
      const shortTitle = (pending.title || 'Item').slice(0, 38);
      setFavToast('✓ Removed "' + shortTitle + '" from Continue Watching');
      if (favToastTimerRef.current) clearTimeout(favToastTimerRef.current);
      favToastTimerRef.current = setTimeout(function () { setFavToast(''); }, 2200);
      return null;
    });
  }, []);

  const handleResetProgress = useCallback(function (entry) {
    if (!entry) return;
    setWatchProgress(function (prev) {
      return removeWatchProgressForEntry(prev, entry);
    });
    setWatchHistory(function (prev) {
      return resetWatchHistoryForItem(prev, entry);
    });
  }, []);

  const handleClearAllContinue = useCallback(function () {
    setWatchProgress(clearAllWatchProgress());
  }, []);

  const startPlayback = useCallback(function (item, startSec, episodeQueue) {
    if (Array.isArray(episodeQueue)) {
      setPlayingEpisodeQueue(episodeQueue);
    }
    setPlayingStartSec(startSec || 0);
    setPlayingItem(item);
  }, []);

  const handleDetailsPlayDirect = useCallback(function (playable, startSec, episodeQueue) {
    startPlayback(playable, startSec || 0, episodeQueue || []);
  }, [startPlayback]);

  const handleDetailsSelectEpisode = useCallback(function (ep, savedProg, episodeQueue) {
    startPlayback(ep, savedProg ? (savedProg.currentTime || 0) : 0, episodeQueue || []);
  }, [startPlayback]);

  const lastDetailsOpenerRef = useRef(null);

  const captureDetailsOpener = function (item) {
    const active = document.activeElement;
    const itemId = (item && item.id) ? String(item.id) : '';
    const matchesActive = Boolean(
      active &&
      active !== document.body &&
      (!itemId || (active.getAttribute && active.getAttribute('data-item-id') === itemId))
    );
    lastDetailsOpenerRef.current = {
      el: matchesActive ? active : null,
      itemId,
    };
  };

  const handleSelectItem = useCallback(function (item) {
    if (!item) return;
    if (item.type === 'movies' || item.type === 'series' || item.isSeriesContainer) {
      captureDetailsOpener(item);
      setDetailsStack([{ item, person: null }]);
      return;
    }
    startPlayback(item, 0);
  }, [startPlayback]);

  const catalogRef = useRef(catalog);
  catalogRef.current = catalog;

  const handleResumeCardSelect = useCallback(function (entry) {
    if (entry.isKidsLesson && entry.lessonId) {
      const found = KIDS_LEARNING_LESSONS.find(function (l) { return l.id === entry.lessonId; });
      if (found) {
        setActiveLesson(found);
        return;
      }
    }
    // If clicking a Movie or Series from Continue Watching, open the full Details page (with Resume right at the top!)
    if (entry && (entry.type === 'movies' || entry.type === 'series')) {
      captureDetailsOpener(entry);
      const curCat = catalogRef.current;
      const matchedCatalogItem =
        (entry.seriesId && curCat.series.find(function (s) { return String(s.seriesId) === String(entry.seriesId); })) ||
        curCat.items.find(function (it) { return it.id === entry.id || (entry.url && it.url === entry.url); });
      setDetailsStack([{ item: matchedCatalogItem || entry, person: null }]);
      return;
    }
    setResumePromptEntry(entry);
  }, []);

  const lastCastPersonNameRef = useRef('');

  const handleSelectCastPerson = useCallback(function (personObj) {
    if (!personObj || !personObj.name) return;
    lastCastPersonNameRef.current = personObj.name;
    setDetailsStack(function (prev) {
      if (prev.length === 0) return prev;
      const next = prev.slice();
      next[next.length - 1] = Object.assign({}, next[next.length - 1], { person: personObj });
      return next;
    });
  }, []);

  const handleCloseCastPerson = useCallback(function () {
    setDetailsStack(function (prev) {
      if (prev.length === 0) return prev;
      const next = prev.slice();
      next[next.length - 1] = Object.assign({}, next[next.length - 1], { person: null });
      return next;
    });
  }, []);

  const handleOpenRelatedItem = useCallback(function (nextItem) {
    if (!nextItem) return;
    setDetailsStack(function (prev) {
      return prev.concat([{ item: nextItem, person: null }]);
    });
  }, []);

  const handleBackDetails = useCallback(function () {
    setDetailsStack(function (prev) {
      if (prev.length === 0) return prev;
      const top = prev[prev.length - 1];
      if (top && top.person) {
        const next = prev.slice();
        next[next.length - 1] = Object.assign({}, top, { person: null });
        return next;
      }
      return prev.slice(0, -1);
    });
  }, []);

  const handleBackHome = useCallback(function () { setActiveTab('home'); }, []);
  const handleOpenAzan = useCallback(function () { setActiveTab('azan'); }, []);
  const handleOpenKids = useCallback(function () { setActiveTab('kids'); }, []);
  const handleTriggerTestAzan = useCallback(function () {
    const info = getNextPrayerInfo(new Date(), azanSettings);
    triggerAzan(info && info.prayer);
  }, [azanSettings, triggerAzan]);

  const handleConfirmExitApp = useCallback(async function () {
    setShowExitConfirm(false);
    try {
      await Promise.all([waitForPendingCacheWrites(800), waitForPendingVaultWrites(800)]);
    } catch (e) { /* ignore */ }
    try {
      if (window.webOS && typeof window.webOS.platformBack === 'function') {
        window.webOS.platformBack();
      }
    } catch (e) { /* ignore */ }
    try {
      window.close();
    } catch (e) { /* ignore */ }
  }, []);

  useEffect(function () {
    return function () {
      if (exitHintTimerRef.current) clearTimeout(exitHintTimerRef.current);
      if (favToastTimerRef.current) clearTimeout(favToastTimerRef.current);
    };
  }, []);

  // Global LG webOS 4.0 D-pad Spatial Navigation & Back key handler
  useEffect(function () {
    const getScopeRoot = function () {
      const selectors = [
        '[data-modal-scope="azan-overlay"]',
        '[data-modal-scope="kids-lock"]',
        '[data-modal-scope="clear-source-modal"]',
        '[data-modal-scope="settings-pin-modal"]',
        '[data-modal-scope="exit-modal"]',
        '[data-modal-scope="remove-continue-modal"]',
        '[data-modal-scope="resume-modal"]',
        '[data-modal-scope="player"]',
        '[data-modal-scope="live-fullscreen"]',
        '[data-modal-scope="kids-player"]',
        '[data-modal-scope="kids-game"]',
        '[data-modal-scope="cast-filmography"]',
        '[data-modal-scope="details-page"]',
        '[data-modal-scope="series-modal"]',
      ];
      for (let i = 0; i < selectors.length; i += 1) {
        const el = document.querySelector(selectors[i]);
        if (el) return el;
      }
      return document;
    };

    const onKeyDown = function (e) {
      const code = e.keyCode || e.which;

      if (activeAzanPrayer) {
        if (code === WEBOS_KEYS.OK || code === WEBOS_KEYS.BACK || code === WEBOS_KEYS.ESCAPE) {
          e.preventDefault();
          dismissAzan();
          return;
        }
      }

      if (code === WEBOS_KEYS.BACK || code === WEBOS_KEYS.ESCAPE) {
        if (kidsLocked) {
          e.preventDefault();
          return;
        }
        if (showExitConfirm) {
          e.preventDefault();
          setShowExitConfirm(false);
          return;
        }
        if (confirmRemoveContinue) {
          e.preventDefault();
          setConfirmRemoveContinue(null);
          return;
        }
        if (resumePromptEntry) {
          e.preventDefault();
          setResumePromptEntry(null);
          return;
        }
        if (seriesModalItem) {
          e.preventDefault();
          setSeriesModalItem(null);
          return;
        }
        if (detailsItem && !playingItem && !activeLesson && !activeGame) {
          e.preventDefault();
          handleBackDetails();
          return;
        }
        if (!playingItem && !activeLesson && !activeGame && activeTab !== 'home') {
          e.preventDefault();
          setActiveTab('home');
          return;
        }
        if (!playingItem && !activeLesson && !activeGame && activeTab === 'home') {
          e.preventDefault();
          const nowMs = Date.now();
          if (nowMs - lastHomeBackAtRef.current <= 2500) {
            lastHomeBackAtRef.current = 0;
            setExitHintToast(false);
            if (exitHintTimerRef.current) clearTimeout(exitHintTimerRef.current);
            setShowExitConfirm(true);
          } else {
            lastHomeBackAtRef.current = nowMs;
            setExitHintToast(true);
            if (exitHintTimerRef.current) clearTimeout(exitHintTimerRef.current);
            exitHintTimerRef.current = setTimeout(function () {
              setExitHintToast(false);
            }, 2500);
          }
          return;
        }
      }

      const inInput = isTextEntryElement(document.activeElement);
      const scope = getScopeRoot();
      const navOpts = { isRepeat: Boolean(e.repeat) };

      if (code === WEBOS_KEYS.LEFT) {
        if (inInput && document.activeElement.selectionStart > 0) return;
        e.preventDefault();
        moveSpatialFocus('left', scope, navOpts);
      } else if (code === WEBOS_KEYS.RIGHT) {
        if (inInput && document.activeElement.selectionStart < (document.activeElement.value || '').length) return;
        e.preventDefault();
        moveSpatialFocus('right', scope, navOpts);
      } else if (code === WEBOS_KEYS.UP) {
        if (playingItem && scope.getAttribute && scope.getAttribute('data-modal-scope') === 'player') {
          if (!document.querySelector('.player-osd')) return;
        }
        e.preventDefault();
        moveSpatialFocus('up', scope, navOpts);
      } else if (code === WEBOS_KEYS.DOWN) {
        if (playingItem && scope.getAttribute && scope.getAttribute('data-modal-scope') === 'player') {
          if (!document.querySelector('.player-osd')) return;
        }
        e.preventDefault();
        moveSpatialFocus('down', scope, navOpts);
      } else if (code === WEBOS_KEYS.OK) {
        const active = document.activeElement;
        if (active && active.getAttribute && active.getAttribute('data-focusable') === 'true' && !inInput) {
          if (active.tagName !== 'BUTTON' && active.tagName !== 'A') {
            e.preventDefault();
            active.click();
          }
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return function () { window.removeEventListener('keydown', onKeyDown); };
  }, [activeAzanPrayer, kidsLocked, showExitConfirm, confirmRemoveContinue, resumePromptEntry, seriesModalItem, detailsItem, playingItem, activeLesson, activeGame, activeTab, dismissAzan, handleBackDetails]);

  const prevDetailsItemRef = useRef(null);
  const prevDetailsPersonRef = useRef(null);
  const prevConfirmRemoveRef = useRef(null);

  useEffect(function () {
    const justClosedDetails = Boolean(prevDetailsItemRef.current && !detailsItem);
    const justClosedPerson = Boolean(prevDetailsPersonRef.current && !detailsPerson && detailsItem);
    const justClosedRemoveConfirm = Boolean(prevConfirmRemoveRef.current && !confirmRemoveContinue);
    prevDetailsItemRef.current = detailsItem;
    prevDetailsPersonRef.current = detailsPerson;
    prevConfirmRemoveRef.current = confirmRemoveContinue;

    if (playingItem) return;
    const scope =
      document.querySelector('[data-modal-scope="azan-overlay"]') ||
      document.querySelector('[data-modal-scope="kids-lock"]') ||
      document.querySelector('[data-modal-scope="exit-modal"]') ||
      document.querySelector('[data-modal-scope="remove-continue-modal"]') ||
      document.querySelector('[data-modal-scope="resume-modal"]') ||
      document.querySelector('[data-modal-scope="series-modal"]') ||
      document.querySelector('[data-modal-scope="cast-filmography"]') ||
      document.querySelector('[data-modal-scope="details-page"]');
    if (scope) {
      if (scope.getAttribute('data-modal-scope') === 'remove-continue-modal') {
        const keepBtn = scope.querySelector('.remove-confirm-keep');
        if (keepBtn) {
          focusElement(keepBtn);
          return;
        }
      }
      if (justClosedRemoveConfirm && lastRemoveOpenerRef.current && scope.contains(lastRemoveOpenerRef.current)) {
        const opener = lastRemoveOpenerRef.current;
        lastRemoveOpenerRef.current = null;
        focusElement(opener);
        return;
      }
      if (scope.getAttribute('data-modal-scope') === 'cast-filmography') {
        const firstCard = scope.querySelector('.smarters-poster-card, .media-card');
        if (firstCard) {
          focusElement(firstCard);
          return;
        }
      }
      if (justClosedPerson && scope.getAttribute('data-modal-scope') === 'details-page' && lastCastPersonNameRef.current) {
        const castCards = scope.querySelectorAll('[data-cast-name]');
        for (let c = 0; c < castCards.length; c += 1) {
          if (castCards[c].getAttribute('data-cast-name') === lastCastPersonNameRef.current) {
            focusElement(castCards[c]);
            return;
          }
        }
      }
      const preferred = scope.querySelector('.exit-btn-confirm, .details-btn-primary');
      if (preferred) {
        focusElement(preferred);
        return;
      }
      const list = getFocusableElements(scope);
      if (list.length > 0) focusElement(list[0]);
      return;
    }

    // Returning from Remove from Continue Watching confirmation modal -> restore focus cleanly
    if (justClosedRemoveConfirm) {
      const opener = lastRemoveOpenerRef.current;
      lastRemoveOpenerRef.current = null;
      if (opener && document.contains(opener)) {
        focusElement(opener);
        return;
      }
      const fallback =
        document.querySelector('.smarters-poster-card, .media-card') ||
        document.querySelector('.smarters-cat-row.active');
      if (fallback) {
        focusElement(fallback);
        return;
      }
    }

    // Returning from Movie/Series Details -> restore exact focus to the card that opened it (preserving scroll position!)
    if (justClosedDetails && lastDetailsOpenerRef.current) {
      const saved = lastDetailsOpenerRef.current;
      lastDetailsOpenerRef.current = null;
      let target = null;
      if (saved.el && document.contains(saved.el)) {
        target = saved.el;
      } else if (saved.itemId) {
        const cards = document.querySelectorAll('[data-item-id]');
        for (let i = 0; i < cards.length; i += 1) {
          if (cards[i].getAttribute('data-item-id') === String(saved.itemId)) {
            target = cards[i];
            break;
          }
        }
      }
      if (!target) {
        target =
          document.querySelector('.smarters-poster-card, .media-card') ||
          document.querySelector('.smarters-cat-row.active');
      }
      if (target) {
        focusElement(target);
        return;
      }
    }

    // When on Home Screen with no overlays open, auto-highlight the first main content tile (Live TV)
    if (activeTab === 'home' && !activeLesson && !activeGame) {
      const active = document.activeElement;
      const mainContent = document.querySelector('.tv-content');
      if (!active || active === document.body || !mainContent || !mainContent.contains(active)) {
        const defaultTile = document.querySelector('[data-home-default="true"]');
        if (defaultTile) {
          focusElement(defaultTile);
        }
      }
    }
  }, [activeAzanPrayer, kidsLocked, showExitConfirm, confirmRemoveContinue, resumePromptEntry, seriesModalItem, detailsItem, detailsPerson, playingItem, activeLesson, activeGame, activeTab]);

  const externalPauseReason = activeAzanPrayer
    ? 'azan'
    : kidsLocked
      ? 'kids_lock'
      : null;

  const activeNavObj = NAV_ITEMS.find(function (n) { return n.id === activeTab; });
  const pageTitle = activeTab === 'home' ? 'Asyad TV v1.7.8' : (activeNavObj ? activeNavObj.label : 'Asyad TV');

  const sourceLabel = sourceConfig
    ? (sourceConfig.label || 'Playlist Active') + ' (' + catalog.items.length.toLocaleString() + ')'
    : 'No Playlist Loaded';

  const isCategoryWorkspace = activeTab === 'live' || activeTab === 'movies' || activeTab === 'series';

  return (
    <div className="tv-shell" style={{ flexDirection: 'column' }}>
      {!isCategoryWorkspace && (
        <TopBar
          title={pageTitle}
          sourceLabel={sourceLabel}
          isSourceLoaded={catalog.items.length > 0}
          nextPrayerInfo={nextPrayerInfo}
          kidsTimer={kidsTimer}
          now={now}
          showBackButton={activeTab !== 'home'}
          onBackHome={function () { setActiveTab('home'); }}
          onOpenAzan={function () { setActiveTab('azan'); }}
          onOpenKids={function () { setActiveTab('kids'); }}
        />
      )}

      {isCategoryWorkspace ? (
        <div style={{ flex: 1, overflow: 'hidden' }}>
          {activeTab === 'live' ? (
            <LiveTvView
              items={catalog.live || EMPTY_CATALOG.items}
              groups={(catalog.groups && catalog.groups.live) || EMPTY_CATALOG.groups.live}
              favorites={favorites}
              xtreamCreds={sourceConfig && sourceConfig.xtream}
              azanSettings={azanSettings}
              kidsTimer={kidsTimer}
              externalPauseReason={externalPauseReason}
              loadingSource={loadingSource}
              loadingMessage={loadingMessage}
              onToggleFavorite={handleToggleFavorite}
              onTriggerTestAzan={handleTriggerTestAzan}
              onBackHome={handleBackHome}
              onOpenAzan={handleOpenAzan}
              onOpenKids={handleOpenKids}
            />
          ) : (
            <CategoryView
              categoryType={activeTab}
              title={activeTab === 'movies' ? 'Movies' : 'Series'}
              items={catalog[activeTab] || EMPTY_CATALOG.items}
              groups={(catalog.groups && catalog.groups[activeTab]) || EMPTY_CATALOG.groups.live}
              favorites={favorites}
              continueWatching={watchProgress}
              watchHistory={watchHistory}
              azanSettings={azanSettings}
              kidsTimer={kidsTimer}
              loadingSource={loadingSource}
              loadingMessage={loadingMessage}
              onSelectItem={handleSelectItem}
              onResumeItem={handleResumeCardSelect}
              onRemoveContinueItem={handleRemoveContinueItem}
              onToggleFavorite={handleToggleFavorite}
              onBackHome={handleBackHome}
              onOpenAzan={handleOpenAzan}
              onOpenKids={handleOpenKids}
            />
          )}
        </div>
      ) : (
        <main className="tv-main">
          <div className="tv-content">
            {activeTab === 'home' && (
              <EntryHubView
                catalog={catalog}
                continueWatching={watchProgress}
                favorites={favorites}
                nextPrayerInfo={nextPrayerInfo}
                kidsTimer={kidsTimer}
                now={now}
                sourceConfig={sourceConfig}
                lastSynced={lastSynced}
                syncingMap={syncingMap}
                onSyncCategory={handleSyncCategory}
                onNavigate={setActiveTab}
                onResumeItem={handleResumeCardSelect}
                onRemoveContinueItem={handleRemoveContinueItem}
                onClearAllContinue={handleClearAllContinue}
                onToggleFavorite={handleToggleFavorite}
              />
            )}

            {activeTab === 'search' && (
              <SearchView
                allItems={catalog.items}
                favorites={favorites}
                onSelectItem={handleSelectItem}
                onToggleFavorite={handleToggleFavorite}
              />
            )}

            {activeTab === 'favorites' && (
              <FavoritesView
                favorites={favorites}
                onSelectItem={handleSelectItem}
                onToggleFavorite={handleToggleFavorite}
              />
            )}

            {activeTab === 'kids' && (
              <KidsTimerView
                kidsTimer={kidsTimer}
                parentPin={parentPin}
                onStartTimer={function (sec) {
                  setKidsLocked(false);
                  setKidsTimer({ active: true, remainingSeconds: sec });
                }}
                onStopTimer={function () {
                  setKidsTimer({ active: false, remainingSeconds: 0 });
                }}
                onChangePin={function (pin) {
                  setParentPin(pin);
                  writeStorage(PARENT_PIN_KEY, pin);
                }}
                onStartLesson={function (lesson) {
                  setActiveLesson(lesson);
                }}
                onStartGame={function (game) {
                  setActiveGame(game);
                }}
                onStartCounting={function (activity) {
                  setActiveGame(activity);
                }}
                refreshKey={activeLesson || activeGame ? 1 : 0}
                onLoadKidsM3u={function (url, title) {
                  handleAddKidsChannels(url, title).then(function (ok) {
                    if (ok) setActiveTab('live');
                  });
                }}
                loadingM3u={loadingSource}
              />
            )}

            {activeTab === 'azan' && (
              <PrayerAzanView
                settings={azanSettings}
                nextPrayerInfo={nextPrayerInfo}
                onUpdateSettings={function (next) {
                  saveAzanSettings(next);
                  setAzanSettings(next);
                }}
                onTestAzan={triggerAzan}
                onTestAzanWithVideo={handleTestAzanWithVideo}
              />
            )}

            {activeTab === 'settings' && (
              <SettingsView
                sourceConfig={sourceConfig}
                catalog={catalog}
                parentPin={parentPin}
                convertTsToM3u8={convertTsToM3u8}
                loadingSource={loadingSource}
                sourceStatus={sourceStatus}
                onToggleConvertTs={handleToggleConvertTs}
                onLoadM3uUrl={handleLoadM3uUrl}
                onLoadM3uFileText={handleLoadM3uFileText}
                onLoadXtream={handleLoadXtream}
                onClearCatalog={handleClearCatalog}
                onBackupRestored={handleBackupRestored}
                onAddKidsChannels={function (url, title) {
                  handleAddKidsChannels(url, title).then(function (ok) {
                    if (ok) setActiveTab('live');
                  });
                }}
              />
            )}
          </div>
        </main>
      )}

      {/* Full-Page IPTV Smarters Pro Movie & Series Details View */}
      {detailsItem && (
        <DetailsView
          item={detailsItem}
          xtreamCreds={sourceConfig && sourceConfig.xtream}
          allSeriesItems={catalog.series}
          allMoviesItems={catalog.movies}
          watchProgress={watchProgress}
          watchHistory={watchHistory}
          favorites={favorites}
          isFavorite={favorites.some(function (f) { return f.id === detailsItem.id; })}
          selectedPerson={detailsPerson}
          onSelectPerson={handleSelectCastPerson}
          onClosePerson={handleCloseCastPerson}
          onOpenRelatedItem={handleOpenRelatedItem}
          onToggleFavorite={handleToggleFavorite}
          onPlayDirect={handleDetailsPlayDirect}
          onSelectEpisode={handleDetailsSelectEpisode}
          onResetProgress={handleResetProgress}
          onRemoveContinue={handleRemoveContinueEntry}
          onBack={handleBackDetails}
        />
      )}

      {/* Fullscreen Video Player */}
      {playingItem && (
        <VideoPlayer
          item={playingItem}
          startSeconds={playingStartSec}
          liveChannels={catalog.live}
          episodeQueue={playingEpisodeQueue}
          xtreamCreds={sourceConfig && sourceConfig.xtream}
          isFavorite={favorites.some(function (f) { return f.id === playingItem.id; })}
          externalPauseReason={externalPauseReason}
          onToggleFavorite={handleToggleFavorite}
          onSaveProgress={handleSaveProgress}
          onSwitchChannel={function (ch) {
            setPlayingStartSec(0);
            setPlayingItem(ch);
          }}
          onSwitchEpisode={function (ep) {
            setPlayingStartSec(0);
            setPlayingItem(ep);
          }}
          onTriggerTestAzan={function () {
            triggerAzan(nextPrayerInfo && nextPrayerInfo.prayer);
          }}
          onClose={function () {
            setPlayingItem(null);
            setPlayingEpisodeQueue([]);
          }}
        />
      )}

      {/* Fullscreen Offline Kids Learning Player */}
      {activeLesson && (
        <KidsLearningPlayer
          lesson={activeLesson}
          externalPauseReason={externalPauseReason}
          onTriggerTestAzan={function () {
            triggerAzan(nextPrayerInfo && nextPrayerInfo.prayer);
          }}
          onClose={function () { setActiveLesson(null); }}
        />
      )}

      {/* Fullscreen Counting Studio (animal counting activities) */}
      {activeGame && activeGame.mode && (
        <KidsCountingStudio
          activity={activeGame}
          externalPauseReason={externalPauseReason}
          onClose={function () { setActiveGame(null); }}
        />
      )}

      {/* Fullscreen Preschool Interactive Game */}
      {activeGame && !activeGame.mode && (
        <KidsGamePlayer
          game={activeGame}
          externalPauseReason={externalPauseReason}
          onTriggerTestAzan={function () {
            triggerAzan(nextPrayerInfo && nextPrayerInfo.prayer);
          }}
          onClose={function () { setActiveGame(null); }}
        />
      )}

      {/* Continue Watching Resume / Start Over Prompt */}
      <ResumePromptModal
        entry={resumePromptEntry}
        onResume={function (entry) {
          setResumePromptEntry(null);
          startPlayback(entry, entry.currentTime || 0, entry._episodeQueue);
        }}
        onStartOver={function (entry) {
          setResumePromptEntry(null);
          handleResetProgress(entry);
          startPlayback(
            Object.assign({}, entry, { currentTime: 0, progressPercent: 0 }),
            0,
            entry._episodeQueue
          );
        }}
        onClose={function () { setResumePromptEntry(null); }}
      />

      {/* Xtream Series Episode Selector */}
      <SeriesModal
        seriesItem={seriesModalItem}
        xtreamCreds={sourceConfig && sourceConfig.xtream}
        watchProgress={watchProgress}
        onPlayEpisode={function (ep) {
          setSeriesModalItem(null);
          handleSelectItem(ep);
        }}
        onResumeEpisode={function (ep, startSec) {
          setSeriesModalItem(null);
          startPlayback(ep, startSec || 0);
        }}
        onClose={function () { setSeriesModalItem(null); }}
      />

      {/* IPTV Smarters Pro Cold-Load Content Spinner Overlay */}
      {loadingSource && catalog.items.length === 0 && !isCategoryWorkspace && (
        <div className="smarters-loading-overlay" role="status" aria-live="polite">
          <div className="smarters-loading-card">
            <LoadingSpinner
              size={68}
              label="Loading Asyad TV Content..."
              sublabel={loadingMessage || 'Downloading Live TV, Movies & Series from your server'}
            />
          </div>
        </div>
      )}

      {/* Kids Timer Screen Lock Overlay */}
      {kidsLocked && (
        <KidsLockOverlay
          parentPin={parentPin}
          onUnlock={function () { setKidsLocked(false); }}
        />
      )}

      {/* Favorite Added / Removed Toast (Long-Press OK Feedback) */}
      {favToast && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: 'fixed',
            top: 86,
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '12px 26px',
            borderRadius: 999,
            backgroundColor: 'rgba(8, 14, 26, 0.95)',
            border: '2px solid #facc15',
            color: '#fef08a',
            fontSize: 20,
            fontWeight: 800,
            boxShadow: '0 12px 34px rgba(0, 0, 0, 0.75)',
            zIndex: 220,
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
          }}
          dir="auto"
        >
          {favToast}
        </div>
      )}

      {/* Double-Back Hint Toast on Home Screen */}
      {exitHintToast && !showExitConfirm && (
        <div className="exit-hint-toast" role="status" aria-live="polite">
          Press Back again to exit Asyad TV
        </div>
      )}

      {/* Remove from Continue Watching Confirmation Modal */}
      {confirmRemoveContinue && (
        <div
          className="modal-backdrop"
          data-modal-scope="remove-continue-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="remove-continue-title"
          style={{ zIndex: 250 }}
        >
          <div className="exit-modal-card">
            <h2 id="remove-continue-title" className="exit-modal-title">
              Remove from Continue Watching?
            </h2>
            <p className="exit-modal-sub" dir="auto" style={{ marginBottom: 10, color: '#f8fafc', fontWeight: 700 }}>
              &ldquo;{confirmRemoveContinue.title}&rdquo;
            </p>
            <p className="exit-modal-sub" style={{ marginBottom: 30 }}>
              Remove this item from Continue Watching? • <span dir="rtl">هل تريد الإزالة من متابعة المشاهدة؟</span>
            </p>
            <div className="exit-modal-actions">
              <button
                type="button"
                data-focusable="true"
                className="exit-btn-cancel remove-confirm-keep"
                style={{ marginRight: 20 }}
                onClick={handleCancelRemoveContinue}
              >
                No, Keep
              </button>
              <button
                type="button"
                data-focusable="true"
                className="exit-btn-confirm remove-confirm-yes"
                style={{ marginRight: 0 }}
                onClick={handleConfirmRemoveContinue}
              >
                Yes, Remove
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Exit App Confirmation Modal (Double-Back on Home Screen) */}
      {showExitConfirm && (
        <div
          className="modal-backdrop"
          data-modal-scope="exit-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="exit-modal-title"
          style={{ zIndex: 240 }}
        >
          <div className="exit-modal-card">
            <h2 id="exit-modal-title" className="exit-modal-title">
              Exit Asyad TV?
            </h2>
            <p className="exit-modal-sub">
              Do you want to close the app? • هل تريد الخروج من التطبيق؟
            </p>
            <div className="exit-modal-actions">
              <button
                type="button"
                data-focusable="true"
                className="exit-btn-confirm"
                onClick={handleConfirmExitApp}
              >
                Yes, Exit
              </button>
              <button
                type="button"
                data-focusable="true"
                className="exit-btn-cancel"
                onClick={function () { setShowExitConfirm(false); }}
              >
                No, Stay
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Arabic Azan Overlay */}
      <AzanOverlay
        activePrayer={activeAzanPrayer}
        wasVideoPaused={Boolean(playingItem || activeLesson || activeGame || activeTab === 'live')}
        onDismiss={dismissAzan}
      />
    </div>
  );
}
