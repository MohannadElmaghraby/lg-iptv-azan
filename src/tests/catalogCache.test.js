import { describe, it, expect } from 'vitest';
import {
  packCatalogSlice,
  unpackCatalogSlice,
  getSourceCacheKey,
} from '../utils/catalogCache.js';

const MOCK_CREDS = {
  serverUrl: 'http://iptv.example.com:8080',
  username: 'family_user',
  password: 'secret_password_123',
};

const MOCK_SOURCE_CONFIG = {
  mode: 'xtream',
  xtream: MOCK_CREDS,
};

describe('catalogCache v2 compact packing', () => {
  it('round-trips Xtream Live channels and reconstructs stream URLs cleanly', () => {
    const groups = ['AR | Sports', 'AR | News', 'Kids'];
    const live = [
      {
        id: 'xt_live_101',
        streamId: 101,
        type: 'live',
        title: 'beIN Sports 1 HD',
        group: 'AR | Sports',
        logo: 'https://cdn.example.com/logos/bein1.png',
        epgChannelId: 'bein1.ar',
        addedAt: 1700000101,
        orderIndex: 0,
        url: 'http://iptv.example.com:8080/live/family_user/secret_password_123/101.m3u8',
        rawUrl: 'http://iptv.example.com:8080/live/family_user/secret_password_123/101.ts',
        source: 'xtream',
      },
      {
        id: 'xt_live_102',
        streamId: 102,
        type: 'live',
        title: 'Al Jazeera\tHD\nLive',
        group: 'AR | News',
        logo: 'https://cdn.example.com/logos/aj.png',
        epgChannelId: 'aj.ar',
        addedAt: 1700000102,
        orderIndex: 1,
        url: 'http://iptv.example.com:8080/live/family_user/secret_password_123/102.m3u8',
        rawUrl: 'http://iptv.example.com:8080/live/family_user/secret_password_123/102.ts',
        source: 'xtream',
      },
    ];

    const packed = packCatalogSlice('live', live, groups, { mode: 'full', sourceMode: 'xtream' });
    expect(packed.source).toBe('xtream');
    expect(packed.prefixes).toContain('https://cdn.example.com/logos/');
    // Server password must NOT be duplicated inside rows
    expect(packed.rows).not.toContain('secret_password_123');

    const unpacked = unpackCatalogSlice(packed, { sourceConfig: MOCK_SOURCE_CONFIG, convertTs: true });
    expect(unpacked.groups).toEqual(groups);
    expect(unpacked.items).toHaveLength(2);
    expect(unpacked.items[0]).toEqual(live[0]);
    expect(unpacked.items[1].title).toBe('Al Jazeera HD Live');
    expect(unpacked.items[1].logo).toBe('https://cdn.example.com/logos/aj.png');

    // Also respects convertTs: false dynamically on load
    const unpackedTs = unpackCatalogSlice(packed, { sourceConfig: MOCK_SOURCE_CONFIG, convertTs: false });
    expect(unpackedTs.items[0].url).toBe('http://iptv.example.com:8080/live/family_user/secret_password_123/101.ts');
  });

  it('round-trips Xtream Movies preserving non-mp4 extensions and metadata', () => {
    const groups = ['Arabic Movies', 'Action 4K'];
    const movies = [
      {
        id: 'xt_movie_5001',
        streamId: 5001,
        type: 'movies',
        title: 'الفيلم الأول (2025)',
        group: 'Arabic Movies',
        logo: 'https://image.tmdb.org/t/p/w600_and_h900_bestv2/movie1.jpg',
        ext: 'mkv',
        rating: '8.2',
        cast: 'منى زكي, كريم عبد العزيز',
        director: 'مروان حامد',
        addedAt: 1710000001,
        orderIndex: 0,
        url: 'http://iptv.example.com:8080/movie/family_user/secret_password_123/5001.mkv',
        rawUrl: 'http://iptv.example.com:8080/movie/family_user/secret_password_123/5001.mkv',
        source: 'xtream',
      },
      {
        id: 'xt_movie_5002',
        streamId: 5002,
        type: 'movies',
        title: 'Action Hit',
        group: 'Action 4K',
        logo: 'https://image.tmdb.org/t/p/w600_and_h900_bestv2/movie2.jpg',
        ext: 'mp4',
        rating: '7.5',
        cast: '',
        director: '',
        addedAt: 1710000002,
        orderIndex: 1,
        url: 'http://iptv.example.com:8080/movie/family_user/secret_password_123/5002.mp4',
        rawUrl: 'http://iptv.example.com:8080/movie/family_user/secret_password_123/5002.mp4',
        source: 'xtream',
      },
    ];

    const packed = packCatalogSlice('movies', movies, groups, { mode: 'full', sourceMode: 'xtream' });
    const unpacked = unpackCatalogSlice(packed, { sourceConfig: MOCK_SOURCE_CONFIG, convertTs: true });
    expect(unpacked.groups).toEqual(groups);
    expect(unpacked.items).toEqual(movies);
  });

  it('round-trips Xtream Series and supports slim/bare quota fallback modes', () => {
    const groups = ['Ramadan 2026'];
    const series = [
      {
        id: 'xt_series_9001',
        seriesId: 9001,
        type: 'series',
        title: 'مسلسل رمضان',
        group: 'Ramadan 2026',
        logo: 'https://image.tmdb.org/t/p/w600_and_h900_bestv2/s1.jpg',
        backdrop: 'https://image.tmdb.org/t/p/w1280/s1_bg.jpg',
        plot: 'A very long dramatic synopsis that takes up lots of storage space.',
        cast: 'Nelly Karim, Karim Abdel Aziz',
        director: 'Kamla Abu Zikri',
        genre: 'Drama',
        releaseDate: '2026-03-01',
        rating: '8.9',
        addedAt: 1740000001,
        orderIndex: 0,
        source: 'xtream',
        isSeriesContainer: true,
      },
      {
        id: 'xt_series_9002',
        seriesId: 9002,
        type: 'series',
        title: 'مسلسل آخر',
        group: 'Ramadan 2026',
        logo: 'https://image.tmdb.org/t/p/w600_and_h900_bestv2/s2.jpg',
        backdrop: 'https://image.tmdb.org/t/p/w1280/s2_bg.jpg',
        plot: 'Another synopsis.',
        cast: 'Yousra',
        director: 'Director 2',
        genre: 'Comedy',
        releaseDate: '2025-03-01',
        rating: '7.8',
        addedAt: 1740000002,
        orderIndex: 1,
        source: 'xtream',
        isSeriesContainer: true,
      },
    ];

    const fullPacked = packCatalogSlice('series', series, groups, { mode: 'full', sourceMode: 'xtream' });
    const fullUnpacked = unpackCatalogSlice(fullPacked, { sourceConfig: MOCK_SOURCE_CONFIG });
    expect(fullUnpacked.items).toEqual(series);

    // Slim drops plot/backdrop (fetched live on open) while keeping cast/director for Cast Filmography
    const slimPacked = packCatalogSlice('series', series, groups, { mode: 'slim', sourceMode: 'xtream' });
    const slimUnpacked = unpackCatalogSlice(slimPacked, { sourceConfig: MOCK_SOURCE_CONFIG });
    expect(slimUnpacked.items[0].plot).toBe('');
    expect(slimUnpacked.items[0].backdrop).toBe('');
    expect(slimUnpacked.items[0].cast).toBe('Nelly Karim, Karim Abdel Aziz');
    expect(slimUnpacked.items[0].director).toBe('Kamla Abu Zikri');
    expect(slimUnpacked.items[0].logo).toBe(series[0].logo);
    expect(slimUnpacked.items[0].isSeriesContainer).toBe(true);

    // Bare drops logo too to survive ultra-tight TV quotas
    const barePacked = packCatalogSlice('series', series, groups, { mode: 'bare', sourceMode: 'xtream' });
    const bareUnpacked = unpackCatalogSlice(barePacked, { sourceConfig: MOCK_SOURCE_CONFIG });
    expect(bareUnpacked.items[0].logo).toBe('');
    expect(bareUnpacked.items[0].title).toBe('مسلسل رمضان');
    expect(bareUnpacked.items[0].seriesId).toBe(9001);
  });

  it('round-trips M3U items and deduplicates shared URL prefixes', () => {
    const groups = ['Kids Channels'];
    const m3uLive = [
      {
        id: 'live_abc_0',
        type: 'live',
        title: 'Spacetoon',
        group: 'Kids Channels',
        logo: 'https://logos.m3u.org/spacetoon.png',
        tvgId: 'spacetoon.ar',
        tvgName: 'Spacetoon',
        orderIndex: 0,
        url: 'https://streams.m3u.org/hls/spacetoon.m3u8',
        rawUrl: 'https://streams.m3u.org/hls/spacetoon.ts',
        source: 'm3u',
      },
      {
        id: 'live_def_1',
        type: 'live',
        title: 'MBC 3',
        group: 'Kids Channels',
        logo: 'https://logos.m3u.org/mbc3.png',
        tvgId: 'mbc3.ar',
        tvgName: 'MBC3 Official',
        orderIndex: 1,
        url: 'https://streams.m3u.org/hls/mbc3.m3u8',
        rawUrl: 'https://streams.m3u.org/hls/mbc3.m3u8',
        source: 'm3u',
      },
    ];

    const packed = packCatalogSlice('live', m3uLive, groups, { mode: 'full', sourceMode: 'm3u_url' });
    expect(packed.source).toBe('m3u');
    const unpacked = unpackCatalogSlice(packed, {});
    expect(unpacked.items).toEqual(m3uLive);
  });

  it('shrinks large Xtream catalogs by over 75% compared to legacy v1 duplicated JSON', () => {
    const live = [];
    const movies = [];
    const series = [];
    for (let i = 0; i < 2000; i += 1) {
      live.push({
        id: 'xt_live_' + i,
        streamId: i,
        type: 'live',
        title: 'Channel Number ' + i + ' FHD',
        group: 'AR | Sports Channels',
        logo: 'https://cdn.iptvprovider.net/picons/ch_' + i + '.png',
        epgChannelId: 'epg_' + i,
        addedAt: 1710000000 + i,
        orderIndex: i,
        url: 'http://iptv.example.com:8080/live/family_user/secret_password_123/' + i + '.m3u8',
        rawUrl: 'http://iptv.example.com:8080/live/family_user/secret_password_123/' + i + '.ts',
        source: 'xtream',
      });
    }
    for (let i = 0; i < 4000; i += 1) {
      movies.push({
        id: 'xt_movie_' + i,
        streamId: i,
        type: 'movies',
        title: 'Feature Film Title ' + i + ' (2024)',
        group: 'AR | Arabic Movies 4K',
        logo: 'https://image.tmdb.org/t/p/w600_and_h900_bestv2/poster_' + i + '.jpg',
        ext: 'mp4',
        rating: '7.5',
        cast: '',
        director: '',
        addedAt: 1710000000 + i,
        orderIndex: i,
        url: 'http://iptv.example.com:8080/movie/family_user/secret_password_123/' + i + '.mp4',
        rawUrl: 'http://iptv.example.com:8080/movie/family_user/secret_password_123/' + i + '.mp4',
        source: 'xtream',
      });
    }
    for (let i = 0; i < 1000; i += 1) {
      series.push({
        id: 'xt_series_' + i,
        seriesId: i,
        type: 'series',
        title: 'TV Series Drama ' + i,
        group: 'AR | Ramadan Series 2026',
        logo: 'https://image.tmdb.org/t/p/w600_and_h900_bestv2/series_' + i + '.jpg',
        backdrop: 'https://image.tmdb.org/t/p/w1280/bg_' + i + '.jpg',
        plot: 'Episode overview and drama storyline for series ' + i,
        cast: 'Actor A, Actor B, Actress C',
        director: 'Director Name',
        genre: 'Drama',
        releaseDate: '2026-01-01',
        rating: '8.1',
        addedAt: 1710000000 + i,
        orderIndex: i,
        source: 'xtream',
        isSeriesContainer: true,
      });
    }

    const legacyV1Size = JSON.stringify({
      items: live.concat(movies, series),
      live,
      movies,
      series,
      groups: { live: ['AR | Sports Channels'], movies: ['AR | Arabic Movies 4K'], series: ['AR | Ramadan Series 2026'] },
      cachedAt: Date.now(),
    }).length;

    const v2PackedSize =
      JSON.stringify(packCatalogSlice('live', live, ['AR | Sports Channels'])).length +
      JSON.stringify(packCatalogSlice('movies', movies, ['AR | Arabic Movies 4K'])).length +
      JSON.stringify(packCatalogSlice('series', series, ['AR | Ramadan Series 2026'])).length;

    const reductionRatio = 1 - (v2PackedSize / legacyV1Size);
    expect(reductionRatio).toBeGreaterThan(0.75);
  });

  it('generates distinct source cache keys for different accounts', () => {
    const k1 = getSourceCacheKey({
      mode: 'xtream',
      xtream: { serverUrl: 'http://a.com/', username: 'u1', password: 'p1' },
    });
    const k2 = getSourceCacheKey({
      mode: 'xtream',
      xtream: { serverUrl: 'http://a.com', username: 'u1', password: 'p1' },
    });
    const k3 = getSourceCacheKey({
      mode: 'xtream',
      xtream: { serverUrl: 'http://b.com', username: 'u2', password: 'p2' },
    });
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
  });
});
