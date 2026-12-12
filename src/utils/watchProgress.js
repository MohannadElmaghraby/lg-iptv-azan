import { readStorage, writeStorage } from './storage.js';

const WATCH_PROGRESS_KEY = 'watch_progress_v1';
const MAX_CONTINUE_ITEMS = 40;
export const MIN_RESUME_SECONDS = 5;
export const COMPLETE_THRESHOLD_RATIO = 0.95;
export const MIN_COMPLETE_DURATION_SECONDS = 60;

export function formatPlaybackTime(totalSeconds) {
  const secs = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  const pad = function (n) { return n < 10 ? '0' + n : String(n); };
  if (h > 0) {
    return h + ':' + pad(m) + ':' + pad(s);
  }
  return m + ':' + pad(s);
}

function extractSeriesBaseTitle(title) {
  if (!title) return '';
  return String(title)
    .replace(/\s*[-–:|]\s*S\d{1,2}\s*E\d{1,3}\b.*$/i, '')
    .replace(/\bS\d{1,2}\s*E\d{1,3}\b.*$/i, '')
    .replace(/\b(?:Season|Ep|Episode)\s*\d+.*$/i, '')
    .replace(/[-–:|]\s*$/, '')
    .trim()
    .toLowerCase();
}

export function getSeriesGroupKey(entry) {
  if (!entry || entry.type !== 'series') return '';
  if (entry.seriesId !== null && entry.seriesId !== undefined && String(entry.seriesId).trim() !== '') {
    return 'sid:' + String(entry.seriesId).trim();
  }
  const st = (entry.seriesTitle || '').trim().toLowerCase();
  if (st) return 'stitle:' + st;
  const base = extractSeriesBaseTitle(entry.title);
  return base.length >= 3 ? ('base:' + base) : '';
}

function isSameSeriesEntry(existing, targetKey) {
  if (!targetKey || !existing || existing.type !== 'series') return false;
  return getSeriesGroupKey(existing) === targetKey;
}

export function deduplicateSeriesProgress(list) {
  if (!Array.isArray(list)) return [];
  const seenSeries = Object.create(null);
  const result = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!item) continue;
    const key = getSeriesGroupKey(item);
    if (key) {
      if (seenSeries[key]) continue;
      seenSeries[key] = true;
    }
    result.push(item);
  }
  return result;
}

export function loadWatchProgress() {
  const list = readStorage(WATCH_PROGRESS_KEY, []);
  return Array.isArray(list) ? deduplicateSeriesProgress(list) : [];
}

export function saveWatchProgressList(list) {
  const safeList = Array.isArray(list) ? deduplicateSeriesProgress(list).slice(0, MAX_CONTINUE_ITEMS) : [];
  writeStorage(WATCH_PROGRESS_KEY, safeList);
  return safeList;
}

export function isResumableProgress(entry) {
  if (!entry) return false;
  if (entry.isEpisodeComplete || entry.isUpNext) return false;
  const cur = Number(entry.currentTime) || 0;
  const dur = Number(entry.duration) || 0;
  if (cur < MIN_RESUME_SECONDS) return false;
  if (dur >= MIN_COMPLETE_DURATION_SECONDS && cur / dur >= COMPLETE_THRESHOLD_RATIO) return false;
  return true;
}

export function isContinueWatchingEntry(entry) {
  if (!entry) return false;
  if (isResumableProgress(entry)) return true;
  if (entry.type === 'series' && (entry.isEpisodeComplete || entry.isUpNext)) return true;
  return false;
}

/**
 * Save or update watch progress for a Movie or Series episode.
 * - For Series: keeps ONE entry per series and NEVER auto-removes the show when an episode finishes
 *   (advances to `nextEpisode` if available, or keeps the watched final episode so ongoing weekly shows
 *   stay in Continue Watching until manually removed).
 * - For Movies: removes from Continue Watching when genuinely watched to >= 95% of a valid duration (>= 60s).
 */
