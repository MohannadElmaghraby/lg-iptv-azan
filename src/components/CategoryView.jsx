import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import MediaCard from './MediaCard.jsx';
import TvKeyboard from './TvKeyboard.jsx';
import AppIcon from './AppIcon.jsx';
import LoadingSpinner from './LoadingSpinner.jsx';
import PinnedCategoryRow from './PinnedCategoryRow.jsx';
import {
  normalizeSearchText,
  prepareSearchIndex,
  searchCatalog,
  sortCatalogItems,
} from '../utils/search.js';
import {
  findWatchProgressForItem,
  findWatchHistoryForItem,
  formatPlaybackTime,
} from '../utils/watchProgress.js';
import { formatCountdown, getNextPrayerInfo } from '../utils/azan.js';
import { readStorage, writeStorage } from '../utils/storage.js';
import {
  loadPinnedCategories,
  togglePinnedCategory,
  partitionPinnedGroups,
} from '../utils/pinnedCategories.js';

const INITIAL_ITEMS = 40;
const ITEMS_BATCH = 25;
const INITIAL_GROUPS = 30;
const GROUPS_BATCH = 25;
const RECENT_LIST_LIMIT = 100;
const SORT_PREFS_KEY = 'category_sort_v1';

const SORT_OPTIONS = [
  { id: 'recent', label: 'Sort: Recently Added' },
  { id: 'az', label: 'Sort: A–Z' },
  { id: 'za', label: 'Sort: Z–A' },
  { id: 'default', label: 'Sort: Default Order' },
];

