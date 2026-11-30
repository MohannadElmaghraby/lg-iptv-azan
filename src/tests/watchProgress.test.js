import { describe, it, expect, beforeEach } from 'vitest';
import {
  upsertWatchProgress,
  getWatchProgressById,
  findWatchProgressForItem,
  isResumableProgress,
  removeWatchProgressById,
  removeWatchProgressForEntry,
  clearAllWatchProgress,
  loadWatchProgress,
  loadWatchHistory,
  upsertWatchHistory,
  findWatchHistoryForItem,
  resetWatchHistoryForItem,
} from '../utils/watchProgress.js';

describe('Continue Watching Resume & Remove Logic', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('saves watch progress for movies and series above 5s and ignores live TV', () => {
    let list = [];
    list = upsertWatchProgress(list, {
      id: 'live_1',
      type: 'live',
      title: 'Live Channel',
      currentTime: 120,
      duration: 0,
    });
    expect(list.length).toBe(0);

    list = upsertWatchProgress(list, {
      id: 'movie_1',
      type: 'movies',
      title: 'Early Exit Movie',
      currentTime: 3,
      duration: 3600,
    });
    expect(list.length).toBe(0);

    list = upsertWatchProgress(list, {
      id: 'movie_2',
      type: 'movies',
      title: 'Toy Story',
      currentTime: 640,
      duration: 4800,
    });
    expect(list.length).toBe(1);
    expect(list[0].progressPercent).toBe(13);
    expect(isResumableProgress(list[0])).toBe(true);
    expect(loadWatchProgress().length).toBe(1);
  });

  it('removes item when >= 95% complete and supports individual remove & clearAll', () => {
    let list = [];
    list = upsertWatchProgress(list, {
      id: 'ep_1',
      type: 'series',
      title: 'Episode 1',
      currentTime: 300,
      duration: 1000,
    });
    list = upsertWatchProgress(list, {
      id: 'ep_2',
      type: 'series',
      title: 'Episode 2',
      currentTime: 450,
      duration: 1000,
    });
    expect(list.length).toBe(2);

    // Individual remove
    list = removeWatchProgressById(list, 'ep_1');
    expect(list.length).toBe(1);
    expect(getWatchProgressById(list, 'ep_1')).toBeNull();
    expect(getWatchProgressById(list, 'ep_2')).not.toBeNull();

    // Mark >= 95% complete -> auto-removed
    list = upsertWatchProgress(list, {
      id: 'ep_2',
      type: 'series',
      title: 'Episode 2',
      currentTime: 960,
      duration: 1000,
    });
    expect(list.length).toBe(0);

    // Add again & Clear All
    list = upsertWatchProgress(list, {
      id: 'movie_3',
      type: 'movies',
      title: 'Cars',
      currentTime: 500,
      duration: 5000,
    });
    expect(list.length).toBe(1);
    list = clearAllWatchProgress();
    expect(list.length).toBe(0);
    expect(loadWatchProgress().length).toBe(0);
  });

  it('finds saved progress for Xtream series containers, shifted M3U URLs, and titles from anywhere', () => {
    let list = [];
    list = upsertWatchProgress(list, {
      id: 'xt_ep_501',
      type: 'series',
      title: 'Episode 4',
      url: 'http://example.com/series/501.mp4',
      seriesId: '88',
      seriesTitle: 'My Arabic Series',
      season: 2,
      episode: 4,
      currentTime: 620,
      duration: 2400,
    });
    list = upsertWatchProgress(list, {
      id: 'series_oldhash_10',
      type: 'series',
      title: 'Show S01 E02',
      url: 'http://example.com/m3u/show_e02.mp4',
      currentTime: 300,
      duration: 1800,
    });

    // Opening Xtream Series container from Series tab / Search / Favorites
    const matchedSeries = findWatchProgressForItem(list, {
      id: 'xt_series_88',
      type: 'series',
      title: 'My Arabic Series',
      seriesId: 88,
      isSeriesContainer: true,
    });
    expect(matchedSeries).not.toBeNull();
    expect(matchedSeries.id).toBe('xt_ep_501');
    expect(matchedSeries.currentTime).toBe(620);

    // Opening M3U episode whose playlist index shifted (different id, same URL)
    const matchedM3u = findWatchProgressForItem(list, {
      id: 'series_oldhash_99',
      type: 'series',
      title: 'Show S01 E02',
      url: 'http://example.com/m3u/show_e02.mp4',
    });
    expect(matchedM3u).not.toBeNull();
    expect(matchedM3u.currentTime).toBe(300);
  });

  it('keeps only ONE Continue Watching entry per series (always the latest played episode)', () => {
    let list = [];
    list = upsertWatchProgress(list, {
      id: 'xt_ep_5001',
      type: 'series',
      seriesId: 100,
      seriesTitle: 'Al-Hashashin',
      season: 1,
      episode: 1,
      title: 'Al-Hashashin - S1E1 • The Oath',
      currentTime: 400,
      duration: 2800,
    });
    expect(list.length).toBe(1);

    // Playing Episode 3 of SAME series replaces Episode 1 so only 1 card exists for Al-Hashashin
    list = upsertWatchProgress(list, {
      id: 'xt_ep_5003',
      type: 'series',
      seriesId: 100,
      seriesTitle: 'Al-Hashashin',
      season: 1,
      episode: 3,
      title: 'Al-Hashashin - S1E3 • Journey to Cairo',
      currentTime: 920,
      duration: 2800,
    });
    expect(list.length).toBe(1);
    expect(list[0].id).toBe('xt_ep_5003');
    expect(list[0].episode).toBe(3);

    // Different series is kept alongside Al-Hashashin
    list = upsertWatchProgress(list, {
      id: 'xt_ep_9001',
      type: 'series',
      seriesId: 200,
      seriesTitle: 'Silo',
      season: 1,
      episode: 2,
      title: 'Silo - S1E2',
      currentTime: 500,
      duration: 3000,
    });
    expect(list.length).toBe(2);

    // M3U series without seriesId also deduplicates to latest played episode
    list = upsertWatchProgress(list, {
      id: 'm3u_1',
      type: 'series',
      title: 'Dark S01 E01',
      currentTime: 250,
      duration: 3200,
    });
    list = upsertWatchProgress(list, {
      id: 'm3u_2',
      type: 'series',
      title: 'Dark S01 E02',
      currentTime: 610,
      duration: 3200,
    });
    expect(list.length).toBe(3);
    expect(list[0].id).toBe('m3u_2');

    // Legacy localStorage with duplicate episodes of the same series deduplicates automatically on load
    window.localStorage.setItem('asyadtv_watch_progress_v1', JSON.stringify([
      { id: 'xt_ep_5004', type: 'series', seriesId: 100, seriesTitle: 'Al-Hashashin', season: 1, episode: 4, currentTime: 700, duration: 2800 },
      { id: 'xt_ep_5002', type: 'series', seriesId: 100, seriesTitle: 'Al-Hashashin', season: 1, episode: 2, currentTime: 300, duration: 2800 },
    ]));
    const loaded = loadWatchProgress();
    expect(loaded.length).toBe(1);
    expect(loaded[0].id).toBe('xt_ep_5004');
  });

  it('tracks per-episode and per-movie watch history from 5% opened to 50% half to 100% watched', () => {
    let hist = {};

    // Ignores Live TV
    hist = upsertWatchHistory(hist, {
      id: 'live_1',
      type: 'live',
      title: 'Al Jazeera',
      currentTime: 60,
      duration: 0,
    });
    expect(Object.keys(hist).length).toBe(0);

    // 1. Opening an episode briefly (0s) records 5% opened state
    hist = upsertWatchHistory(hist, {
      id: 'ep_1',
      type: 'series',
      seriesId: 100,
      season: 1,
      episode: 1,
      url: 'http://example.com/s1e1.mp4',
      title: 'Episode 1',
      currentTime: 0,
      duration: 2400,
    });
    expect(hist.ep_1.percent).toBe(5);
    expect(hist.ep_1.completed).toBe(false);

    // 2. Watching half of the episode maps to 50%
    hist = upsertWatchHistory(hist, {
      id: 'ep_1',
      type: 'series',
      seriesId: 100,
      season: 1,
      episode: 1,
      url: 'http://example.com/s1e1.mp4',
      currentTime: 1200,
      duration: 2400,
    });
    expect(hist.ep_1.percent).toBe(50);
    expect(hist.ep_1.completed).toBe(false);

    // 3. Reopening briefly (<5s, e.g. before seek-to-resume finishes) preserves 50% instead of dropping to 5%
    hist = upsertWatchHistory(hist, {
      id: 'ep_1',
      type: 'series',
      seriesId: 100,
      season: 1,
      episode: 1,
      url: 'http://example.com/s1e1.mp4',
      currentTime: 1,
      duration: 2400,
    });
    expect(hist.ep_1.percent).toBe(50);
    expect(hist.ep_1.completed).toBe(false);

    // 4. Watching >= 95% marks episode as 100% completed
    hist = upsertWatchHistory(hist, {
      id: 'ep_1',
      type: 'series',
      seriesId: 100,
      season: 1,
      episode: 1,
      url: 'http://example.com/s1e1.mp4',
      currentTime: 2300,
      duration: 2400,
    });
    expect(hist.ep_1.percent).toBe(100);
    expect(hist.ep_1.completed).toBe(true);

    // 5. Watching a second episode of the same series keeps BOTH episodes in history independently
    hist = upsertWatchHistory(hist, {
      id: 'ep_2',
      type: 'series',
      seriesId: 100,
      season: 1,
      episode: 2,
      url: 'http://example.com/s1e2.mp4',
      currentTime: 1200,
      duration: 2400,
    });
    expect(hist.ep_1.percent).toBe(100);
    expect(hist.ep_2.percent).toBe(50);

    // 6. Explicit video ended flag marks Movie as 100% completed even if duration is 0
    hist = upsertWatchHistory(hist, {
      id: 'movie_10',
      type: 'movies',
      url: 'http://example.com/movie10.mp4',
      title: 'Inception',
      currentTime: 0,
      duration: 0,
      completed: true,
    });
    expect(hist.movie_10.percent).toBe(100);
    expect(hist.movie_10.completed).toBe(true);

    // 7. Persisted to localStorage & lookup works by ID, URL, and seriesId+season+episode
    const reloaded = loadWatchHistory();
    expect(findWatchHistoryForItem(reloaded, { id: 'ep_1' }).percent).toBe(100);
    expect(findWatchHistoryForItem(reloaded, { id: 'shifted_id', url: 'http://example.com/s1e2.mp4' }).percent).toBe(50);
    expect(findWatchHistoryForItem(reloaded, { id: 'other_id', seriesId: '100', season: 1, episode: 1 }).percent).toBe(100);
    expect(findWatchHistoryForItem(reloaded, { id: 'unwatched_ep' })).toBeNull();
  });

  it('resets old progress when starting over so exiting early never shows stale resume time', () => {
    let list = [];
    let hist = {};

    const entry = {
      id: 'movie_55',
      type: 'movies',
      title: 'Inception',
      url: 'http://example.com/inception.mp4',
      currentTime: 2700,
      duration: 5400,
    };
    list = upsertWatchProgress(list, entry);
    hist = upsertWatchHistory(hist, entry);
    expect(list.length).toBe(1);
    expect(list[0].currentTime).toBe(2700);
    expect(hist.movie_55.percent).toBe(50);

    // User clicks Start Over -> old progress is cleared and history reset to 5% opened
    list = removeWatchProgressForEntry(list, list[0]);
    hist = resetWatchHistoryForItem(hist, entry);
    expect(list.length).toBe(0);
    expect(hist.movie_55.percent).toBe(5);
    expect(hist.movie_55.currentTime).toBe(0);

    // If user watches 2s (<5s) and exits, stale 2700s resume does NOT reappear
    list = upsertWatchProgress(list, Object.assign({}, entry, { currentTime: 2 }));
    expect(list.length).toBe(0);

    // If user watches 20s and exits, NEW progress (20s) is saved cleanly
    list = upsertWatchProgress(list, Object.assign({}, entry, { currentTime: 20 }));
    hist = upsertWatchHistory(hist, Object.assign({}, entry, { currentTime: 20 }));
    expect(list.length).toBe(1);
    expect(list[0].currentTime).toBe(20);
    expect(hist.movie_55.currentTime).toBe(20);
  });
});