export function upsertWatchProgress(currentList, payload) {
  if (!payload || !payload.id) return currentList || [];
  if (payload.type === 'live') return currentList || [];

  const cur = Number(payload.currentTime) || 0;
  const dur = Number(payload.duration) || 0;
  const list = Array.isArray(currentList) ? currentList : [];
  const seriesKey = getSeriesGroupKey(payload);
  const isValidDuration = dur >= MIN_COMPLETE_DURATION_SECONDS;
  const reachedComplete = Boolean(
    (isValidDuration && cur / dur >= COMPLETE_THRESHOLD_RATIO) ||
    (payload.completed && (!isValidDuration || cur / dur >= 0.85))
  );

  // Replace existing entry by ID OR any previous episode of the same Series (1 Continue Watching card per Series)
  const withoutExisting = list.filter(function (item) {
    if (!item) return false;
    if (item.id === payload.id) return false;
    if (seriesKey && isSameSeriesEntry(item, seriesKey)) return false;
    return true;
  });

  if (reachedComplete) {
    if (payload.type === 'series') {
      const nextEp = payload.nextEpisode && payload.nextEpisode.id ? payload.nextEpisode : null;
      if (nextEp) {
        const upNextEntry = {
          id: nextEp.id,
          type: 'series',
          title: nextEp.title || payload.seriesTitle || payload.title || 'Untitled',
          group: nextEp.group || payload.group || '',
          logo: nextEp.logo || payload.logo || '',
          url: nextEp.url || '',
          currentTime: 0,
          duration: 0,
          progressPercent: 0,
          seriesId: nextEp.seriesId || payload.seriesId || null,
          seriesTitle: nextEp.seriesTitle || payload.seriesTitle || '',
          season: nextEp.season || null,
          episode: nextEp.episode || null,
          source: nextEp.source || payload.source || 'm3u',
          isUpNext: true,
          isEpisodeComplete: false,
          isWatchedComplete: false,
          isKidsLesson: false,
          lessonId: null,
          updatedAt: Date.now(),
        };
        return saveWatchProgressList([upNextEntry].concat(withoutExisting));
      }

      // Final available episode finished (e.g. ongoing weekly show): keep in Continue Watching!
      const completedSeriesEntry = {
        id: payload.id,
        type: 'series',
        title: payload.title || 'Untitled',
        group: payload.group || '',
        logo: payload.logo || '',
        url: payload.url || '',
        currentTime: Math.floor(dur > 0 ? dur : cur),
        duration: Math.floor(dur),
        progressPercent: 100,
        seriesId: payload.seriesId || null,
        seriesTitle: payload.seriesTitle || '',
        season: payload.season || null,
        episode: payload.episode || null,
        source: payload.source || 'm3u',
        isUpNext: false,
        isEpisodeComplete: true,
        isWatchedComplete: true,
        isKidsLesson: Boolean(payload.isKidsLesson),
        lessonId: payload.lessonId || null,
        updatedAt: Date.now(),
      };
      return saveWatchProgressList([completedSeriesEntry].concat(withoutExisting));
    }

    // Movie completed watching (with valid duration) -> remove from Continue Watching
    if (isValidDuration) {
      return saveWatchProgressList(withoutExisting);
    }
    return list;
  }

  // Too early -> do not clutter Continue Watching yet (and do not overwrite an existing entry)
  if (cur < MIN_RESUME_SECONDS) {
    return list;
  }

  const nextEntry = {
    id: payload.id,
    type: payload.type || 'movies',
    title: payload.title || 'Untitled',
    group: payload.group || '',
    logo: payload.logo || '',
    url: payload.url || '',
    currentTime: Math.floor(cur),
    duration: Math.floor(dur),
    progressPercent: dur > 0 ? Math.min(99, Math.round((cur / dur) * 100)) : 0,
    seriesId: payload.seriesId || null,
    seriesTitle: payload.seriesTitle || '',
    season: payload.season || null,
    episode: payload.episode || null,
    source: payload.source || 'm3u',
    isUpNext: false,
    isEpisodeComplete: false,
    isWatchedComplete: false,
    isKidsLesson: Boolean(payload.isKidsLesson),
    lessonId: payload.lessonId || null,
    updatedAt: Date.now(),
  };

  const next = [nextEntry].concat(withoutExisting);
  return saveWatchProgressList(next);
}

export function getWatchProgressById(list, id) {
  if (!Array.isArray(list) || !id) return null;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i].id === id) return list[i];
  }
  return null;
}