// Self-contained 1-second prayer pill so the 1s clock tick NEVER re-renders CategoryView or MediaCards!
const CategoryPrayerPill = React.memo(function CategoryPrayerPill({ azanSettings, onOpenAzan }) {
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

const CategoryView = React.memo(function CategoryView({
  categoryType, // 'live' | 'movies' | 'series'
  title,
  items,
  groups,
  favorites,
  continueWatching,
  watchHistory,
  azanSettings,
  kidsTimer,
  loadingSource,
  loadingMessage,
  onSelectItem,
  onResumeItem,
  onRemoveContinueItem,
  onToggleFavorite,
  onBackHome,
  onOpenAzan,
  onOpenKids,
}) {
  const [selectedMenu, setSelectedMenu] = useState('ALL'); // 'ALL' | 'CONTINUE' | 'RECENT' | 'FAVORITES' | groupName
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [catQuery, setCatQuery] = useState('');
  const [catSearchEditing, setCatSearchEditing] = useState(false);
  const [visibleGroupCount, setVisibleGroupCount] = useState(INITIAL_GROUPS);
  const [visibleItemCount, setVisibleItemCount] = useState(INITIAL_ITEMS);
  const [readyCategory, setReadyCategory] = useState(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [showKeyboard, setShowKeyboard] = useState(false);
  const [pinnedCategories, setPinnedCategories] = useState(function () {
    return loadPinnedCategories(categoryType);
  });
  const [pinToast, setPinToast] = useState('');
  const itemBufferTimerRef = useRef(null);
  const groupBufferTimerRef = useRef(null);
  const pinToastTimerRef = useRef(null);
  const pinFocusTimerRef = useRef(null);

  const isPreparing = readyCategory !== categoryType;

  const catInputRef = useRef(null);
  const searchInputRef = useRef(null);
  const catListRef = useRef(null);
  const gridScrollRef = useRef(null);

  // Remembered sort preference per section ('live' | 'movies' | 'series') — defaults to Recently Added!
  const [sortPrefs, setSortPrefs] = useState(function () {
    return readStorage(SORT_PREFS_KEY, {});
  });
  const sortMode = (sortPrefs && sortPrefs[categoryType]) || 'recent';

  const resetGridBuffer = useCallback(function () {
    setVisibleItemCount(INITIAL_ITEMS);
    if (gridScrollRef.current) {
      gridScrollRef.current.scrollTop = 0;
    }
  }, []);

  const handleSetSort = function (nextMode) {
    const nextPrefs = Object.assign({}, sortPrefs || {}, { [categoryType]: nextMode });
    setSortPrefs(nextPrefs);
    writeStorage(SORT_PREFS_KEY, nextPrefs);
    resetGridBuffer();
  };

  // Focus category search input ONLY after explicit click / OK on the Search button
  useEffect(function () {
    if (!catSearchEditing) return undefined;
    const focusCatInput = function () {
      if (catInputRef.current) {
        try {
          catInputRef.current.focus();
          if (catInputRef.current.click) catInputRef.current.click();
        } catch (e) { /* ignore */ }
      }
    };
    focusCatInput();
    const t = setTimeout(focusCatInput, 40);
    return function () { clearTimeout(t); };
  }, [catSearchEditing]);

  // One-click Search: immediately focus the search text input so LG webOS virtual keyboard pops up right away
  useEffect(function () {
    if (!searchOpen) return undefined;
    const focusSearchInput = function () {
      if (searchInputRef.current) {
        try {
          searchInputRef.current.focus();
          if (searchInputRef.current.click) searchInputRef.current.click();
        } catch (e) { /* ignore */ }
      }
    };
    focusSearchInput();
    const t = setTimeout(focusSearchInput, 40);
    return function () { clearTimeout(t); };
  }, [searchOpen]);

  // Reset sidebar selection and search when switching category (keep remembered sortMode!)
  // Defer heavy bucketing/sorting by 1 paint frame so the loading spinner paints immediately on LG webOS 4.0
  useEffect(function () {
    setSelectedMenu('ALL');
    setSidebarOpen(true);
    setCatQuery('');
    setCatSearchEditing(false);
    setVisibleGroupCount(INITIAL_GROUPS);
    setPinnedCategories(loadPinnedCategories(categoryType));
    setSearchOpen(false);
    setQuery('');
    setDebouncedQuery('');
    setShowKeyboard(false);
    resetGridBuffer();
    if (catListRef.current) {
      catListRef.current.scrollTop = 0;
    }

    let cancelled = false;
    let timerId = null;
    const rafId = window.requestAnimationFrame(function () {
      timerId = setTimeout(function () {
        if (!cancelled) setReadyCategory(categoryType);
      }, 20);
    });
    return function () {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      if (timerId) clearTimeout(timerId);
    };
  }, [categoryType, resetGridBuffer]);

  // Auto-highlight the first content card immediately when entering Movies or Series
  useEffect(function () {
    if (isPreparing) return undefined;
    const focusInitialContent = function () {
      const hasOverlay = document.querySelector(
        '[data-modal-scope="details-page"], [data-modal-scope="player"], [data-modal-scope="azan-overlay"], [data-modal-scope="kids-lock"]'
      );
      if (hasOverlay) return;
      const workspace = document.querySelector('.smarters-workspace');
      const active = document.activeElement;
      if (active && active !== document.body && workspace && workspace.contains(active)) return;
      const target =
        (workspace && workspace.querySelector('.smarters-poster-card, .media-card')) ||
        (workspace && workspace.querySelector('.smarters-cat-item'));
      if (target) {
        try { target.focus(); } catch (e) { /* ignore */ }
      }
    };
    const t = setTimeout(focusInitialContent, 30);
    return function () { clearTimeout(t); };
  }, [isPreparing, categoryType]);

  // Fast 100ms debounced instant auto-search while typing
  useEffect(function () {
    const t = setTimeout(function () {
      setDebouncedQuery(query);
      resetGridBuffer();
    }, 100);
    return function () { clearTimeout(t); };
  }, [query, resetGridBuffer]);

  // Reset buffered group count when category search changes
  useEffect(function () {
    setVisibleGroupCount(INITIAL_GROUPS);
    if (catListRef.current) {
      catListRef.current.scrollTop = 0;
    }
  }, [catQuery]);

  const categoryContinue = useMemo(function () {
    return (continueWatching || []).filter(function (c) {
      if (categoryType === 'movies') return c.type === 'movies';
      if (categoryType === 'series') return c.type === 'series';
      return c.type === 'live';
    });
  }, [continueWatching, categoryType]);

  const categoryFavorites = useMemo(function () {
    return (favorites || []).filter(function (f) { return f.type === categoryType; });
  }, [favorites, categoryType]);

  const recentlyAddedCount = Math.min((items || []).length, RECENT_LIST_LIMIT);

  // Single linear pass to pre-bucket items by IPTV category -> O(1) menu switching for 15k+ items
  // Skipped during initial preparing frame so the loading spinner paints immediately
  const { byGroup, groupCounts } = useMemo(function () {
    const buckets = Object.create(null);
    const counts = Object.create(null);
    if (isPreparing) return { byGroup: buckets, groupCounts: counts };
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
  }, [items, isPreparing]);

  // Instant Arabic/English search across left-hand IPTV categories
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

  // Sort full catalog once per categoryType + sortMode (deferred past initial spinner frame)
  const sortedAllItems = useMemo(function () {
    if (isPreparing) return [];
    return sortCatalogItems(items || [], sortMode);
  }, [isPreparing, items, sortMode]);

  const baseList = useMemo(function () {
    if (isPreparing) return [];
    if (selectedMenu === 'CONTINUE') return categoryContinue;
    if (selectedMenu === 'RECENT') return sortCatalogItems(items || [], 'recent').slice(0, RECENT_LIST_LIMIT);
    if (selectedMenu === 'FAVORITES') return categoryFavorites;
    if (selectedMenu === 'ALL') return sortedAllItems;
    return byGroup[selectedMenu] || [];
  }, [isPreparing, selectedMenu, items, sortedAllItems, byGroup, categoryContinue, categoryFavorites]);

  // Lazy search index: ZERO blocking work on 15k+ items until the user actually types a search query
  const hasSearchQuery = debouncedQuery.trim().length > 0;
  const searchIndex = useMemo(function () {
    if (isPreparing || !hasSearchQuery) return null;
    return prepareSearchIndex(baseList);
  }, [isPreparing, baseList, hasSearchQuery]);

  const filteredItems = useMemo(function () {
    if (isPreparing) return [];
    if (hasSearchQuery && searchIndex) {
      const searched = searchCatalog(searchIndex, debouncedQuery, { category: 'all', limit: 240 }).results;
      return sortMode === 'default' ? searched : sortCatalogItems(searched, sortMode);
    }
    if (selectedMenu === 'CONTINUE' || selectedMenu === 'RECENT' || selectedMenu === 'ALL') return baseList;
    return sortCatalogItems(baseList, sortMode);
  }, [isPreparing, baseList, searchIndex, hasSearchQuery, debouncedQuery, sortMode, selectedMenu]);

  const visibleSlice = useMemo(function () {
    if (filteredItems.length <= visibleItemCount) return filteredItems;
    return filteredItems.slice(0, visibleItemCount);
  }, [filteredItems, visibleItemCount]);

  // O(1) favorite ID lookup so MediaCard rendering does zero linear scans
  const favIdMap = useMemo(function () {
    const map = Object.create(null);
    const list = favorites || [];
    for (let i = 0; i < list.length; i += 1) {
      if (list[i] && list[i].id) map[list[i].id] = true;
    }
    return map;
  }, [favorites]);

  // Pre-build stable card view-models so React.memo on MediaCard skips unchanged cards completely
  const preparedVisibleCards = useMemo(function () {
    const isContinue = selectedMenu === 'CONTINUE';
    const isLive = categoryType === 'live';

    // When showing Continue Watching for Series, always resolve the Series poster image (not episode thumbnail)
    let seriesPosterById = null;
    let seriesPosterByTitle = null;
    if (isContinue && categoryType === 'series' && Array.isArray(items) && items.length > 0) {
      seriesPosterById = Object.create(null);
      seriesPosterByTitle = Object.create(null);
      for (let i = 0; i < items.length; i += 1) {
        const s = items[i];
        if (!s || !s.logo) continue;
        if (s.seriesId !== null && s.seriesId !== undefined) {
          seriesPosterById[String(s.seriesId)] = s.logo;
        }
        if (s.title) {
          seriesPosterByTitle[s.title.trim().toLowerCase()] = s.logo;
        }
      }
    }

    return visibleSlice.map(function (item) {
      if (isContinue && categoryType === 'series' && seriesPosterById) {
        const resolvedPoster =
          (item.seriesId && seriesPosterById[String(item.seriesId)]) ||
          (item.seriesTitle && seriesPosterByTitle[item.seriesTitle.trim().toLowerCase()]) ||
          item.logo;
        const cardItem = resolvedPoster && resolvedPoster !== item.logo
          ? Object.assign({}, item, { logo: resolvedPoster })
          : item;
        return {
          id: item.id,
          cardItem,
          showProgress: true,
        };
      }

      const savedProg = !isContinue && !isLive
        ? findWatchProgressForItem(
            continueWatching,
            item,
            categoryType === 'series' ? { includeSeriesStatus: true } : undefined
          )
        : null;
      const movieHist = !isContinue && categoryType === 'movies'
        ? findWatchHistoryForItem(watchHistory, item)
        : null;

      if (movieHist && movieHist.percent > 0) {
        const isDone = Boolean(movieHist.completed || movieHist.percent >= 100);
        const effectivePct = isDone ? 100 : movieHist.percent;
        const cardItem = Object.assign({}, item, {
          currentTime: !isDone && savedProg ? savedProg.currentTime : (!isDone && movieHist.currentTime >= 5 ? movieHist.currentTime : 0),
          duration: (savedProg && savedProg.duration) || movieHist.duration || item.duration,
          progressPercent: effectivePct,
          isWatchedComplete: isDone,
        });
        return {
          id: item.id,
          cardItem,
          showProgress: true,
        };
      }

      const cardItem = savedProg
        ? Object.assign({}, item, {
            currentTime: savedProg.currentTime,
            duration: savedProg.duration,
            progressPercent: savedProg.progressPercent,
            season: savedProg.season,
            episode: savedProg.episode,
            isUpNext: Boolean(savedProg.isUpNext),
            isEpisodeComplete: Boolean(savedProg.isEpisodeComplete),
            isWatchedComplete: Boolean(savedProg.isWatchedComplete || savedProg.isEpisodeComplete),
          })
        : item;
      return {
        id: item.id,
        cardItem,
        showProgress: isContinue || Boolean(savedProg),
      };
    });
  }, [visibleSlice, selectedMenu, categoryType, continueWatching, watchHistory, items]);

  // Deferred batch expansion so ArrowDown focus highlight paints immediately without waiting for React to mount 25 new DOM nodes
  const scheduleLoadMoreItems = useCallback(function () {
    if (itemBufferTimerRef.current) return;
    itemBufferTimerRef.current = setTimeout(function () {
      itemBufferTimerRef.current = null;
      setVisibleItemCount(function (prev) {
        if (prev >= filteredItems.length) return prev;
        return Math.min(filteredItems.length, prev + ITEMS_BATCH);
      });
    }, 65);
  }, [filteredItems.length]);

  const scheduleLoadMoreGroups = useCallback(function () {
    if (groupBufferTimerRef.current) return;
    groupBufferTimerRef.current = setTimeout(function () {
      groupBufferTimerRef.current = null;
      setVisibleGroupCount(function (prev) {
        if (prev >= unpinnedGroups.length) return prev;
        return Math.min(unpinnedGroups.length, prev + GROUPS_BATCH);
      });
    }, 65);
  }, [unpinnedGroups.length]);

  const pinnedCategoriesRef = useRef(pinnedCategories);
  pinnedCategoriesRef.current = pinnedCategories;

  const handleTogglePinCategory = useCallback(function (groupName) {
    if (!groupName) return;
    const res = togglePinnedCategory(pinnedCategoriesRef.current, groupName, categoryType);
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
  }, [categoryType]);

  useEffect(function () {
    return function () {
      if (itemBufferTimerRef.current) clearTimeout(itemBufferTimerRef.current);
      if (groupBufferTimerRef.current) clearTimeout(groupBufferTimerRef.current);
      if (pinToastTimerRef.current) clearTimeout(pinToastTimerRef.current);
      if (pinFocusTimerRef.current) clearTimeout(pinFocusTimerRef.current);
    };
  }, []);

  const handleGridScroll = function (e) {
    const el = e.currentTarget;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 520) {
      scheduleLoadMoreItems();
    }
  };

  const handleGridFocusCapture = function (e) {
    const target = e.target;
    if (!target || !target.getAttribute) return;
    const rawIdx = target.getAttribute('data-card-idx');
    if (rawIdx === null) return;
    const cardIdx = Number(rawIdx);
    if (cardIdx >= visibleSlice.length - 15 && visibleSlice.length < filteredItems.length) {
      scheduleLoadMoreItems();
    }
  };

  const handleCatListScroll = function (e) {
    const el = e.currentTarget;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 280) {
      scheduleLoadMoreGroups();
    }
  };

  const handleSelectMenu = function (menuKey) {
    setSelectedMenu(menuKey);
    resetGridBuffer();
  };

  const activeCategoryLabel =
    selectedMenu === 'ALL'
      ? 'ALL ' + title.toUpperCase()
      : selectedMenu === 'CONTINUE'
        ? 'CONTINUE WATCHING'
        : selectedMenu === 'RECENT'
          ? 'RECENTLY ADDED'
          : selectedMenu === 'FAVORITES'
            ? 'FAVORITES'
            : selectedMenu;

  const isPosterWall = categoryType === 'movies' || categoryType === 'series';
  const activeIconName = categoryType === 'live' ? 'live' : categoryType === 'movies' ? 'movies' : 'series';

  return (
    <div className="smarters-workspace">
      {/* Left Collapsible IPTV Smarters Pro Sidebar */}
      {sidebarOpen && (
        <aside className="smarters-sidebar" aria-label={title + ' Categories'}>
          <div className="smarters-sidebar-header">
            <button
              type="button"
              data-focusable="true"
              className="smarters-icon-btn"
              onClick={onBackHome}
              title="Back to Categories"
              aria-label="Back to Categories"
            >
              ←
            </button>

            <div className="smarters-brand-center">
              <AppIcon name={activeIconName} size={30} color="#22d3ee" style={{ marginRight: 10 }} />
              <span>ASYAD</span>
              <span style={{ color: '#22d3ee', marginLeft: 5 }}>TV</span>
            </div>

            <button
              type="button"
              data-focusable="true"
              className="smarters-icon-btn"
              onClick={function () { setSidebarOpen(false); }}
              title="Collapse Categories Sidebar"
              aria-label="Collapse Categories Sidebar"
            >
              ✕
            </button>
          </div>

          {/* Search in Categories: Button by default so scrolling never triggers TV virtual keyboard */}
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
                  onClick={function () {
                    setCatSearchEditing(false);
                  }}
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
                  aria-label="Search in categories"
                >
                  <AppIcon name="search" size={18} color={catQuery ? '#22d3ee' : '#94a3b8'} style={{ marginRight: 10 }} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} dir="auto">
                    {catQuery ? ('Filter: ' + catQuery) : 'Search in categories'}
                  </span>
                </button>
                {catQuery && (
                  <button
                    type="button"
                    data-focusable="true"
                    className="smarters-icon-btn"
                    style={{ minWidth: 34, height: 34, fontSize: 14, padding: 0, marginLeft: 6 }}
                    onClick={function () { setCatQuery(''); }}
                    aria-label="Clear category search"
                  >
                    ✕
                  </button>
                )}
              </>
            )}
          </div>

          {/* Flat Full-Width IPTV Category List with Row-by-Row Vertical D-Pad Nav & Buffered Scroll */}
          <div
            ref={catListRef}
            className="smarters-cat-list"
            data-vertical-list="true"
            onScroll={handleCatListScroll}
          >
            <button
              type="button"
              data-focusable="true"
              className={'smarters-cat-row' + (selectedMenu === 'ALL' ? ' active' : '')}
              onClick={function () { handleSelectMenu('ALL'); }}
            >
              <span className="smarters-cat-label">
                <span className="smarters-cat-text">ALL CONTENT</span>
              </span>
              <span className="smarters-cat-count">{(items || []).length.toLocaleString()}</span>
            </button>

            {categoryType !== 'live' && (
              <button
                type="button"
                data-focusable="true"
                className={'smarters-cat-row' + (selectedMenu === 'CONTINUE' ? ' active' : '')}
                onClick={function () { handleSelectMenu('CONTINUE'); }}
              >
                <span className="smarters-cat-label">
                  <span className="smarters-cat-text">CONTINUE WATCHING</span>
                </span>
                <span className="smarters-cat-count">{categoryContinue.length}</span>
              </button>
            )}

            <button
              type="button"
              data-focusable="true"
              className={'smarters-cat-row' + (selectedMenu === 'FAVORITES' ? ' active' : '')}
              onClick={function () { handleSelectMenu('FAVORITES'); }}
            >
              <span className="smarters-cat-label">
                <AppIcon name="star" size={20} color="#facc15" style={{ marginRight: 12 }} />
                <span className="smarters-cat-text">FAVORITES</span>
              </span>
              <span className="smarters-cat-count">{categoryFavorites.length}</span>
            </button>

            {/* Pinned Categories right under All Content, Continue Watching & Favorites */}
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

            <button
              type="button"
              data-focusable="true"
              className={'smarters-cat-row' + (selectedMenu === 'RECENT' ? ' active' : '')}
              onClick={function () { handleSelectMenu('RECENT'); }}
            >
              <span className="smarters-cat-label">
                <span className="smarters-cat-text">RECENTLY ADDED</span>
              </span>
              <span className="smarters-cat-count">{recentlyAddedCount}</span>
            </button>

            {visibleUnpinnedGroups.map(function (grp, grpIdx) {
              return (
                <PinnedCategoryRow
                  key={grp}
                  group={grp}
                  countText={(groupCounts[grp] || 0).toLocaleString()}
                  isActive={selectedMenu === grp}
                  isPinned={false}
                  onSelect={handleSelectMenu}
                  onTogglePin={handleTogglePinCategory}
                  onFocusRow={function () {
                    if (grpIdx >= visibleUnpinnedGroups.length - 8 && visibleUnpinnedGroups.length < unpinnedGroups.length) {
                      scheduleLoadMoreGroups();
                    }
                  }}
                />
              );
            })}

            {catQuery.trim() && filteredGroups.length === 0 && (
              <div style={{ fontSize: 17, color: '#94a3b8', padding: '18px 22px' }}>
                No matching categories
              </div>
            )}
          </div>

          <div className="smarters-cat-hint">
            <AppIcon name="pin" size={14} color="#facc15" style={{ marginRight: 6 }} />
            <span>Hold OK on category to pin / unpin</span>
          </div>
        </aside>
      )}

      {pinToast && (
        <div className="cat-pin-toast" role="status" aria-live="polite">
          <AppIcon name="pin" size={16} color="#facc15" style={{ marginRight: 8 }} />
          <span>{pinToast}</span>
        </div>
      )}

      {/* Right Main Area: Slim Smarters Pro Header + Tall Poster Wall */}
      <div className="smarters-main">
        <header className="smarters-topbar">
          <div style={{ display: 'flex', alignItems: 'center' }}>
            {!sidebarOpen && (
              <>
                <button
                  type="button"
                  data-focusable="true"
                  className="smarters-icon-btn"
                  style={{ marginRight: 10 }}
                  onClick={onBackHome}
                  title="Back to Categories"
                  aria-label="Back to Categories"
                >
                  ←
                </button>
                <button
                  type="button"
                  data-focusable="true"
                  className="smarters-icon-btn"
                  style={{ marginRight: 12 }}
                  onClick={function () { setSidebarOpen(true); }}
                  title="Show Categories Sidebar"
                  aria-label="Show Categories Sidebar"
                >
                  ☰
                </button>
              </>
            )}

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

            <CategoryPrayerPill azanSettings={azanSettings} onOpenAzan={onOpenAzan} />
          </div>

          {/* Centered Active Category Name */}
          <div className="smarters-topbar-center" dir="auto">
            <AppIcon name={activeIconName} size={24} color="#22d3ee" style={{ marginRight: 10 }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{activeCategoryLabel}</span>
          </div>

          {/* Right Action Controls: Updating pill + Search Toggle + Sort Dropdown */}
          <div style={{ display: 'flex', alignItems: 'center' }}>
            {loadingSource && items && items.length > 0 && (
              <div style={{ marginRight: 12 }}>
                <LoadingSpinner inline size={18} label="Updating..." />
              </div>
            )}

            <button
              type="button"
              data-focusable="true"
              className={'smarters-icon-btn' + (searchOpen || query ? ' active' : '')}
              style={{ marginRight: 10 }}
              onClick={function () {
                if (searchOpen && !query) {
                  setSearchOpen(false);
                } else {
                  setSearchOpen(true);
                  if (searchInputRef.current) {
                    try {
                      searchInputRef.current.focus();
                      if (searchInputRef.current.click) searchInputRef.current.click();
                    } catch (e) { /* ignore */ }
                  }
                }
              }}
              title={'Search in ' + title}
              aria-label={'Search in ' + title}
            >
              <AppIcon name="search" size={22} />
            </button>

            <select
              data-focusable="true"
              className="smarters-sort-select"
              aria-label={'Sort ' + title}
              value={sortMode}
              onChange={function (e) { handleSetSort(e.target.value); }}
            >
              {SORT_OPTIONS.map(function (opt) {
                return (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                );
              })}
            </select>
          </div>
        </header>

        {/* Expandable Instant Search Bar (always fast, supports English & Arabic) */}
        {(searchOpen || query) && (
          <div className="smarters-toolbar-drawer">
            <div className="form-row" style={{ alignItems: 'center', marginBottom: showKeyboard ? 12 : 0 }}>
              <div className="form-field" style={{ marginBottom: 0 }}>
                <input
                  ref={searchInputRef}
                  type="text"
                  data-focusable="true"
                  className="tv-input"
                  dir="auto"
                  placeholder={'Instant search in ' + activeCategoryLabel + ' (English or العربية)...'}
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
              </div>
              {query && (
                <button
                  type="button"
                  data-focusable="true"
                  className="tv-btn small danger"
                  style={{ marginBottom: 0 }}
                  onClick={function () { setQuery(''); }}
                >
                  ✕ Clear
                </button>
              )}
              <button
                type="button"
                data-focusable="true"
                className="tv-btn small"
                style={{ marginBottom: 0 }}
                onClick={function () { setShowKeyboard(!showKeyboard); }}
              >
                {showKeyboard ? 'Hide Keyboard' : '⌨ TV Keyboard'}
              </button>
            </div>
            {showKeyboard && <TvKeyboard value={query} onChange={setQuery} />}
          </div>
        )}

        {/* Poster Wall / Channel Grid with Buffered Infinite Scroll (No Prev/Next buttons) */}
        <div
          ref={gridScrollRef}
          className="smarters-grid-scroll"
          onScroll={handleGridScroll}
        >
          {(isPreparing || (loadingSource && (!items || items.length === 0))) ? (
            <div>
              <LoadingSpinner
                size={62}
                label={'Loading ' + title + '...'}
                sublabel={
                  loadingSource && loadingMessage
                    ? loadingMessage
                    : 'Preparing ' + title.toLowerCase() + ' categories and posters...'
                }
              />
              <div className={isPosterWall ? ('smarters-poster-grid' + (!sidebarOpen ? ' expanded' : '')) : 'cards-grid'}>
                {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(function (idx) {
                  return (
                    <div key={idx} className={isPosterWall ? 'smarters-poster-wrap' : 'media-card-wrap'}>
                      <div className="smarters-skeleton-card" style={isPosterWall ? undefined : { height: 220 }} />
                    </div>
                  );
                })}
              </div>
            </div>
          ) : preparedVisibleCards.length === 0 ? (
            <div className="panel" style={{ textAlign: 'center', padding: '56px 24px' }}>
              <h3 style={{ fontSize: 22, margin: '0 0 8px 0' }}>
                {debouncedQuery
                  ? 'No matches for "' + debouncedQuery + '"'
                  : selectedMenu === 'CONTINUE'
                    ? 'Nothing in Continue Watching yet'
                    : 'No items in this category'}
              </h3>
              <p style={{ fontSize: 15, color: '#98a2b3', margin: 0 }}>
                {items && items.length === 0
                  ? 'Load your M3U_Plus URL or Xtream Codes credentials in Sources & Setup.'
                  : 'Choose another category on the left or clear your search filter.'}
              </p>
            </div>
          ) : (
            <>
              <div
                data-grid-nav="true"
                onFocusCapture={handleGridFocusCapture}
                className={isPosterWall ? ('smarters-poster-grid' + (!sidebarOpen ? ' expanded' : '')) : 'cards-grid'}
              >
                {preparedVisibleCards.map(function (entry, cardIdx) {
                  const isContinue = selectedMenu === 'CONTINUE';
                  return (
                    <MediaCard
                      key={entry.id}
                      cardIdx={cardIdx}
                      item={entry.cardItem}
                      isFavorite={Boolean(favIdMap[entry.id])}
                      onSelect={isContinue ? onResumeItem : onSelectItem}
                      onToggleFavorite={onToggleFavorite}
                      onRemoveProgress={isContinue ? onRemoveContinueItem : null}
                      showProgress={entry.showProgress}
                      posterWall={isPosterWall}
                    />
                  );
                })}
              </div>

              {visibleSlice.length < filteredItems.length && (
                <div style={{ textAlign: 'center', padding: '16px 0 8px 0', fontSize: 15, color: '#64748b' }}>
                  Showing {visibleSlice.length.toLocaleString()} of {filteredItems.length.toLocaleString()} • Scroll down for more
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
});

export default CategoryView;
