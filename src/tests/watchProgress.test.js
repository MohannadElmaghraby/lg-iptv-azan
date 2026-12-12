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
  resolveContinueWatchingSeason,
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

  it('removes finished movies (>= 95%, valid duration) and supports individual remove & clearAll', () => {
    let list = [];
    list = upsertWatchProgress(list, {
      id: 'mv_1',
      type: 'movies',
      title: 'Movie 1',
      currentTime: 300,
      duration: 5000,
    });
    list = upsertWatchProgress(list, {
      id: 'mv_2',
      type: 'movies',
      title: 'Movie 2',
      currentTime: 450,
      duration: 5000,
    });
    expect(list.length).toBe(2);

    // Individual remove
    list = removeWatchProgressById(list, 'mv_1');
    expect(list.length).toBe(1);
    expect(getWatchProgressById(list, 'mv_1')).toBeNull();
    expect(getWatchProgressById(list, 'mv_2')).not.toBeNull();

    // Bogus short duration (< 60s) must NOT accidentally remove movie
    list = upsertWatchProgress(list, {
      id: 'mv_2',
      type: 'movies',
      title: 'Movie 2',
      currentTime: 450,
      duration: 15,
    });
    expect(list.length).toBe(1);

    // Movie genuinely >= 95% complete with valid duration -> auto-removed
    list = upsertWatchProgress(list, {
      id: 'mv_2',
      type: 'movies',
      title: 'Movie 2',
      currentTime: 4800,
      duration: 5000,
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

  it('never auto-removes a series when finishing an episode (supports ongoing weekly shows & Up Next)', () => {
    let list = [];
    // 1. Watching final available episode of an ongoing weekly show
    list = upsertWatchProgress(list, {
      id: 'xt_ep_12',
      type: 'series',
      seriesId: 777,
      seriesTitle: 'Weekly Drama',
      season: 1,
      episode: 12,
      title: 'Weekly Drama - S1E12',
      currentTime: 1200,
      duration: 2400,
    });
    expect(list.length).toBe(1);

    // 2. Finish 100% of Episode 12 (no nextEpisode yet) -> MUST STAY in Continue Watching!
    list = upsertWatchProgress(list, {
      id: 'xt_ep_12',
      type: 'series',
      seriesId: 777,
      seriesTitle: 'Weekly Drama',
      season: 1,
      episode: 12,
      title: 'Weekly Drama - S1E12',
      currentTime: 2400,
      duration: 2400,
      completed: true,
    });
    expect(list.length).toBe(1);
    expect(list[0].id).toBe('xt_ep_12');
    expect(list[0].isEpisodeComplete).toBe(true);
    expect(list[0].progressPercent).toBe(100);
    // Strict resumable check is false (so clicking ep 12 replays from 0:00, not from 2400s)
    expect(isResumableProgress(list[0])).toBe(false);
    // Series lookup with includeSeriesStatus finds it so DetailsView shows Remove Continue / Play Next
    const seriesMatch = findWatchProgressForItem(
      list,
      { id: 'xt_series_777', type: 'series', title: 'Weekly Drama', seriesId: 777, isSeriesContainer: true },
      { includeSeriesStatus: true }
    );
    expect(seriesMatch).not.toBeNull();
    expect(seriesMatch.isEpisodeComplete).toBe(true);

    // 3. Finishing an episode when nextEpisode IS available advances to Up Next
    list = upsertWatchProgress(list, {
      id: 'xt_ep_12',
      type: 'series',
      seriesId: 777,
      seriesTitle: 'Weekly Drama',
      season: 1,
      episode: 12,
      title: 'Weekly Drama - S1E12',
      currentTime: 2350,
      duration: 2400,
      completed: true,
      nextEpisode: {
        id: 'xt_ep_13',
        type: 'series',
        seriesId: 777,
        seriesTitle: 'Weekly Drama',
        season: 1,
        episode: 13,
        title: 'Weekly Drama - S1E13',
        url: 'http://example.com/s1e13.mp4',
      },
    });
    expect(list.length).toBe(1);
    expect(list[0].id).toBe('xt_ep_13');
    expect(list[0].episode).toBe(13);
    expect(list[0].isUpNext).toBe(true);
    expect(list[0].currentTime).toBe(0);

    // 4. Exiting S1E13 after 2s (<5s) preserves Up Next instead of dropping the show
    list = upsertWatchProgress(list, {
      id: 'xt_ep_13',
      type: 'series',
      seriesId: 777,
      seriesTitle: 'Weekly Drama',
      season: 1,
      episode: 13,
      title: 'Weekly Drama - S1E13',
      currentTime: 2,
      duration: 2400,
    });
    expect(list.length).toBe(1);
    expect(list[0].id).toBe('xt_ep_13');
    expect(list[0].isUpNext).toBe(true);

    // 5. Manual remove still removes the completed/Up Next series cleanly
    list = removeWatchProgressForEntry(list, list[0]);
    expect(list.length).toBe(0);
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

  it('resolves the active Continue Watching season for multi-season series', () => {
    const seasonsMap = {
      '1': [
        { id: 'ep_1_1', season: 1, episode: 1, url: 'http://example.com/s1e1.mp4', title: 'Show S01E01' },
        { id: 'ep_1_2', season: 1, episode: 2, url: 'http://example.com/s1e2.mp4', title: 'Show S01E02' },
      ],
      '2': [
        { id: 'ep_2_1', season: 2, episode: 1, url: 'http://example.com/s2e1.mp4', title: 'Show S02E01' },
        { id: 'ep_2_2', season: 2, episode: 2, url: 'http://example.com/s2e2.mp4', title: 'Show S02E02' },
      ],
      '3': [
        { id: 'ep_3_1', season: 3, episode: 1, url: 'http://example.com/s3e1.mp4', title: 'Show S03E01' },
        { id: 'ep_3_2', season: 3, episode: 2, url: 'http://example.com/s3e2.mp4', title: 'Show S03E02' },
      ],
    };
    const keys = ['1', '2', '3'];

    // 1. No saved progress -> Season 1
    expect(resolveContinueWatchingSeason(keys, seasonsMap, null)).toBe('1');

    // 2. Mid-episode Continue Watching in Season 3 -> Season 3
    expect(
      resolveContinueWatchingSeason(keys, seasonsMap, {
        id: 'ep_3_2',
        season: 3,
        episode: 2,
        currentTime: 640,
        duration: 2400,
      })
    ).toBe('3');

    // 3. Up Next in Season 2 -> Season 2
    expect(
      resolveContinueWatchingSeason(keys, seasonsMap, {
        id: 'ep_2_1',
        season: 2,
        episode: 1,
        isUpNext: true,
      })
    ).toBe('2');

    // 4. Finished last episode of Season 2, and Season 3 Episode 1 is now available -> Season 3!
    expect(
      resolveContinueWatchingSeason(keys, seasonsMap, {
        id: 'ep_2_2',
        season: 2,
        episode: 2,
        isEpisodeComplete: true,
      })
    ).toBe('3');

    // 5. Finished very last episode of Season 3, no newer episode yet -> stays on Season 3
    expect(
      resolveContinueWatchingSeason(keys, seasonsMap, {
        id: 'ep_3_2',
        season: 3,
        episode: 2,
        isEpisodeComplete: true,
      })
    ).toBe('3');

    // 6. Zero-padded season keys ('01', '02', '03') with numeric season: 3 -> matches '03'
    expect(
      resolveContinueWatchingSeason(['01', '02', '03'], { '01': [], '02': [], '03': [] }, {
        id: 'ep_3_1',
        season: 3,
        episode: 1,
      })
    ).toBe('03');

    // 7. Missing `.season` field -> resolves via episode URL lookup or SxxExx title fallback
    expect(
      resolveContinueWatchingSeason(keys, seasonsMap, {
        id: 'shifted_id',
        url: 'http://example.com/s2e2.mp4',
        title: 'Some Title',
      })
    ).toBe('2');
    expect(
      resolveContinueWatchingSeason(keys, seasonsMap, {
        id: 'legacy_id',
        title: 'Show - S03E01 • Pilot',
      })
    ).toBe('3');
  });
});

