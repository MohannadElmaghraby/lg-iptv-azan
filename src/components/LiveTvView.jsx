import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import Hls from 'hls.js';
import AppIcon from './AppIcon.jsx';
import LoadingSpinner from './LoadingSpinner.jsx';
import PinnedCategoryRow from './PinnedCategoryRow.jsx';
import AspectRatioDrawer from './AspectRatioDrawer.jsx';
import {
  DEFAULT_ASPECT_STATE,
  buildVideoAspectStyle,
  getAspectDisplayLabel,
  isDefaultAspectState,
} from '../utils/videoAspect.js';
import {
  normalizeSearchText,
  prepareSearchIndex,
  searchCatalog,
} from '../utils/search.js';
import { formatPlaybackTime } from '../utils/watchProgress.js';
import { formatCountdown, getNextPrayerInfo } from '../utils/azan.js';
import { fetchXtreamShortEpg } from '../utils/xtreamClient.js';
import { WEBOS_KEYS, focusElement } from '../utils/spatialNav.js';
import {
  loadPinnedCategories,
  togglePinnedCategory,
  partitionPinnedGroups,
} from '../utils/pinnedCategories.js';
import {
  MAX_AUTO_RETRIES,
  RETRY_BACKOFF_MS,
  MAX_BG_HLS_RECOVERIES,
  buildResilientHlsConfig,
  isWebOsTv,
  shouldPreferNativeLive,
  planStreamAttempt,
  attachNativeSource,
  detachVideoSource,
  getBufferedAheadSeconds,
  canSoftRecoverHlsInBackground,
  createStallWatchdog,
} from '../utils/streamResilience.js';

const INITIAL_GROUPS = 30;
const GROUPS_BATCH = 25;
const INITIAL_CHANNELS = 45;
const CHANNELS_BATCH = 30;
const LONG_PRESS_MS = 550;

function formatEpgClock(tsMs, fallbackStr) {
  if (tsMs && isFinite(tsMs) && tsMs > 0) {
    try {
      const d = new Date(tsMs);
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      return hh + ':' + mm;
    } catch (e) { /* ignore */ }
  }
  if (fallbackStr && typeof fallbackStr === 'string') {
    const m = fallbackStr.match(/(\d{2}:\d{2})/);
    if (m) return m[1];
  }
  return '';
}

function computeEpgProgress(ep) {
  if (!ep || !ep.startTimestamp || !ep.stopTimestamp) return 0;
  const total = ep.stopTimestamp - ep.startTimestamp;
  if (total <= 0) return 0;
  const elapsed = Date.now() - ep.startTimestamp;
  return Math.max(0, Math.min(100, Math.round((elapsed / total) * 100)));
}

// Isolated 1-second prayer countdown pill so the 1s tick never re-renders the channel list
const LivePrayerPill = React.memo(function LivePrayerPill({ azanSettings, onOpenAzan }) {
  const [tick, setTick] = useState(function () { return Date.now(); });

  useEffect(function () {
    const id = setInterval(function () {
      setTick(Date.now());
    }, 1000);
    return function () { clearInterval(id); };
  }, []);

  if (!azanSettings || !onOpenAzan) return null;
  const info = getNextPrayerInfo(new Date(tick), azanSettings);
  const prayer = info && info.prayer;
  if (!prayer) return null;

  return (
    <div
      role="button"
      className="status-pill prayer"
      style={{ padding: '6px 14px', fontSize: 14, cursor: 'pointer' }}
      onClick={onOpenAzan}
      title="Next Prayer Countdown"
    >
      <span dir="rtl" style={{ marginRight: 6 }}>{prayer.ar}</span>
      <span>• {prayer.en} {formatCountdown(info.remainingMs)}</span>
    </div>
  );
});

const LiveChannelRow = React.memo(function LiveChannelRow({
  channel,
  index,
  isPlaying,
  isFavorite,
  onActivate,
  onToggleFavorite,
}) {
  const [logoErr, setLogoErr] = useState(false);
  const holdTimerRef = useRef(null);
  const holdTriggeredRef = useRef(false);

  const clearHold = function () {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  useEffect(function () {
    return clearHold;
  }, []);

  const handleKeyDown = function (e) {
    const code = e.keyCode || e.which;
    if (code !== WEBOS_KEYS.OK) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    holdTriggeredRef.current = false;
    clearHold();
    if (onToggleFavorite) {
      holdTimerRef.current = setTimeout(function () {
        holdTriggeredRef.current = true;
        onToggleFavorite(channel);
      }, LONG_PRESS_MS);
    }
  };

  const handleKeyUp = function (e) {
    const code = e.keyCode || e.which;
    if (code !== WEBOS_KEYS.OK) return;
    e.preventDefault();
    e.stopPropagation();
    clearHold();
    if (holdTriggeredRef.current) {
      holdTriggeredRef.current = false;
      return;
    }
    onActivate(channel);
  };

  const handleMouseDown = function (e) {
    if (e && e.button !== 0) return;
    holdTriggeredRef.current = false;
    clearHold();
    if (onToggleFavorite) {
      holdTimerRef.current = setTimeout(function () {
        holdTriggeredRef.current = true;
        onToggleFavorite(channel);
      }, LONG_PRESS_MS);
    }
  };

  const handleClick = function () {
    clearHold();
    if (holdTriggeredRef.current) {
      holdTriggeredRef.current = false;
      return;
    }
    onActivate(channel);
  };

  return (
    <button
      type="button"
      data-focusable="true"
      data-live-ch-idx={index}
      data-live-ch-id={channel.id}
      className={'live-channel-row' + (isPlaying ? ' playing' : '')}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onMouseDown={handleMouseDown}
      onMouseUp={clearHold}
      onMouseLeave={clearHold}
      onBlur={clearHold}
    >
      <span className="live-ch-num">{index + 1}</span>
      <div className="live-ch-logo">
        {channel.logo && !logoErr ? (
          <img
            src={channel.logo}
            alt=""
            loading="lazy"
            onError={function () { setLogoErr(true); }}
          />
        ) : (
          <AppIcon name="live" size={22} color="#38bdf8" />
        )}
      </div>
      <div className="live-ch-info">
        <div className="live-ch-name" dir="auto">{channel.title}</div>
        <div className="live-ch-meta">
          {isPlaying && <span className="live-ch-playing-pill">● LIVE</span>}
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} dir="auto">
            {isPlaying ? 'Press OK again for Full Screen' : (channel.group || 'Live TV')}
          </span>
        </div>
      </div>
      {isFavorite && <span className="live-ch-star" aria-label="Favorite">★</span>}
    </button>
  );
});