/**
 * Find the most recent watch progress entry for any Movie, Episode,
 * or Xtream Series container regardless of where the user opened it from.
 * Pass `{ includeSeriesStatus: true }` to also match completed / Up Next series entries.
 */
export function findWatchProgressForItem(list, item, options) {
  if (!Array.isArray(list) || list.length === 0 || !item) return null;
  const allowSeriesStatus = Boolean(options && options.includeSeriesStatus);
  const isValid = allowSeriesStatus ? isContinueWatchingEntry : isResumableProgress;

  // 1. Exact item id match
  for (let i = 0; i < list.length; i += 1) {
    const w = list[i];
    if (w && w.id === item.id && isValid(w)) return w;
  }

  // 2. Xtream Series container -> match most recently watched episode of this series
  if (item.isSeriesContainer || item.seriesId) {
    const targetSeriesId = item.seriesId ? String(item.seriesId) : '';
    const targetTitle = (item.title || '').trim().toLowerCase();
    for (let i = 0; i < list.length; i += 1) {
      const w = list[i];
      if (!w || !isValid(w)) continue;
      if (targetSeriesId && w.seriesId && String(w.seriesId) === targetSeriesId) {
        return w;
      }
      if (targetTitle && w.seriesTitle && w.seriesTitle.trim().toLowerCase() === targetTitle) {
        return w;
      }
    }
  }

  // 3. Exact stream URL match (survives M3U playlist index shifts)
  if (item.url) {
    for (let i = 0; i < list.length; i += 1) {
      const w = list[i];
      if (w && w.url && w.url === item.url && isValid(w)) return w;
    }
  }

  // 4. Same media type + exact title fallback (survives rotating M3U auth tokens)
  if (item.title && item.type && item.type !== 'live') {
    const targetTitle = item.title.trim().toLowerCase();
    for (let i = 0; i < list.length; i += 1) {
      const w = list[i];
      if (
        w &&
        w.type === item.type &&
        w.title &&
        w.title.trim().toLowerCase() === targetTitle &&
        isValid(w)
      ) {
        return w;
      }
    }
  }

  return null;
}

export function removeWatchProgressById(list, id) {
  const safeList = Array.isArray(list) ? list : [];
  const next = safeList.filter(function (item) { return item.id !== id; });
  return saveWatchProgressList(next);
}

export function removeWatchProgressForEntry(list, entry) {
  if (!entry) return Array.isArray(list) ? list : [];
  const safeList = Array.isArray(list) ? list : [];
  const seriesKey = getSeriesGroupKey(entry);
  const next = safeList.filter(function (item) {
    if (!item) return false;
    if (entry.id && item.id === entry.id) return false;
    if (entry.url && item.url && item.url === entry.url) return false;
    if (seriesKey && isSameSeriesEntry(item, seriesKey)) return false;
    return true;
  });
  return saveWatchProgressList(next);
}

export function clearAllWatchProgress() {
  return saveWatchProgressList([]);
}

// =========================================================================
// Per-Episode & Per-Movie Watch History (5% opened -> 50% half -> 100% full)
// Keeps a yellow watch progress bar on every opened/watched episode or movie
// even after Continue Watching moves to a newer episode or completes (>=95%).
// =========================================================================
const WATCH_HISTORY_KEY = 'watched_history_v1';
const MAX_HISTORY_ENTRIES = 500;

