import { describe, it, expect, beforeEach } from 'vitest';
import {
  normalizePersonName,
  normalizeMediaTitleForMatch,
  personMatchesField,
  rememberMovieCredits,
  findLocalCatalogItemsByPerson,
  matchFilmographyTitlesToCatalog,
  clearCastFilmographyCaches,
} from '../utils/castFilmography.js';

describe('Cast & Crew Case-Insensitive Filmography Matching', () => {
  beforeEach(() => {
    window.localStorage.clear();
    clearCastFilmographyCaches();
  });

  it('matches actor and actress names case-insensitively across English and Arabic', () => {
    expect(personMatchesField('karim abdel aziz', 'Karim Abdel Aziz, Fathy Abdel Wahab')).toBe(true);
    expect(personMatchesField('KARIM ABDEL AZIZ', 'karim abdel-aziz, Mona Zaki')).toBe(true);
    expect(personMatchesField('Scarlett Johansson', 'scarlett johansson, Robert Downey Jr.')).toBe(true);
    expect(personMatchesField('احمد عز', 'أحمد عز، كريم عبد العزيز')).toBe(true);
    expect(personMatchesField('Mona Zaki', 'Karim Abdel Aziz, Fathy Abdel Wahab')).toBe(false);
  });

  it('finds all matching Series when browsing Series and all matching Movies when browsing Movies', () => {
    const seriesCatalog = [
      { id: 'sr_1', type: 'series', title: 'Al-Hashashin', cast: 'KARIM ABDEL AZIZ, Fathy Abdel Wahab', director: 'Peter Mimi', addedAt: 100 },
      { id: 'sr_2', type: 'series', title: 'El Ekhteyar 2', cast: 'karim abdel aziz, Ahmed Mekky', director: 'PETER MIMI', addedAt: 200 },
      { id: 'sr_3', type: 'series', title: 'Silo', cast: 'Rebecca Ferguson, Tim Robbins', director: 'Morten Tyldum', addedAt: 300 },
    ];
    const movieCatalog = [
      { id: 'mv_1', type: 'movies', title: 'EN | Inception (2010) 4K', cast: '', director: '', addedAt: 100 },
      { id: 'mv_2', type: 'movies', title: 'AR - الكيت كات (1991)', cast: 'محمود عبد العزيز', director: 'داود عبد السيد', addedAt: 200 },
      { id: 'mv_3', type: 'movies', title: 'EN | Shutter Island [2010] HD', cast: 'LEONARDO DICAPRIO, Mark Ruffalo', director: 'Martin Scorsese', addedAt: 300 },
    ];

    // Series lookup -> returns both Karim Abdel Aziz series (case-insensitive)
    const karimSeries = findLocalCatalogItemsByPerson(seriesCatalog, 'Karim Abdel Aziz');
    expect(karimSeries.map((s) => s.id)).toEqual(['sr_2', 'sr_1']);

    // Director lookup (case-insensitive)
    const peterSeries = findLocalCatalogItemsByPerson(seriesCatalog, 'peter mimi');
    expect(peterSeries.map((s) => s.id)).toEqual(['sr_2', 'sr_1']);

    // Movie lookup after rememberMovieCredits caches VOD info from an opened movie
    rememberMovieCredits(movieCatalog[0], {
      cast: 'Leonardo DiCaprio, Joseph Gordon-Levitt',
      director: 'Christopher Nolan',
    });
    const leoMovies = findLocalCatalogItemsByPerson(movieCatalog, 'leonardo dicaprio');
    expect(leoMovies.map((m) => m.id)).toEqual(['mv_3', 'mv_1']);
  });

  it('strips IPTV prefixes, quality tags, and years to cross-match filmography titles case-insensitively', () => {
    expect(normalizeMediaTitleForMatch('EN | Inception (2010) 4K')).toBe('inception');
    expect(normalizeMediaTitleForMatch('US - Shutter Island [2010] 1080p WEB-DL')).toBe('shutter island');
    expect(normalizePersonName('  Mona   Zaki  ')).toBe('mona zaki');

    const movies = [
      { id: 'm1', type: 'movies', title: 'EN | Inception (2010) 4K', addedAt: 500 },
      { id: 'm2', type: 'movies', title: 'EN | The Wolf of Wall Street (2013) UHD', addedAt: 600 },
      { id: 'm3', type: 'movies', title: 'EN | Interstellar (2014) 4K', addedAt: 700 },
    ];

    const matched = matchFilmographyTitlesToCatalog(
      movies,
      ['INCEPTION', 'the wolf of wall street', 'Titanic'],
      { m1: true } // already matched locally
    );
    expect(matched.map((m) => m.id)).toEqual(['m2']);
  });

  it('runs non-blocking chunked async matching across large catalogs accurately', async () => {
    const {
      findLocalCatalogItemsByPersonAsync,
      matchFilmographyTitlesToCatalogAsync,
    } = await import('../utils/castFilmography.js');

    const bigSeries = [];
    for (let i = 0; i < 2000; i += 1) {
      bigSeries.push({
        id: 'sr_' + i,
        type: 'series',
        title: 'Series ' + i,
        cast: i === 1500 ? 'MONA ZAKI, Ahmed Helmy' : 'Other Actor ' + i,
        director: '',
        addedAt: i,
      });
    }

    const found = await findLocalCatalogItemsByPersonAsync(bigSeries, 'mona zaki', () => false);
    expect(found.map((s) => s.id)).toEqual(['sr_1500']);

    const bigMovies = [
      { id: 'mv_1', type: 'movies', title: 'AR | الصندوق الاسود (2020) HD', addedAt: 100 },
      { id: 'mv_2', type: 'movies', title: 'EN | Random Movie', addedAt: 90 },
    ];
    const crossMatched = await matchFilmographyTitlesToCatalogAsync(
      bigMovies,
      ['الصندوق الأسود'],
      {},
      () => false
    );
    expect(crossMatched.map((m) => m.id)).toEqual(['mv_1']);
  });
});
