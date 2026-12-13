import { readStorage, writeStorage } from './storage.js';

const PINNED_CATEGORIES_KEY = 'pinned_categories_v1';

function normalizeSection(section) {
  if (section === 'live' || section === 'movies' || section === 'series') {
    return section;
  }
  return 'live';
}

function readAllPinnedMap() {
  const raw = readStorage(PINNED_CATEGORIES_KEY, null);
  if (!raw || typeof raw !== 'object') {
    return { live: [], movies: [], series: [] };
  }
  return {
    live: Array.isArray(raw.live) ? raw.live.filter(Boolean) : [],
    movies: Array.isArray(raw.movies) ? raw.movies.filter(Boolean) : [],
    series: Array.isArray(raw.series) ? raw.series.filter(Boolean) : [],
  };
}

export function loadPinnedCategories(section) {
  const key = normalizeSection(section);
  return readAllPinnedMap()[key].slice();
}

export function savePinnedCategories(section, list) {
  const key = normalizeSection(section);
  const all = readAllPinnedMap();
  const seen = Object.create(null);
  const clean = [];
  const src = Array.isArray(list) ? list : [];
  for (let i = 0; i < src.length; i += 1) {
    const name = typeof src[i] === 'string' ? src[i].trim() : '';
    if (!name || seen[name]) continue;
    seen[name] = true;
    clean.push(name);
  }
  all[key] = clean;
  writeStorage(PINNED_CATEGORIES_KEY, all);
  return clean;
}

/**
 * Toggle pin state for a category in a specific section ('live' | 'movies' | 'series').
 * Preserves pin order (newly pinned categories append to the pinned list) and persists to localStorage.
 */
export function togglePinnedCategory(currentList, categoryName, section) {
  const name = typeof categoryName === 'string' ? categoryName.trim() : '';
  const list = Array.isArray(currentList) ? currentList.slice() : [];
  if (!name) return { list, pinned: false };

  const idx = list.indexOf(name);
  let nextList;
  let pinned;
  if (idx >= 0) {
    nextList = list.slice(0, idx).concat(list.slice(idx + 1));
    pinned = false;
  } else {
    nextList = list.concat([name]);
    pinned = true;
  }

  const saved = savePinnedCategories(section, nextList);
  return { list: saved, pinned };
}

/**
 * Split a list of category names into `{ pinnedGroups, unpinnedGroups }`:
 * - `pinnedGroups`: categories from `pinnedList` that exist in `groups`, in pin order.
 * - `unpinnedGroups`: remaining categories in their original order.
 */
export function partitionPinnedGroups(groups, pinnedList) {
  const safeGroups = Array.isArray(groups) ? groups : [];
  const safePinned = Array.isArray(pinnedList) ? pinnedList : [];
  if (safeGroups.length === 0 || safePinned.length === 0) {
    return { pinnedGroups: [], unpinnedGroups: safeGroups.slice() };
  }

  const groupSet = Object.create(null);
  for (let i = 0; i < safeGroups.length; i += 1) {
    groupSet[safeGroups[i]] = true;
  }

  const pinnedSet = Object.create(null);
  const pinnedGroups = [];
  for (let p = 0; p < safePinned.length; p += 1) {
    const name = safePinned[p];
    if (groupSet[name] && !pinnedSet[name]) {
      pinnedSet[name] = true;
      pinnedGroups.push(name);
    }
  }

  const unpinnedGroups = [];
  for (let j = 0; j < safeGroups.length; j += 1) {
    const g = safeGroups[j];
    if (!pinnedSet[g]) {
      unpinnedGroups.push(g);
    }
  }

  return { pinnedGroups, unpinnedGroups };
}