export function loadWatchHistory() {
  const raw = readStorage(WATCH_HISTORY_KEY, null);
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

function saveWatchHistoryMap(map) {
  const safe = map && typeof map === 'object' ? map : {};
  const keys = Object.keys(safe);
  if (keys.length > MAX_HISTORY_ENTRIES) {
    keys.sort(function (a, b) {
      return ((safe[b] && safe[b].updatedAt) || 0) - ((safe[a] && safe[a].updatedAt) || 0);
    });
    const trimmed = {};
    for (let i = 0; i < MAX_HISTORY_ENTRIES; i += 1) {
      trimmed[keys[i]] = safe[keys[i]];
    }
    writeStorage(WATCH_HISTORY_KEY, trimmed);
    return trimmed;
  }
  writeStorage(WATCH_HISTORY_KEY, safe);
  return safe;
}

export function upsertWatchHistory(currentMap, payload) {
  if (!payload || !payload.id || payload.type === 'live') return currentMap || {};
  const map = currentMap && typeof currentMap === 'object' ? currentMap : {};
  const existing = map[payload.id];

  const cur = Math.max(0, Number(payload.currentTime) || 0);
  const dur = Math.max(0, Number(payload.duration) || 0);
  const ratio = dur > 0 ? cur / dur : 0;
  const completed = Boolean(payload.completed) || (dur > 0 && ratio >= COMPLETE_THRESHOLD_RATIO);

  let percent = 5;
  let isCompleted = completed;
  if (completed) {
    percent = 100;
    isCompleted = true;
  } else if (existing && existing.percent > 5 && cur < MIN_RESUME_SECONDS) {
    // Don't reset a previously watched item back to 5% on an accidental brief open (<5s) or before resume seek completes
    percent = existing.percent;
    isCompleted = Boolean(existing.completed || percent >= 100);
  } else if (dur > 0 && cur > 0) {
    percent = Math.min(99, Math.max(5, Math.round(ratio * 100)));
    isCompleted = false;
  }

  const nextEntry = {
    id: payload.id,
    type: payload.type || 'movies',
    url: payload.url || (existing && existing.url) || '',
    title: payload.title || (existing && existing.title) || '',
    seriesId: payload.seriesId || (existing && existing.seriesId) || null,
    season: payload.season || (existing && existing.season) || null,
    episode: payload.episode || (existing && existing.episode) || null,
    currentTime: Math.floor(cur),
    duration: Math.floor(dur),
    percent,
    completed: isCompleted || percent >= 100,
    updatedAt: Date.now(),
  };

  // Avoid unnecessary storage writes if nothing meaningful changed
  if (
    existing &&
    existing.percent === nextEntry.percent &&
    existing.completed === nextEntry.completed &&
    Math.abs((existing.currentTime || 0) - nextEntry.currentTime) < 4
  ) {
    return map;
  }

  const nextMap = Object.assign({}, map, { [payload.id]: nextEntry });
  return saveWatchHistoryMap(nextMap);
}

export function findWatchHistoryForItem(historyMap, item) {
  if (!historyMap || typeof historyMap !== 'object' || !item) return null;

  // 1. O(1) direct ID match
  if (item.id && historyMap[item.id]) {
    return historyMap[item.id];
  }

  // 2. Fallback by URL or Series+Season+Episode (handles M3U index shifts or Xtream episode re-indexing)
  const keys = Object.keys(historyMap);
  const itemUrl = item.url || '';
  const hasEpCoords = Boolean(item.seriesId && item.season && item.episode);

  for (let i = 0; i < keys.length; i += 1) {
    const h = historyMap[keys[i]];
    if (!h) continue;
    if (itemUrl && h.url && h.url === itemUrl) return h;
    if (
      hasEpCoords &&
      h.seriesId &&
      String(h.seriesId) === String(item.seriesId) &&
      Number(h.season) === Number(item.season) &&
      Number(h.episode) === Number(item.episode)
    ) {
      return h;
    }
  }

  return null;
}

export function resetWatchHistoryForItem(currentMap, item) {
  if (!currentMap || typeof currentMap !== 'object' || !item) return currentMap || {};
  const keys = Object.keys(currentMap);
  const itemUrl = item.url || '';
  const hasEpCoords = Boolean(item.seriesId && item.season && item.episode);
  let changed = false;
  const nextMap = Object.assign({}, currentMap);

  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    const h = nextMap[k];
    if (!h) continue;
    const isMatch =
      (item.id && k === item.id) ||
      (itemUrl && h.url && h.url === itemUrl) ||
      (hasEpCoords &&
        h.seriesId &&
        String(h.seriesId) === String(item.seriesId) &&
        Number(h.season) === Number(item.season) &&
        Number(h.episode) === Number(item.episode));
    if (isMatch) {
      nextMap[k] = Object.assign({}, h, {
        currentTime: 0,
        percent: 5,
        completed: false,
        updatedAt: Date.now(),
      });
      changed = true;
    }
  }

  return changed ? saveWatchHistoryMap(nextMap) : currentMap;
}