const LiveTvView = React.memo(function LiveTvView({
  items,
  groups,
  favorites,
  xtreamCreds,
  azanSettings,
  kidsTimer,
  externalPauseReason,
  loadingSource,
  loadingMessage,
  onToggleFavorite,
  onTriggerTestAzan,
  onBackHome,
  onOpenAzan,
  onOpenKids,
}) {
  const [selectedMenu, setSelectedMenu] = useState('ALL'); // 'ALL' | 'FAVORITES' | groupName
  const [catQuery, setCatQuery] = useState('');
  const [catSearchEditing, setCatSearchEditing] = useState(false);
  const [visibleGroupCount, setVisibleGroupCount] = useState(INITIAL_GROUPS);
  const [visibleChannelCount, setVisibleChannelCount] = useState(INITIAL_CHANNELS);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [ready, setReady] = useState(false);

  // Active Live TV Preview & Seamless Full Screen state
  const [activeChannel, setActiveChannel] = useState(null);
  const [isFullScreen, setIsFullScreen] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [streamError, setStreamError] = useState('');
  const [retryStatus, setRetryStatus] = useState('');
  const [manualRetryCount, setManualRetryCount] = useState(0);
  const [usingNativeFallback, setUsingNativeFallback] = useState(false);
  const [aspectState, setAspectState] = useState(DEFAULT_ASPECT_STATE);
  const [qualities, setQualities] = useState([]);
  const [selectedQuality, setSelectedQuality] = useState(-1);
  const [audioTracks, setAudioTracks] = useState([]);
  const [selectedAudio, setSelectedAudio] = useState(0);
  const [openDrawer, setOpenDrawer] = useState(null);
  const [fsOsdVisible, setFsOsdVisible] = useState(false);
  const [hudToast, setHudToast] = useState('');
  const [pinnedCategories, setPinnedCategories] = useState(function () {
    return loadPinnedCategories('live');
  });
  const [pinToast, setPinToast] = useState('');

  // Now Playing & Up Next EPG
  const [epgList, setEpgList] = useState([]);
  const [epgLoading, setEpgLoading] = useState(false);
  const [previewRect, setPreviewRect] = useState({ top: 82, left: 976, width: 918, height: 506 });

  const videoRef = useRef(null);
  const hlsRef = useRef(null);
  const previewSlotRef = useRef(null);
  const catInputRef = useRef(null);
  const chSearchInputRef = useRef(null);
  const catListRef = useRef(null);
  const chListRef = useRef(null);
  const fullScreenBtnRef = useRef(null);
  const fsExitBtnRef = useRef(null);
  const fsOsdTimerRef = useRef(null);
  const fsOsdNavModeRef = useRef(false);
  const hudTimerRef = useRef(null);
  const groupBufferTimerRef = useRef(null);
  const chBufferTimerRef = useRef(null);
  const pinToastTimerRef = useRef(null);
  const pinFocusTimerRef = useRef(null);
  const pinnedCategoriesRef = useRef(pinnedCategories);
  pinnedCategoriesRef.current = pinnedCategories;
  const wasPlayingRef = useRef(false);
  const prevPauseReasonRef = useRef(null);
  const externalPauseReasonRef = useRef(externalPauseReason);
  externalPauseReasonRef.current = externalPauseReason;
  const epgCacheRef = useRef(Object.create(null));

  // Measure the exact screen rect of the preview slot so the document.body video portal aligns pixel-perfectly
  const measurePreviewSlot = useCallback(function () {
    const slot = previewSlotRef.current;
    if (!slot || !slot.getBoundingClientRect) return;
    const r = slot.getBoundingClientRect();
    if (r && r.width > 100 && r.height > 100) {
      const nextTop = Math.round(r.top);
      const nextLeft = Math.round(r.left);
      const nextWidth = Math.round(r.width);
      const nextHeight = Math.round(r.height);
      setPreviewRect(function (prev) {
        if (
          prev.top === nextTop &&
          prev.left === nextLeft &&
          prev.width === nextWidth &&
          prev.height === nextHeight
        ) {
          return prev;
        }
        return { top: nextTop, left: nextLeft, width: nextWidth, height: nextHeight };
      });
    }
  }, []);

  const hasActiveChannel = Boolean(activeChannel);

  useEffect(function () {
    measurePreviewSlot();
    const t = setTimeout(function () {
      measurePreviewSlot();
      if (videoRef.current) {
        try { void videoRef.current.offsetHeight; } catch (e) { /* ignore */ }
      }
    }, 60);
    window.addEventListener('resize', measurePreviewSlot);
    return function () {
      clearTimeout(t);
      window.removeEventListener('resize', measurePreviewSlot);
    };
  }, [measurePreviewSlot, hasActiveChannel, isFullScreen]);

  // Cleanly release hardware decoder when leaving Live TV completely
  useEffect(function () {
    return function () {
      const video = videoRef.current;
      if (video) {
        try {
          video.pause();
          video.removeAttribute('src');
          video.load();
        } catch (e) { /* ignore */ }
      }
    };
  }, []);

  // Defer heavy bucketing by 1 animation frame so opening Live TV shows the loading spinner immediately
  useEffect(function () {
    let cancelled = false;
    let timerId = null;
    const rafId = window.requestAnimationFrame(function () {
      timerId = setTimeout(function () {
        if (!cancelled) setReady(true);
      }, 20);
    });
    return function () {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      if (timerId) clearTimeout(timerId);
    };
  }, []);

  // Auto-highlight the first Live TV channel row immediately when opening Live TV
  useEffect(function () {
    if (!ready) return undefined;
    const focusInitialChannel = function () {
      const workspace = document.querySelector('.live-workspace');
      const active = document.activeElement;
      if (active && active !== document.body && workspace && workspace.contains(active)) return;
      const target =
        (workspace && workspace.querySelector('.live-channel-row')) ||
        (workspace && workspace.querySelector('.live-cat-item'));
      if (target) {
        try { target.focus(); } catch (e) { /* ignore */ }
      }
    };
    const t = setTimeout(focusInitialChannel, 30);
    return function () { clearTimeout(t); };
  }, [ready]);

  // Category search one-click focus
  useEffect(function () {
    if (!catSearchEditing) return undefined;
    const focusCat = function () {
      if (catInputRef.current) {
        try {
          catInputRef.current.focus();
          if (catInputRef.current.click) catInputRef.current.click();
        } catch (e) { /* ignore */ }
      }
    };
    focusCat();
    const t = setTimeout(focusCat, 40);
    return function () { clearTimeout(t); };
  }, [catSearchEditing]);

  // Channel search one-click focus
  useEffect(function () {
    if (!searchOpen) return undefined;
    const focusSearch = function () {
      if (chSearchInputRef.current) {
        try {
          chSearchInputRef.current.focus();
          if (chSearchInputRef.current.click) chSearchInputRef.current.click();
        } catch (e) { /* ignore */ }
      }
    };
    focusSearch();
    const t = setTimeout(focusSearch, 40);
    return function () { clearTimeout(t); };
  }, [searchOpen]);

  // Debounce channel search
  useEffect(function () {
    const t = setTimeout(function () {
      setDebouncedQuery(query);
      setVisibleChannelCount(INITIAL_CHANNELS);
      if (chListRef.current) chListRef.current.scrollTop = 0;
    }, 100);
    return function () { clearTimeout(t); };
  }, [query]);

  useEffect(function () {
    setVisibleGroupCount(INITIAL_GROUPS);
    if (catListRef.current) catListRef.current.scrollTop = 0;
  }, [catQuery]);

  // Pre-bucket Live TV channels by category
  const { byGroup, groupCounts } = useMemo(function () {
    const buckets = Object.create(null);
    const counts = Object.create(null);
    if (!ready) return { byGroup: buckets, groupCounts: counts };
    const list = items || [];
    for (let i = 0; i < list.length; i += 1) {
      const it = list[i];
      const g = it.group || 'Uncategorized';
      if (!buckets[g]) {
        buckets[g] = [it];
        counts[g] = 1;
      } else {
        buckets[g].push(it);
        counts[g] += 1;
      }
    }
    return { byGroup: buckets, groupCounts: counts };
  }, [items, ready]);

  const liveFavorites = useMemo(function () {
    return (favorites || []).filter(function (f) { return f.type === 'live'; });
  }, [favorites]);

  const favIdMap = useMemo(function () {
    const map = Object.create(null);
    for (let i = 0; i < liveFavorites.length; i += 1) {
      if (liveFavorites[i] && liveFavorites[i].id) map[liveFavorites[i].id] = true;
    }
    return map;
  }, [liveFavorites]);

  const filteredGroups = useMemo(function () {
    const all = groups || [];
    const norm = normalizeSearchText(catQuery);
    if (!norm) return all;
    return all.filter(function (g) {
      return normalizeSearchText(g).indexOf(norm) !== -1;
    });
  }, [groups, catQuery]);

  const { pinnedGroups, unpinnedGroups } = useMemo(function () {
    return partitionPinnedGroups(filteredGroups, pinnedCategories);
  }, [filteredGroups, pinnedCategories]);

  const visibleUnpinnedGroups = useMemo(function () {
    if (unpinnedGroups.length <= visibleGroupCount) return unpinnedGroups;
    return unpinnedGroups.slice(0, visibleGroupCount);
  }, [unpinnedGroups, visibleGroupCount]);

  const baseChannels = useMemo(function () {
    if (!ready) return [];
    if (selectedMenu === 'FAVORITES') return liveFavorites;
    if (selectedMenu === 'ALL') return items || [];
    return byGroup[selectedMenu] || [];
  }, [ready, selectedMenu, items, byGroup, liveFavorites]);

  const hasSearchQuery = debouncedQuery.trim().length > 0;
  const searchIndex = useMemo(function () {
    if (!ready || !hasSearchQuery) return null;
    return prepareSearchIndex(baseChannels);
  }, [ready, baseChannels, hasSearchQuery]);

  const filteredChannels = useMemo(function () {
    if (!ready) return [];
    if (hasSearchQuery && searchIndex) {
      return searchCatalog(searchIndex, debouncedQuery, { category: 'all', limit: 240 }).results;
    }
    return baseChannels;
  }, [ready, baseChannels, searchIndex, hasSearchQuery, debouncedQuery]);

  const visibleChannels = useMemo(function () {
    if (filteredChannels.length <= visibleChannelCount) return filteredChannels;
    return filteredChannels.slice(0, visibleChannelCount);
  }, [filteredChannels, visibleChannelCount]);

  // Deferred batch expansion for smooth zero-lag scrolling
  const scheduleMoreGroups = useCallback(function () {
    if (groupBufferTimerRef.current) return;
    groupBufferTimerRef.current = setTimeout(function () {
      groupBufferTimerRef.current = null;
      setVisibleGroupCount(function (prev) {
        if (prev >= unpinnedGroups.length) return prev;
        return Math.min(unpinnedGroups.length, prev + GROUPS_BATCH);
      });
    }, 65);
  }, [unpinnedGroups.length]);

  const scheduleMoreChannels = useCallback(function () {
    if (chBufferTimerRef.current) return;
    chBufferTimerRef.current = setTimeout(function () {
      chBufferTimerRef.current = null;
      setVisibleChannelCount(function (prev) {
        if (prev >= filteredChannels.length) return prev;
        return Math.min(filteredChannels.length, prev + CHANNELS_BATCH);
      });
    }, 65);
  }, [filteredChannels.length]);

  const handleTogglePinCategory = useCallback(function (groupName) {
    if (!groupName) return;
    const res = togglePinnedCategory(pinnedCategoriesRef.current, groupName, 'live');
    setPinnedCategories(res.list);
    setPinToast(res.pinned ? ('Pinned "' + groupName + '" to top') : ('Unpinned "' + groupName + '"'));
    if (pinToastTimerRef.current) clearTimeout(pinToastTimerRef.current);
    pinToastTimerRef.current = setTimeout(function () {
      pinToastTimerRef.current = null;
      setPinToast('');
    }, 2200);
    if (pinFocusTimerRef.current) clearTimeout(pinFocusTimerRef.current);
    pinFocusTimerRef.current = setTimeout(function () {
      pinFocusTimerRef.current = null;
      const listEl = catListRef.current;
      if (!listEl) return;
      const rows = listEl.querySelectorAll('[data-cat-group]');
      for (let i = 0; i < rows.length; i += 1) {
        if (rows[i].getAttribute('data-cat-group') === groupName) {
          try { rows[i].focus(); } catch (e) { /* ignore */ }
          break;
        }
      }
    }, 30);
  }, []);

  useEffect(function () {
    return function () {
      if (groupBufferTimerRef.current) clearTimeout(groupBufferTimerRef.current);
      if (chBufferTimerRef.current) clearTimeout(chBufferTimerRef.current);
      if (fsOsdTimerRef.current) clearTimeout(fsOsdTimerRef.current);
      if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
      if (pinToastTimerRef.current) clearTimeout(pinToastTimerRef.current);
      if (pinFocusTimerRef.current) clearTimeout(pinFocusTimerRef.current);
    };
  }, []);

  const showHudToast = useCallback(function (text) {
    setHudToast(text);
    if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
    hudTimerRef.current = setTimeout(function () { setHudToast(''); }, 1800);
  }, []);

  const hideFsOsd = useCallback(function () {
    if (fsOsdTimerRef.current) {
      clearTimeout(fsOsdTimerRef.current);
      fsOsdTimerRef.current = null;
    }
    fsOsdNavModeRef.current = false;
    setOpenDrawer(null);
    setFsOsdVisible(false);
  }, []);

  const showFsOsd = useCallback(function (enterNavMode) {
    setFsOsdVisible(true);
    if (enterNavMode === true) {
      fsOsdNavModeRef.current = true;
    } else if (enterNavMode === false) {
      fsOsdNavModeRef.current = false;
    }
    if (fsOsdTimerRef.current) clearTimeout(fsOsdTimerRef.current);
    fsOsdTimerRef.current = setTimeout(function () {
      fsOsdNavModeRef.current = false;
      setFsOsdVisible(false);
      setOpenDrawer(null);
    }, enterNavMode === true ? 5000 : 3800);

    if (enterNavMode === true) {
      setTimeout(function () {
        const osdEl = document.querySelector('.live-video-portal.fullscreen .player-osd');
        if (osdEl && (!document.activeElement || !osdEl.contains(document.activeElement))) {
          if (fsExitBtnRef.current) {
            try { fsExitBtnRef.current.focus(); } catch (e) { /* ignore */ }
          }
        }
      }, 20);
    }
  }, []);

  // Fetch Now Playing & Up Next EPG (cached 5 min, deferred 450ms so Live TV video starts first with zero contention)
  useEffect(function () {
    let active = true;
    let deferTimer = null;
    if (!activeChannel || activeChannel.source !== 'xtream' || !activeChannel.streamId || !xtreamCreds) {
      setEpgList([]);
      setEpgLoading(false);
      return undefined;
    }

    const cacheKey = String(activeChannel.streamId);
    const cached = epgCacheRef.current[cacheKey];
    if (cached && (Date.now() - cached.ts) < 300000) {
      setEpgList(cached.list);
      setEpgLoading(false);
      return undefined;
    }

    setEpgList([]);
    setEpgLoading(true);
    deferTimer = setTimeout(function () {
      if (!active) return;
      fetchXtreamShortEpg(xtreamCreds, activeChannel.streamId, 4)
        .then(function (list) {
          const safeList = list || [];
          epgCacheRef.current[cacheKey] = { ts: Date.now(), list: safeList };
          if (active) setEpgList(safeList);
        })
        .catch(function () {
          if (active) setEpgList([]);
        })
        .finally(function () {
          if (active) setEpgLoading(false);
        });
    }, 450);

    return function () {
      active = false;
      if (deferTimer) clearTimeout(deferTimer);
    };
  }, [activeChannel, xtreamCreds]);

  // Fast HLS + Native Live Stream Playback with deep buffer, silent background HLS recovery & stall watchdog
  useEffect(function () {
    const video = videoRef.current;
    if (!video || !activeChannel || !activeChannel.url) {
      setIsBuffering(false);
      setStreamError('');
      setRetryStatus('');
      return undefined;
    }

    let cancelled = false;
    let retryCount = 0;
    let retryTimer = null;
    let bgHlsTimer = null;
    let stableTimer = null;
    let exhausted = false;
    let isDetaching = false;
    let bgHlsRecoveries = 0;
    let hlsMediaRetried = false;
    let hasLoadedManifest = false;
    let triedFastNative = false;
    let lastErrorDetail = '';

    setStreamError('');
    setRetryStatus('');
    setUsingNativeFallback(false);
    setIsBuffering(true);
    setQualities([]);
    setSelectedQuality(-1);
    setAudioTracks([]);
    setSelectedAudio(0);

    const url = activeChannel.url;
    const rawUrl = activeChannel.rawUrl || url;
    const isLikelyMp4 = /\.(mp4|mkv|webm|mov|m4v)(\?.*)?$/i.test(url);
    const isWebOs = isWebOsTv();
    const preferNative = shouldPreferNativeLive(video);

    const clearRetryTimers = function () {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (bgHlsTimer) {
        clearTimeout(bgHlsTimer);
        bgHlsTimer = null;
      }
      if (stableTimer) {
        clearTimeout(stableTimer);
        stableTimer = null;
      }
    };

    const destroyHls = function () {
      if (bgHlsTimer) {
        clearTimeout(bgHlsTimer);
        bgHlsTimer = null;
      }
      if (hlsRef.current) {
        try { hlsRef.current.destroy(); } catch (e) { /* ignore */ }
        hlsRef.current = null;
      }
    };

    const refreshTracks = function () {
      const hls = hlsRef.current;
      if (hls && Array.isArray(hls.audioTracks) && hls.audioTracks.length > 0) {
        setAudioTracks(
          hls.audioTracks.map(function (a, idx) {
            return { index: idx, label: a.name || a.lang || ('Audio ' + (idx + 1)) };
          })
        );
      } else if (video && video.audioTracks && video.audioTracks.length > 0) {
        const nat = [];
        for (let i = 0; i < video.audioTracks.length; i += 1) {
          const at = video.audioTracks[i];
          nat.push({ index: i, label: at.label || at.language || ('Audio ' + (i + 1)) });
        }
        setAudioTracks(nat);
      }
    };

    const onNativeError = function () {
      if (cancelled || isDetaching || hlsRef.current) return;
      const err = video.error;
      // Ignore MEDIA_ERR_ABORTED (1) triggered during channel switches / reloads
      if (err && err.code === 1) return;
      const hasActiveSource = Boolean(video.getAttribute('src') || (video.querySelector && video.querySelector('source')));
      if (!hasActiveSource) return;
      lastErrorDetail = err ? ('Native MediaError ' + err.code) : 'Native source load error';
      scheduleRetry();
    };

    const startNative = function (targetUrl) {
      setUsingNativeFallback(true);
      destroyHls();
      const nextSrc = targetUrl || url;
      isDetaching = true;
      detachVideoSource(video);
      isDetaching = false;
      attachNativeSource(video, nextSrc, {
        useSourceTag: isWebOs,
        onSourceError: onNativeError,
      });
    };

    const startHls = function (targetUrl) {
      setUsingNativeFallback(false);
      destroyHls();
      bgHlsRecoveries = 0;
      hlsMediaRetried = false;
      hasLoadedManifest = false;
      isDetaching = true;
      detachVideoSource(video);
      isDetaching = false;
      const hls = new Hls(buildResilientHlsConfig(true));
      hlsRef.current = hls;
      hls.loadSource(targetUrl);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, function (_ev, data) {
        if (cancelled) return;
        hasLoadedManifest = true;
        if (data && Array.isArray(data.levels)) {
          setQualities(
            data.levels.map(function (lvl, idx) {
              return { index: idx, label: lvl.height ? lvl.height + 'p' : 'Level ' + (idx + 1) };
            })
          );
        }
        refreshTracks();
        video.play().catch(function () {});
      });

      hls.on(Hls.Events.FRAG_LOADED, function () {
        if (!cancelled) bgHlsRecoveries = 0;
      });

      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, refreshTracks);

      hls.on(Hls.Events.ERROR, function (_ev, data) {
        if (cancelled || !data || !data.fatal) return;
        const codePart = data.response && typeof data.response.code === 'number' ? (' HTTP ' + data.response.code) : '';
        lastErrorDetail = 'HLS ' + (data.details || data.type || 'error') + codePart;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !hlsMediaRetried) {
          hlsMediaRetried = true;
          hls.recoverMediaError();
          return;
        }
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          // If XHR was outright CORS-blocked (HTTP status 0) before manifest ever parsed,
          // try native <video> once right away instead of waiting for retry backoff.
          const isCorsBlocked = Boolean(data.response && data.response.code === 0);
          if (!hasLoadedManifest && isCorsBlocked && !triedFastNative) {
            triedFastNative = true;
            destroyHls();
            startNative(rawUrl !== url ? rawUrl : url);
            return;
          }
          const ahead = getBufferedAheadSeconds(video);
          if (canSoftRecoverHlsInBackground(ahead, bgHlsRecoveries, MAX_BG_HLS_RECOVERIES)) {
            bgHlsRecoveries += 1;
            const bgDelay = Math.min(3000, bgHlsRecoveries * 900);
            if (bgHlsTimer) clearTimeout(bgHlsTimer);
            bgHlsTimer = setTimeout(function () {
              bgHlsTimer = null;
              if (!cancelled && hlsRef.current === hls) {
                try { hls.startLoad(); } catch (e) { /* ignore */ }
              }
            }, bgDelay);
            return;
          }
          if (hasLoadedManifest && bgHlsRecoveries === 0) {
            bgHlsRecoveries += 1;
            try { hls.startLoad(); } catch (e) { /* ignore */ }
            return;
          }
        }
        destroyHls();
        scheduleRetry();
      });
    };

    const launchStream = function (attemptNum) {
      if (cancelled) return;
      watchdog.reset(false);
      const plan = planStreamAttempt({
        attemptNum,
        url,
        rawUrl,
        isLikelyMp4,
        hlsSupported: Hls.isSupported(),
        preferNative,
      });
      if (plan.mode === 'hls') {
        startHls(plan.targetUrl);
      } else {
        startNative(plan.targetUrl);
      }
    };

    const scheduleRetry = function () {
      if (cancelled || retryTimer) return;
      if (stableTimer) {
        clearTimeout(stableTimer);
        stableTimer = null;
      }
      if (retryCount >= MAX_AUTO_RETRIES) {
        exhausted = true;
        setIsBuffering(false);
        setRetryStatus('');
        setStreamError(
          'Unable to play this channel after ' + MAX_AUTO_RETRIES + ' reconnect attempts.' +
          (lastErrorDetail ? (' (' + lastErrorDetail + ')') : '')
        );
        return;
      }
      retryCount += 1;
      const attempt = retryCount;
      const delayMs = RETRY_BACKOFF_MS[Math.min(attempt - 1, RETRY_BACKOFF_MS.length - 1)];
      setStreamError('');
      setIsBuffering(true);
      setRetryStatus('Reconnecting (Attempt ' + attempt + ' of ' + MAX_AUTO_RETRIES + ')...');
      retryTimer = setTimeout(function () {
        retryTimer = null;
        if (cancelled) return;
        launchStream(attempt);
      }, delayMs);
    };

    const watchdog = createStallWatchdog({
      getVideo: function () { return video; },
      isBlocked: function () {
        return cancelled || exhausted || Boolean(retryTimer) || Boolean(bgHlsTimer) || Boolean(externalPauseReasonRef.current);
      },
      onStallDetected: function (info) {
        if (cancelled) return;
        lastErrorDetail = 'Stream stalled (' + (info && info.kind ? info.kind : 'timeout') + ')';
        if (hlsRef.current && bgHlsRecoveries < 2) {
          bgHlsRecoveries += 1;
          try { hlsRef.current.startLoad(); } catch (e) { /* ignore */ }
          return;
        }
        destroyHls();
        scheduleRetry();
      },
    });

    launchStream(0);
    watchdog.start();

    const onWaiting = function () { setIsBuffering(true); };
    const onFirstFrame = function () {
      setIsBuffering(false);
      setRetryStatus('');
      setStreamError('');
    };
    const onPlaying = function () {
      setIsBuffering(false);
      setRetryStatus('');
      setStreamError('');
      watchdog.markPlaying();
      if (stableTimer) clearTimeout(stableTimer);
      stableTimer = setTimeout(function () {
        stableTimer = null;
        if (!cancelled) {
          retryCount = 0;
          bgHlsRecoveries = 0;
        }
      }, 5000);
    };
    const onEnded = function () {
      if (!cancelled) {
        lastErrorDetail = 'Stream ended unexpectedly';
        scheduleRetry();
      }
    };

    video.addEventListener('waiting', onWaiting);
    video.addEventListener('loadeddata', onFirstFrame);
    video.addEventListener('canplay', onFirstFrame);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('ended', onEnded);
    video.addEventListener('error', onNativeError);

    return function () {
      cancelled = true;
      isDetaching = true;
      watchdog.stop();
      clearRetryTimers();
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('loadeddata', onFirstFrame);
      video.removeEventListener('canplay', onFirstFrame);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('error', onNativeError);
      destroyHls();
      detachVideoSource(video);
    };
  }, [activeChannel, manualRetryCount]);

  // Auto-pause & auto-resume for Azan and Kids Lock
  useEffect(function () {
    const video = videoRef.current;
    if (!video || !activeChannel) return;
    if (externalPauseReason && !prevPauseReasonRef.current) {
      wasPlayingRef.current = !video.paused;
      if (!video.paused) video.pause();
    } else if (!externalPauseReason && prevPauseReasonRef.current) {
      if (prevPauseReasonRef.current === 'azan' && wasPlayingRef.current) {
        video.play().catch(function () {});
      }
      wasPlayingRef.current = false;
    }
    prevPauseReasonRef.current = externalPauseReason;
  }, [externalPauseReason, activeChannel]);

  // Focus active channel row when shrinking back from Full Screen to 3-pane Preview
  const exitFullScreenToPreview = useCallback(function () {
    hideFsOsd();
    setIsFullScreen(false);
    setTimeout(function () {
      if (activeChannel && chListRef.current) {
        const rows = chListRef.current.querySelectorAll('.live-channel-row');
        for (let i = 0; i < rows.length; i += 1) {
          if (rows[i].getAttribute('data-live-ch-id') === activeChannel.id) {
            focusElement(rows[i]);
            return;
          }
        }
      }
      if (chListRef.current) {
        const first = chListRef.current.querySelector('.live-channel-row');
        if (first) focusElement(first);
      }
    }, 30);
  }, [activeChannel, hideFsOsd]);

  const enterFullScreen = useCallback(function () {
    if (!activeChannel) return;
    setIsFullScreen(true);
    showFsOsd(false);
  }, [activeChannel, showFsOsd]);

  // 1st click -> Preview channel; 2nd click on same channel -> Full Screen!
  const handleActivateChannel = useCallback(function (channel) {
    if (!channel) return;
    if (activeChannel && activeChannel.id === channel.id) {
      setIsFullScreen(true);
      showFsOsd(false);
    } else {
      setActiveChannel(channel);
    }
  }, [activeChannel, showFsOsd]);

  // Zap to prev (-1) / next (+1) channel in the active category
  const zapChannel = useCallback(function (dir) {
    const list = filteredChannels.length > 0 ? filteredChannels : (items || []);
    if (!activeChannel || list.length < 2) return;
    let idx = -1;
    for (let i = 0; i < list.length; i += 1) {
      if (list[i].id === activeChannel.id) {
        idx = i;
        break;
      }
    }
    if (idx === -1) idx = 0;
    const nextIdx = (idx + dir + list.length) % list.length;
    if (nextIdx >= visibleChannelCount - 10) {
      setVisibleChannelCount(Math.min(list.length, nextIdx + CHANNELS_BATCH));
    }
    setActiveChannel(list[nextIdx]);
    if (isFullScreen) {
      showFsOsd(false);
    }
  }, [activeChannel, filteredChannels, items, visibleChannelCount, isFullScreen, showFsOsd]);

  // Full-Screen Live TV Remote Controls:
  // - Up / Down (and CH Up / Down): switch immediately to Prev / Next channel!
  // - 1st Back press: return cleanly to 3-pane Preview (stream keeps playing!)
  // - OK / Left / Right: open Full Screen controls (Aspect, Audio, Quality, Favorite)
  useEffect(function () {
    if (!isFullScreen) return undefined;

    const onKeyDown = function (e) {
      if (externalPauseReason) return;
      const code = e.keyCode || e.which;

      if (code === WEBOS_KEYS.BACK || code === WEBOS_KEYS.ESCAPE || code === WEBOS_KEYS.STOP) {
        e.preventDefault();
        e.stopPropagation();
        if (openDrawer) {
          setOpenDrawer(null);
        } else {
          exitFullScreenToPreview();
        }
        return;
      }

      if (code === WEBOS_KEYS.CH_UP || code === WEBOS_KEYS.PAGE_UP) {
        e.preventDefault();
        e.stopPropagation();
        zapChannel(-1);
        return;
      }
      if (code === WEBOS_KEYS.CH_DOWN || code === WEBOS_KEYS.PAGE_DOWN) {
        e.preventDefault();
        e.stopPropagation();
        zapChannel(1);
        return;
      }

      if (code === WEBOS_KEYS.UP || code === WEBOS_KEYS.DOWN) {
        if (fsOsdVisible && fsOsdNavModeRef.current) {
          showFsOsd(true);
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        zapChannel(code === WEBOS_KEYS.UP ? -1 : 1);
        return;
      }

      if (code === WEBOS_KEYS.OK || code === WEBOS_KEYS.LEFT || code === WEBOS_KEYS.RIGHT) {
        if (!fsOsdVisible || !fsOsdNavModeRef.current) {
          e.preventDefault();
          e.stopPropagation();
          showFsOsd(true);
          return;
        }
        showFsOsd(true);
        return;
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return function () { window.removeEventListener('keydown', onKeyDown, true); };
  }, [isFullScreen, externalPauseReason, openDrawer, fsOsdVisible, exitFullScreenToPreview, zapChannel, showFsOsd]);

  const handleSelectMenu = function (menuKey) {
    setSelectedMenu(menuKey);
    setVisibleChannelCount(INITIAL_CHANNELS);
    if (chListRef.current) chListRef.current.scrollTop = 0;
  };

  // Smooth 3-pane horizontal remote jumps: Categories <-> Channels <-> Preview
  const handleCatListKeyDown = function (e) {
    if ((e.keyCode || e.which) === WEBOS_KEYS.RIGHT) {
      if (!chListRef.current) return;
      const playingRow = chListRef.current.querySelector('.live-channel-row.playing');
      const target = playingRow || chListRef.current.querySelector('.live-channel-row');
      if (target) {
        e.preventDefault();
        e.stopPropagation();
        focusElement(target);
      }
    }
  };

  const handleChListKeyDown = function (e) {
    const code = e.keyCode || e.which;
    if (code === WEBOS_KEYS.LEFT) {
      if (!catListRef.current) return;
      const activeCat = catListRef.current.querySelector('.smarters-cat-row.active') || catListRef.current.querySelector('.smarters-cat-row');
      if (activeCat) {
        e.preventDefault();
        e.stopPropagation();
        focusElement(activeCat);
      }
    } else if (code === WEBOS_KEYS.RIGHT && fullScreenBtnRef.current) {
      e.preventDefault();
      e.stopPropagation();
      focusElement(fullScreenBtnRef.current);
    }
  };

  const handleCatListFocusCapture = function (e) {
    const idxStr = e.target && e.target.getAttribute && e.target.getAttribute('data-group-idx');
    if (idxStr !== null && idxStr !== undefined) {
      if (Number(idxStr) >= visibleUnpinnedGroups.length - 8 && visibleUnpinnedGroups.length < unpinnedGroups.length) {
        scheduleMoreGroups();
      }
    }
  };

  const handleChListFocusCapture = function (e) {
    const idxStr = e.target && e.target.getAttribute && e.target.getAttribute('data-live-ch-idx');
    if (idxStr !== null && idxStr !== undefined) {
      if (Number(idxStr) >= visibleChannels.length - 12 && visibleChannels.length < filteredChannels.length) {
        scheduleMoreChannels();
      }
    }
  };

  const handleChangeAspect = function (nextState) {
    setAspectState(nextState);
    showHudToast('Aspect: ' + getAspectDisplayLabel(nextState));
    showFsOsd(true);
  };

  useEffect(function () {
    if (openDrawer === 'aspect') {
      const timer = setTimeout(function () {
        const btn = document.querySelector('.aspect-drawer .aspect-step-btn');
        if (btn && typeof btn.focus === 'function') {
          try { btn.focus(); } catch (e) { /* ignore */ }
        }
      }, 20);
      return function () { clearTimeout(timer); };
    }
    return undefined;
  }, [openDrawer]);

  const handleSelectQuality = function (idx) {
    setSelectedQuality(idx);
    if (hlsRef.current) hlsRef.current.currentLevel = idx;
    setOpenDrawer(null);
    showFsOsd(true);
  };

  const handleSelectAudio = function (idx) {
    setSelectedAudio(idx);
    if (hlsRef.current && hlsRef.current.audioTracks && hlsRef.current.audioTracks.length > idx) {
      hlsRef.current.audioTrack = idx;
    } else if (videoRef.current && videoRef.current.audioTracks) {
      for (let i = 0; i < videoRef.current.audioTracks.length; i += 1) {
        videoRef.current.audioTracks[i].enabled = i === idx;
      }
    }
    setOpenDrawer(null);
    showFsOsd(true);
  };

  const activeCategoryLabel =
    selectedMenu === 'ALL'
      ? 'ALL CHANNELS'
      : selectedMenu === 'FAVORITES'
        ? 'FAVORITES'
        : selectedMenu;

  const activeChannelIndex = useMemo(function () {
    if (!activeChannel) return -1;
    for (let i = 0; i < filteredChannels.length; i += 1) {
      if (filteredChannels[i].id === activeChannel.id) return i;
    }
    return -1;
  }, [activeChannel, filteredChannels]);

  const nowProgram = epgList.length > 0 ? epgList[0] : null;
  const nextProgram = epgList.length > 1 ? epgList[1] : null;
  const nowProgressPct = computeEpgProgress(nowProgram);
  const aspectStyle = buildVideoAspectStyle(aspectState);
  const aspectLabel = getAspectDisplayLabel(aspectState);
  const aspectModified = !isDefaultAspectState(aspectState);
  const activeIsFavorite = Boolean(activeChannel && favIdMap[activeChannel.id]);

  return (
    <div className="live-workspace">
      {/* COLUMN 1: Left Categories Sidebar */}
      <aside className="live-cat-pane" aria-label="Live TV Categories">
        <div className="smarters-sidebar-header">
          <button
            type="button"
            data-focusable="true"
            className="smarters-icon-btn"
            onClick={onBackHome}
            title="Back to Home"
            aria-label="Back to Home"
          >
            ←
          </button>

          <div className="smarters-brand-center">
            <AppIcon name="live" size={28} color="#22d3ee" style={{ marginRight: 10 }} />
            <span>LIVE</span>
            <span style={{ color: '#22d3ee', marginLeft: 5 }}>TV</span>
          </div>

          <div style={{ width: 42 }} />
        </div>

        {/* Search in Categories (Button until clicked so LG TV keyboard never pops accidentally) */}
        <div className="smarters-cat-search-wrap">
          {catSearchEditing ? (
            <>
              <AppIcon name="search" size={18} color="#22d3ee" />
              <input
                ref={catInputRef}
                type="text"
                data-focusable="true"
                className="smarters-cat-search-input"
                dir="auto"
                aria-label="Search in categories"
                placeholder="Type category name..."
                value={catQuery}
                onChange={function (e) { setCatQuery(e.target.value); }}
                onKeyDown={function (e) {
                  const code = e.keyCode || e.which;
                  if (code === 13 || code === 27 || code === 461) {
                    e.preventDefault();
                    e.stopPropagation();
                    setCatSearchEditing(false);
                  }
                }}
              />
              <button
                type="button"
                data-focusable="true"
                className="smarters-icon-btn"
                style={{ minWidth: 36, height: 34, fontSize: 13, padding: '0 8px' }}
                onClick={function () { setCatSearchEditing(false); }}
                aria-label="Done searching categories"
              >
                Done
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                data-focusable="true"
                className="smarters-cat-search-trigger"
                onClick={function () { setCatSearchEditing(true); }}
              >
                <AppIcon name="search" size={18} color="#94a3b8" style={{ marginRight: 10, flexShrink: 0 }} />
                <span className="smarters-cat-search-placeholder" dir="auto">
                  {catQuery ? ('Category: ' + catQuery) : 'Search in categories'}
                </span>
              </button>
              {catQuery && (
                <button
                  type="button"
                  data-focusable="true"
                  className="smarters-icon-btn"
                  style={{ minWidth: 34, height: 34, fontSize: 14 }}
                  onClick={function () { setCatQuery(''); }}
                  aria-label="Clear category search"
                >
                  ✕
                </button>
              )}
            </>
          )}
        </div>

        <div
          ref={catListRef}
          className="smarters-cat-list"
          data-vertical-list="true"
          onKeyDown={handleCatListKeyDown}
          onFocusCapture={handleCatListFocusCapture}
          onScroll={function (e) {
            const el = e.currentTarget;
            if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 280) {
              scheduleMoreGroups();
            }
          }}
        >
          {!catQuery && (
            <>
              <button
                type="button"
                data-focusable="true"
                className={'smarters-cat-row' + (selectedMenu === 'ALL' ? ' active' : '')}
                onClick={function () { handleSelectMenu('ALL'); }}
              >
                <span className="smarters-cat-label">ALL CONTENT</span>
                <span className="smarters-cat-count">{(items || []).length.toLocaleString()}</span>
              </button>

              <button
                type="button"
                data-focusable="true"
                className={'smarters-cat-row' + (selectedMenu === 'FAVORITES' ? ' active' : '')}
                onClick={function () { handleSelectMenu('FAVORITES'); }}
              >
                <span className="smarters-cat-label">
                  <span style={{ color: '#facc15', marginRight: 8 }}>★</span>
                  FAVORITES
                </span>
                <span className="smarters-cat-count">{liveFavorites.length}</span>
              </button>
            </>
          )}

          {/* Pinned Live TV Categories right under All Content & Favorites */}
          {pinnedGroups.map(function (grp) {
            return (
              <PinnedCategoryRow
                key={'pin_' + grp}
                group={grp}
                countText={(groupCounts[grp] || 0).toLocaleString()}
                isActive={selectedMenu === grp}
                isPinned={true}
                onSelect={handleSelectMenu}
                onTogglePin={handleTogglePinCategory}
              />
            );
          })}

          {(!catQuery || pinnedGroups.length > 0) && (
            <div className="smarters-cat-divider" />
          )}

          {visibleUnpinnedGroups.map(function (grp, idx) {
            return (
              <PinnedCategoryRow
                key={grp}
                group={grp}
                countText={(groupCounts[grp] || 0).toLocaleString()}
                isActive={selectedMenu === grp}
                isPinned={false}
                dataGroupIdx={idx}
                onSelect={handleSelectMenu}
                onTogglePin={handleTogglePinCategory}
              />
            );
          })}
        </div>

        <div className="smarters-cat-hint">
          <AppIcon name="pin" size={14} color="#facc15" style={{ marginRight: 6 }} />
          <span>Hold OK on category to pin / unpin</span>
        </div>
      </aside>

      {pinToast && (
        <div className="cat-pin-toast" role="status" aria-live="polite">
          <AppIcon name="pin" size={16} color="#facc15" style={{ marginRight: 8 }} />
          <span>{pinToast}</span>
        </div>
      )}

      {/* COLUMN 2: Single-Column Channel List (1 Channel per Row) */}
      <section className="live-channels-pane" aria-label="Live TV Channels">
        <div className="live-channels-header">
          <div className="live-channels-title" dir="auto">
            {activeCategoryLabel}
            <span style={{ fontSize: 15, fontWeight: 700, color: '#38bdf8', marginLeft: 10 }}>
              ({filteredChannels.length.toLocaleString()})
            </span>
          </div>

          <button
            type="button"
            data-focusable="true"
            className={'smarters-icon-btn' + (searchOpen || query ? ' active' : '')}
            onClick={function () {
              if (searchOpen && !query) {
                setSearchOpen(false);
              } else {
                setSearchOpen(true);
                if (chSearchInputRef.current) {
                  try {
                    chSearchInputRef.current.focus();
                    if (chSearchInputRef.current.click) chSearchInputRef.current.click();
                  } catch (e) { /* ignore */ }
                }
              }
            }}
            title="Search Channels"
            aria-label="Search Channels"
          >
            <AppIcon name="search" size={20} />
          </button>
        </div>

        {(searchOpen || query) && (
          <div style={{ padding: '10px 14px', borderBottom: '1px solid rgba(255, 255, 255, 0.08)', backgroundColor: 'rgba(8, 13, 24, 0.96)' }}>
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <input
                ref={chSearchInputRef}
                type="text"
                data-focusable="true"
                className="tv-input"
                style={{ flex: 1, marginBottom: 0, height: 42, fontSize: 16 }}
                dir="auto"
                placeholder="Search channels..."
                value={query}
                onChange={function (e) { setQuery(e.target.value); }}
                onKeyDown={function (e) {
                  const code = e.keyCode || e.which;
                  if (code === 13 || code === 27 || code === 461) {
                    e.preventDefault();
                    e.stopPropagation();
                    try { e.currentTarget.blur(); } catch (err) { /* ignore */ }
                    if ((code === 27 || code === 461) && !query) {
                      setSearchOpen(false);
                    }
                  }
                }}
              />
              {query && (
                <button
                  type="button"
                  data-focusable="true"
                  className="smarters-icon-btn"
                  style={{ marginLeft: 8 }}
                  onClick={function () { setQuery(''); }}
                  aria-label="Clear channel search"
                >
                  ✕
                </button>
              )}
            </div>
          </div>
        )}

        <div
          ref={chListRef}
          className="live-channels-scroll"
          data-vertical-list="true"
          data-live-channels="true"
          onKeyDown={handleChListKeyDown}
          onFocusCapture={handleChListFocusCapture}
          onScroll={function (e) {
            const el = e.currentTarget;
            if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 360) {
              scheduleMoreChannels();
            }
          }}
        >
          {(!ready || (loadingSource && (!items || items.length === 0))) ? (
            <div style={{ paddingTop: 48 }}>
              <LoadingSpinner
                size={54}
                label="Loading Live TV..."
                sublabel={loadingMessage || 'Preparing categories and live channels'}
              />
            </div>
          ) : visibleChannels.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '56px 18px', color: '#94a3b8' }}>
              <div style={{ fontSize: 20, fontWeight: 700, color: '#e2e8f0', marginBottom: 8 }}>
                {debouncedQuery ? ('No channels matching "' + debouncedQuery + '"') : 'No channels in this category'}
              </div>
              <div style={{ fontSize: 15 }}>
                Pick another category on the left or clear your search.
              </div>
            </div>
          ) : (
            <>
              {visibleChannels.map(function (ch, idx) {
                return (
                  <LiveChannelRow
                    key={ch.id}
                    channel={ch}
                    index={idx}
                    isPlaying={Boolean(activeChannel && activeChannel.id === ch.id)}
                    isFavorite={Boolean(favIdMap[ch.id])}
                    onActivate={handleActivateChannel}
                    onToggleFavorite={onToggleFavorite}
                  />
                );
              })}

              {visibleChannels.length < filteredChannels.length && (
                <div style={{ textAlign: 'center', padding: '12px 0', fontSize: 14, color: '#64748b' }}>
                  Showing {visibleChannels.length.toLocaleString()} of {filteredChannels.length.toLocaleString()} • Scroll down for more
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {/* COLUMN 3: Right Live Video Preview + What's Casting Now (EPG) */}
      <main className="live-preview-pane" aria-label="Live TV Preview">
        <div className="live-preview-topbar">
          <div style={{ display: 'flex', alignItems: 'center' }}>
            {kidsTimer && kidsTimer.active && onOpenKids && (
              <div
                role="button"
                className="status-pill kids-timer"
                style={{ marginRight: 10, padding: '6px 12px', fontSize: 13, cursor: 'pointer' }}
                onClick={onOpenKids}
              >
                <AppIcon name="kids" size={16} style={{ marginRight: 6 }} />
                <span>{formatPlaybackTime(kidsTimer.remainingSeconds)}</span>
              </div>
            )}
            <LivePrayerPill azanSettings={azanSettings} onOpenAzan={onOpenAzan} />
          </div>

          <div style={{ fontSize: 14, color: '#94a3b8' }}>
            Click once: Preview • Click again: Full Screen • Hold OK: ★ Favorite
          </div>
        </div>

        <div className="live-preview-content">
          {/* Preview Slot Frame (actual <video> mounts in a top-level document.body portal with ZERO clipped ancestors for LG webOS 4.0!) */}
          <div className="live-stage-slot" onClick={function () { if (activeChannel && !isFullScreen) enterFullScreen(); }}>
            <div ref={previewSlotRef} className="live-stage-inner">
              {!activeChannel && (
                <div className="live-stage-empty">
                  <AppIcon name="live" size={68} color="#22d3ee" style={{ marginBottom: 16 }} />
                  <div style={{ fontSize: 26, fontWeight: 800, color: '#ffffff', marginBottom: 8 }}>
                    Live TV Preview
                  </div>
                  <div style={{ fontSize: 17, color: '#94a3b8', maxWidth: 460 }}>
                    Select any channel from the list to preview it live with what is casting now. Click the same channel again to watch in Full Screen.
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Persistent Top-Level Hardware Video Portal (Direct child of document.body — identical to VideoPlayer.jsx on LG webOS 4.0!) */}
          {activeChannel && createPortal(
            <div
              className={'live-video-portal' + (isFullScreen ? ' fullscreen' : '')}
              data-modal-scope={isFullScreen ? 'live-fullscreen' : undefined}
              style={isFullScreen ? undefined : {
                top: previewRect.top,
                left: previewRect.left,
                width: previewRect.width,
                height: previewRect.height,
              }}
              onClick={function () {
                if (!isFullScreen) {
                  enterFullScreen();
                } else {
                  showFsOsd(true);
                }
              }}
            >
              <video
                ref={videoRef}
                className="live-video-el"
                width={isFullScreen ? 1920 : previewRect.width}
                height={isFullScreen ? 1080 : previewRect.height}
                preload="auto"
                style={Object.assign({}, aspectStyle, { backgroundColor: 'transparent' })}
                playsInline
              />

              {/* Buffering / Reconnecting Spinner inside Preview or Full Screen */}
              {isBuffering && !streamError && (
                <div className="smarters-player-buffering">
                  <LoadingSpinner
                    size={isFullScreen ? 60 : 48}
                    label={retryStatus ? 'Reconnecting...' : 'Connecting Live Stream...'}
                    sublabel={retryStatus || activeChannel.title}
                  />
                </div>
              )}

              {/* Stream Error inside Preview or Full Screen */}
              {streamError && (
                <div
                  style={{
                    position: 'absolute',
                    top: '34%',
                    left: '12%',
                    right: '12%',
                    padding: 20,
                    borderRadius: 14,
                    backgroundColor: 'rgba(12, 16, 24, 0.94)',
                    border: '2px solid rgba(239, 68, 68, 0.5)',
                    textAlign: 'center',
                    zIndex: 25,
                  }}
                  onClick={function (e) { e.stopPropagation(); }}
                >
                  <div style={{ fontSize: 19, fontWeight: 700, color: '#fca5a5', marginBottom: 14 }}>{streamError}</div>
                  <button
                    type="button"
                    data-focusable="true"
                    className="tv-btn primary small"
                    style={{ marginRight: 0, marginBottom: 0 }}
                    onClick={function () {
                      setStreamError('');
                      setManualRetryCount(function (c) { return c + 1; });
                    }}
                  >
                    ↻ Retry Channel
                  </button>
                </div>
              )}

              {/* Preview Hint Pill (only in Preview mode) */}
              {!isFullScreen && !isBuffering && !streamError && (
                <div className="live-preview-hint-pill">
                  ⛶ Press OK again for Full Screen
                </div>
              )}

              {/* Status Toast (Aspect Ratio, etc.) in Full Screen */}
              {isFullScreen && hudToast && (
                <div
                  className="player-hud-toast"
                  style={{
                    position: 'absolute',
                    top: '14%',
                    left: '50%',
                    transform: 'translateX(-50%)',
                    padding: '12px 26px',
                    borderRadius: 16,
                    backgroundColor: 'rgba(5, 8, 16, 0.92)',
                    border: '2px solid #22d3ee',
                    fontSize: 22,
                    fontWeight: 800,
                    color: '#f8fafc',
                    textAlign: 'center',
                    zIndex: 30,
                    pointerEvents: 'none',
                  }}
                >
                  {hudToast}
                </div>
              )}

              {/* Full-Screen Live TV OSD Overlay (Channel Banner + Controls) */}
              {isFullScreen && fsOsdVisible && (
                <div className="player-osd smarters-player-osd" onClick={function (e) { e.stopPropagation(); }}>
                  <div className="smarters-player-top">
                    <div style={{ display: 'flex', alignItems: 'center', minWidth: 0, flex: 1, marginRight: 20 }}>
                      <button
                        ref={fsExitBtnRef}
                        type="button"
                        data-focusable="true"
                        className="smarters-icon-btn"
                        style={{ marginRight: 16 }}
                        onClick={exitFullScreenToPreview}
                        title="Back to Live Preview"
                        aria-label="Back to Live Preview"
                      >
                        ←
                      </button>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 4 }}>
                          <span
                            style={{
                              padding: '3px 10px',
                              borderRadius: 6,
                              fontSize: 13,
                              fontWeight: 900,
                              backgroundColor: '#ef4444',
                              color: '#ffffff',
                              marginRight: 12,
                              flexShrink: 0,
                            }}
                          >
                            ● LIVE {activeChannelIndex >= 0 ? ('#' + (activeChannelIndex + 1)) : ''}
                          </span>
                          <h2
                            style={{
                              fontSize: 28,
                              fontWeight: 800,
                              margin: 0,
                              color: '#ffffff',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            dir="auto"
                          >
                            {activeChannel.title}
                          </h2>
                        </div>
                        <div style={{ fontSize: 15, color: '#cbd5e1' }} dir="auto">
                          {activeChannel.group || 'Live TV'} • {usingNativeFallback ? 'Native Player' : 'HLS Fast Live'}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
                      <button
                        type="button"
                        data-focusable="true"
                        className={'smarters-osd-pill' + (aspectModified || openDrawer === 'aspect' ? ' active' : '')}
                        onClick={function () {
                          setOpenDrawer(openDrawer === 'aspect' ? null : 'aspect');
                          showFsOsd(true);
                        }}
                      >
                        Aspect: {aspectLabel}
                      </button>

                      <button
                        type="button"
                        data-focusable="true"
                        className="smarters-osd-pill"
                        onClick={function () { setOpenDrawer(openDrawer === 'audio' ? null : 'audio'); showFsOsd(true); }}
                      >
                        Audio ({audioTracks.length || 1})
                      </button>

                      {qualities.length > 0 && (
                        <button
                          type="button"
                          data-focusable="true"
                          className="smarters-osd-pill"
                          onClick={function () { setOpenDrawer(openDrawer === 'quality' ? null : 'quality'); showFsOsd(true); }}
                        >
                          {selectedQuality === -1 ? 'Auto HD' : (qualities[selectedQuality] ? qualities[selectedQuality].label : 'Auto')}
                        </button>
                      )}

                      <button
                        type="button"
                        data-focusable="true"
                        className={'smarters-osd-pill' + (activeIsFavorite ? ' active' : '')}
                        onClick={function () { onToggleFavorite(activeChannel); showFsOsd(true); }}
                      >
                        {activeIsFavorite ? '★' : '☆'}
                      </button>

                      {onTriggerTestAzan && (
                        <button
                          type="button"
                          data-focusable="true"
                          className="smarters-osd-pill"
                          onClick={function () { onTriggerTestAzan(); }}
                          title="Test Azan Auto-Pause"
                        >
                          <AppIcon name="azan" size={16} color="#f0c94d" />
                        </button>
                      )}
                    </div>
                  </div>

                  {openDrawer === 'aspect' && (
                    <AspectRatioDrawer
                      aspectState={aspectState}
                      onChangeAspect={handleChangeAspect}
                      onKeepAlive={function () { showFsOsd(true); }}
                      onClose={function () { setOpenDrawer(null); }}
                    />
                  )}

                  {openDrawer && openDrawer !== 'aspect' && (
                    <div
                      className="panel player-drawer"
                      style={{
                        alignSelf: 'flex-end',
                        marginRight: 38,
                        width: 400,
                        backgroundColor: 'rgba(8, 13, 24, 0.96)',
                        border: '2px solid rgba(34, 211, 238, 0.45)',
                        pointerEvents: 'auto',
                      }}
                    >
                      <div style={{ fontSize: 18, fontWeight: 800, color: '#38bdf8', marginBottom: 12 }}>
                        {openDrawer === 'quality' ? 'Video Quality' : 'Audio Tracks'}
                      </div>
                      {openDrawer === 'quality' ? (
                        <div className="btn-row">
                          <button
                            type="button"
                            data-focusable="true"
                            className={'chip' + (selectedQuality === -1 ? ' active' : '')}
                            onClick={function () { handleSelectQuality(-1); }}
                          >
                            Auto
                          </button>
                          {qualities.map(function (q) {
                            return (
                              <button
                                key={q.index}
                                type="button"
                                data-focusable="true"
                                className={'chip' + (selectedQuality === q.index ? ' active' : '')}
                                onClick={function () { handleSelectQuality(q.index); }}
                              >
                                {q.label}
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="btn-row">
                          {audioTracks.length === 0 ? (
                            <div style={{ fontSize: 14, color: '#98a2b3' }}>Default Audio Track</div>
                          ) : (
                            audioTracks.map(function (a) {
                              return (
                                <button
                                  key={a.index}
                                  type="button"
                                  data-focusable="true"
                                  className={'chip' + (selectedAudio === a.index ? ' active' : '')}
                                  onClick={function () { handleSelectAudio(a.index); }}
                                >
                                  {a.label}
                                </button>
                              );
                            })
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="smarters-player-bottom">
                    <div className="smarters-seek-row">
                      <span className="live-epg-now-badge">NOW</span>
                      <span style={{ fontSize: 18, fontWeight: 700, color: '#ffffff', marginRight: 20 }} dir="auto">
                        {nowProgram ? nowProgram.title : activeChannel.title}
                      </span>
                      {nextProgram && (
                        <span style={{ fontSize: 15, color: '#94a3b8' }} dir="auto">
                          Next: {nextProgram.title}
                        </span>
                      )}
                    </div>

                    <div className="smarters-bottom-controls">
                      <div className="smarters-bottom-side">
                        <div style={{ fontSize: 14, color: '#94a3b8' }}>
                          ▲ / ▼: Prev / Next Channel • OK: Controls • Back: Live Preview
                        </div>
                      </div>

                      <div className="smarters-transport-group">
                        <button
                          type="button"
                          data-focusable="true"
                          className="smarters-transport-btn"
                          onClick={function () { zapChannel(-1); }}
                        >
                          ▲ Prev CH
                        </button>
                        <button
                          type="button"
                          data-focusable="true"
                          className="smarters-transport-btn"
                          onClick={function () { zapChannel(1); }}
                        >
                          Next CH ▼
                        </button>
                      </div>

                      <div className="smarters-bottom-side right">
                        <button
                          type="button"
                          data-focusable="true"
                          className="smarters-osd-pill danger"
                          onClick={exitFullScreenToPreview}
                        >
                          ✕ Preview
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>,
            document.body
          )}

          {/* Now Casting (EPG) Details Card below Preview */}
          <div className="live-epg-card">
            {activeChannel ? (
              <>
                <div>
                  <div className="live-epg-head">
                    <div style={{ minWidth: 0, flex: 1, marginRight: 14 }}>
                      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 4 }}>
                        <span className="live-epg-now-badge">● LIVE</span>
                        <h2
                          style={{
                            margin: 0,
                            fontSize: 24,
                            fontWeight: 800,
                            color: '#ffffff',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          dir="auto"
                        >
                          {activeChannel.title}
                        </h2>
                      </div>
                      <div style={{ fontSize: 14, color: '#94a3b8' }} dir="auto">
                        {activeChannel.group || 'Live TV'}
                        {activeChannelIndex >= 0 ? (' • Channel #' + (activeChannelIndex + 1)) : ''}
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
                      <button
                        ref={fullScreenBtnRef}
                        type="button"
                        data-focusable="true"
                        className="tv-btn primary small"
                        style={{ marginBottom: 0, marginRight: 10 }}
                        onClick={enterFullScreen}
                      >
                        ⛶ Full Screen
                      </button>
                      <button
                        type="button"
                        data-focusable="true"
                        className="tv-btn small"
                        style={{ marginBottom: 0, marginRight: 0 }}
                        onClick={function () { onToggleFavorite(activeChannel); }}
                      >
                        {activeIsFavorite ? '★ Favorited' : '☆ Favorite'}
                      </button>
                    </div>
                  </div>

                  {/* Now Playing Program */}
                  {epgLoading ? (
                    <div style={{ fontSize: 16, color: '#38bdf8', padding: '12px 0' }}>
                      Loading program guide (EPG)...
                    </div>
                  ) : nowProgram ? (
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                        <div style={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
                          <span className="live-epg-now-badge">CASTING NOW</span>
                          <span
                            style={{
                              fontSize: 21,
                              fontWeight: 800,
                              color: '#f8fafc',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            dir="auto"
                          >
                            {nowProgram.title}
                          </span>
                        </div>
                        {(nowProgram.startTimestamp || nowProgram.start) && (
                          <span style={{ fontSize: 15, fontWeight: 700, color: '#38bdf8', flexShrink: 0, marginLeft: 12 }}>
                            {formatEpgClock(nowProgram.startTimestamp, nowProgram.start)}
                            {' – '}
                            {formatEpgClock(nowProgram.stopTimestamp, nowProgram.end)}
                          </span>
                        )}
                      </div>

                      {nowProgressPct > 0 && (
                        <div className="live-epg-progress">
                          <div className="live-epg-progress-fill" style={{ width: nowProgressPct + '%' }} />
                        </div>
                      )}

                      {nowProgram.description && (
                        <div
                          style={{
                            fontSize: 15,
                            color: '#cbd5e1',
                            lineHeight: 1.45,
                            maxHeight: 66,
                            overflow: 'hidden',
                            marginBottom: 12,
                          }}
                          dir="auto"
                        >
                          {nowProgram.description}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div style={{ fontSize: 16, color: '#cbd5e1', padding: '8px 0 12px 0' }}>
                      Streaming live now — EPG program details were not provided by your server for this channel.
                    </div>
                  )}
                </div>

                {/* Up Next Program */}
                {nextProgram && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      paddingTop: 12,
                      borderTop: '1px solid rgba(255, 255, 255, 0.08)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
                      <span className="live-epg-next-badge">UP NEXT</span>
                      <span
                        style={{
                          fontSize: 17,
                          fontWeight: 700,
                          color: '#e2e8f0',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        dir="auto"
                      >
                        {nextProgram.title}
                      </span>
                    </div>
                    {(nextProgram.startTimestamp || nextProgram.start) && (
                      <span style={{ fontSize: 14, color: '#94a3b8', flexShrink: 0, marginLeft: 12 }}>
                        {formatEpgClock(nextProgram.startTimestamp, nextProgram.start)}
                        {' – '}
                        {formatEpgClock(nextProgram.stopTimestamp, nextProgram.end)}
                      </span>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', height: '100%' }}>
                <div>
                  <div style={{ fontSize: 20, fontWeight: 800, color: '#f8fafc', marginBottom: 6 }}>
                    Ready to Watch Live TV
                  </div>
                  <div style={{ fontSize: 15, color: '#94a3b8' }}>
                    Choose a category on the left, click any channel to preview what is casting now, and click it again for Full Screen.
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
});

export default LiveTvView;