function findMatchingSeasonKey(seasonKeys, rawSeason) {
  if (!Array.isArray(seasonKeys) || seasonKeys.length === 0) return '';
  if (rawSeason === null || rawSeason === undefined) return '';
  const str = String(rawSeason).trim();
  if (!str) return '';

  for (let i = 0; i < seasonKeys.length; i += 1) {
    if (String(seasonKeys[i]) === str) return seasonKeys[i];
  }

  const num = Number(str);
  if (isFinite(num)) {
    for (let j = 0; j < seasonKeys.length; j += 1) {
      if (Number(seasonKeys[j]) === num) return seasonKeys[j];
    }
  }
  return '';
}

function parseSeasonNumberFromTitle(title) {
  if (!title) return null;
  const text = String(title);
  const seMatch = text.match(/\bS(\d{1,2})\s*E\d{1,3}\b/i);
  if (seMatch) return Number(seMatch[1]);
  const seasonMatch = text.match(/\bSeason\s*(\d{1,2})\b/i);
  if (seasonMatch) return Number(seasonMatch[1]);
  return null;
}

function matchesEpisodeEntry(ep, target) {
  if (!ep || !target) return false;
  if (ep.id && target.id && ep.id === target.id) return true;
  if (ep.url && target.url && ep.url === target.url) return true;
  if (
    ep.season !== null && ep.season !== undefined &&
    ep.episode !== null && ep.episode !== undefined &&
    target.season !== null && target.season !== undefined &&
    target.episode !== null && target.episode !== undefined &&
    Number(ep.season) === Number(target.season) &&
    Number(ep.episode) === Number(target.episode)
  ) {
    return true;
  }
  return false;
}

/**
 * Determine which season key should be selected by default when opening a Series.
 * - If the user has saved Continue Watching progress (mid-episode or Up Next), opens that exact season.
 * - If the user finished the last available episode (`isEpisodeComplete`) and a newer episode now exists
 *   (including in a newer season), opens the season containing that next episode; otherwise opens the
 *   season of the completed episode.
 * - Falls back to episode ID/URL matching or SxxExx title parsing when `.season` is missing.
 * - Defaults to `seasonKeys[0]` if there is no Continue Watching progress.
 */
export function resolveContinueWatchingSeason(seasonKeys, episodesBySeason, savedProgress) {
  if (!Array.isArray(seasonKeys) || seasonKeys.length === 0) return '';
  if (!savedProgress) return seasonKeys[0];

  const map = episodesBySeason && typeof episodesBySeason === 'object' ? episodesBySeason : {};

  // Build ordered episode sequence once when needed for completed-episode next detection or ID/URL lookup
  if (savedProgress.isEpisodeComplete) {
    const ordered = [];
    for (let s = 0; s < seasonKeys.length; s += 1) {
      const sKey = seasonKeys[s];
      const eps = Array.isArray(map[sKey]) ? map[sKey] : [];
      for (let e = 0; e < eps.length; e += 1) {
        ordered.push({ seasonKey: sKey, ep: eps[e] });
      }
    }
    for (let i = 0; i < ordered.length; i += 1) {
      if (matchesEpisodeEntry(ordered[i].ep, savedProgress)) {
        if (i + 1 < ordered.length) {
          return ordered[i + 1].seasonKey;
        }
        return ordered[i].seasonKey;
      }
    }
  }

  // 1. Direct `.season` match (handles both exact string and numeric '03' vs '3')
  const byProp = findMatchingSeasonKey(seasonKeys, savedProgress.season);
  if (byProp) return byProp;

  // 2. Locate episode by ID / URL inside the loaded seasons map
  for (let s = 0; s < seasonKeys.length; s += 1) {
    const sKey = seasonKeys[s];
    const eps = Array.isArray(map[sKey]) ? map[sKey] : [];
    for (let e = 0; e < eps.length; e += 1) {
      if (matchesEpisodeEntry(eps[e], savedProgress)) {
        return sKey;
      }
    }
  }

  // 3. Fallback: parse SxxExx or "Season X" from title
  const parsedSeason = parseSeasonNumberFromTitle(savedProgress.title);
  const byTitle = findMatchingSeasonKey(seasonKeys, parsedSeason);
  if (byTitle) return byTitle;

  return seasonKeys[0];
}

