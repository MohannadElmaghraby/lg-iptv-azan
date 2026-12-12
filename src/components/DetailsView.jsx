import React, { useEffect, useState, useMemo, useRef, useCallback } from 'react';
import { fetchXtreamVodInfo, fetchXtreamSeriesEpisodes } from '../utils/xtreamClient.js';
import { fetchCastPhotos, getCachedPersonPhoto } from '../utils/castPhotos.js';
import {
  rememberMovieCredits,
  findLocalCatalogItemsByPersonAsync,
  matchFilmographyTitlesToCatalogAsync,
  fetchPersonFilmographyTitles,
} from '../utils/castFilmography.js';
import {
  formatPlaybackTime,
  findWatchProgressForItem,
  findWatchHistoryForItem,
  isResumableProgress,
  isContinueWatchingEntry,
  resolveContinueWatchingSeason,
} from '../utils/watchProgress.js';
import AppIcon from './AppIcon.jsx';
import LoadingSpinner from './LoadingSpinner.jsx';
import MediaCard from './MediaCard.jsx';

function extractM3uSeriesBase(title) {
  if (!title) return '';
  const stripped = String(title)
    .replace(/\bS\d{1,2}\s*E\d{1,3}\b.*$/i, '')
    .replace(/\b(?:Season|Ep|Episode)\s*\d+.*$/i, '')
    .replace(/[-–:|]\s*$/, '')
    .trim();
  return stripped.length >= 3 ? stripped : '';
}

function parseSeasonEpisode(title) {
  if (!title) return { season: 1, episode: 1 };
  const m = String(title).match(/\bS(\d{1,2})\s*E(\d{1,3})\b/i);
  if (m) {
    return { season: Number(m[1]) || 1, episode: Number(m[2]) || 1 };
  }
  const epM = String(title).match(/\b(?:Ep|Episode)\s*(\d{1,3})\b/i);
  if (epM) {
    return { season: 1, episode: Number(epM[1]) || 1 };
  }
  return { season: 1, episode: 1 };
}

function formatStarRating(raw) {
  const num = Number(raw);
  if (!isFinite(num) || num <= 0) return null;
  const outOfTen = num <= 5 ? num * 2 : num;
  const filled = Math.max(1, Math.min(5, Math.round(outOfTen / 2)));
  return {
    score: outOfTen.toFixed(1),
    stars: '★'.repeat(filled) + '☆'.repeat(5 - filled),
  };
}

function parseNamesList(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map(function (n) { return String(n || '').trim(); }).filter(Boolean);
  }
  return String(raw)
    .split(/[,،\n]+/)
    .map(function (n) { return n.trim(); })
    .filter(Boolean);
}

function getInitials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function CastAvatar({ name, photoUrl, isDirector }) {
  const [imgErr, setImgErr] = useState(false);
  const src = (!imgErr && photoUrl) || '';

  return (
    <div className={'details-cast-avatar' + (isDirector ? ' director' : '')}>
      {src ? (
        <img
          src={src}
          alt={name}
          className="details-cast-photo"
          loading="lazy"
          onError={function () { setImgErr(true); }}
        />
      ) : (
        <span>{getInitials(name)}</span>
      )}
    </div>
  );
}

function EpisodePreviewThumb({ ep, fallbackImg }) {
  const [thumbErr, setThumbErr] = useState(false);
  const src = (!thumbErr && (ep.thumbnail || fallbackImg)) || '';

  return (
    <div className="details-ep-thumb">
      {src ? (
        <img
          src={src}
          alt={ep.title || ('Episode ' + ep.episode)}
          className="details-ep-thumb-img"
          loading="lazy"
          onError={function () { setThumbErr(true); }}
        />
      ) : (
        <div className="details-ep-thumb-fallback">
          <AppIcon name="series" size={44} color="#38bdf8" />
        </div>
      )}
      <div className="details-ep-play-badge">
        <span className="details-ep-num-pill">E{ep.episode}</span>
        <span className="details-ep-play-circle" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24">
            <polygon points="6,4 20,12 6,20" fill="#ffffff" />
          </svg>
        </span>
      </div>
    </div>
  );
}

const INITIAL_FILM_CARDS = 25;
const FILM_CARDS_BATCH = 20;

const DetailsView = React.memo(function DetailsView({
  item,
  xtreamCreds,
  allSeriesItems,
  allMoviesItems,
  watchProgress,
  watchHistory,
  favorites,
  isFavorite,
  selectedPerson,
  onSelectPerson,
  onClosePerson,
  onOpenRelatedItem,
  onToggleFavorite,
  onPlayDirect,
  onSelectEpisode,
  onResetProgress,
  onRemoveContinue,
  onBack,
}) {
  const isSeries = Boolean(item && item.type === 'series');
  const isXtreamSeries = Boolean(isSeries && item.isSeriesContainer && item.seriesId && xtreamCreds);
  const isXtreamMovie = Boolean(item && item.type === 'movies' && item.streamId && xtreamCreds);
  const needsM3uScan = Boolean(isSeries && !isXtreamSeries && item);

  const [loading, setLoading] = useState(function () {
    return isXtreamSeries || isXtreamMovie;
  });
  const [m3uReadyId, setM3uReadyId] = useState(null);
  const [error, setError] = useState('');
  const [remoteInfo, setRemoteInfo] = useState(null);
  const [episodesBySeason, setEpisodesBySeason] = useState({});
  const [manualSeason, setManualSeason] = useState(null);
  const [activeDetailTab, setActiveDetailTab] = useState(isSeries ? 'episodes' : 'cast'); // 'episodes' | 'cast'
  const [posterErr, setPosterErr] = useState(false);
  const [backdropErr, setBackdropErr] = useState(false);
  const [localPersonMatches, setLocalPersonMatches] = useState([]);
  const [localReadyKey, setLocalReadyKey] = useState('');
  const [remoteFilmographyMatches, setRemoteFilmographyMatches] = useState([]);
  const [loadingFilmography, setLoadingFilmography] = useState(false);
  const [visibleFilmCount, setVisibleFilmCount] = useState(INITIAL_FILM_CARDS);

  const primaryPlayBtnRef = useRef(null);
  const pendingAutoPlayRef = useRef(false);
  const userMovedFocusRef = useRef(false);
  const filmBufferTimerRef = useRef(null);
  const filmFocusedKeyRef = useRef('');

  const m3uPreparing = Boolean(needsM3uScan && m3uReadyId !== (item && item.id));
  const isLoadingDetails = loading || m3uPreparing;

  // Always focus the primary Play / Resume button by default when opening a Series or Movie (unless returning to an open Cast Filmography overlay)
  useEffect(function () {
    if (selectedPerson) return undefined;
    userMovedFocusRef.current = false;
    pendingAutoPlayRef.current = false;
    const focusPrimary = function () {
      if (userMovedFocusRef.current || selectedPerson) return;
      if (primaryPlayBtnRef.current) {
        try { primaryPlayBtnRef.current.focus(); } catch (e) { /* ignore */ }
      }
    };
    focusPrimary();
    const t = setTimeout(focusPrimary, 40);
    return function () { clearTimeout(t); };
  }, [item && item.id]);

  // Ensure primary Play / Resume button keeps default focus once episodes finish loading (unless user already navigated elsewhere)
  useEffect(function () {
    if (!isLoadingDetails && !selectedPerson && !userMovedFocusRef.current && primaryPlayBtnRef.current) {
      const root = document.querySelector('[data-modal-scope="details-page"]');
      const active = document.activeElement;
      if (!active || active === document.body || !root || !root.contains(active) || active === primaryPlayBtnRef.current) {
        try { primaryPlayBtnRef.current.focus(); } catch (e) { /* ignore */ }
      }
    }
  }, [isLoadingDetails, selectedPerson]);

  // Fetch rich metadata (Plot, Cast, Director, Genre, Release Date, Duration, Seasons/Episodes)
  useEffect(function () {
    let active = true;
    let rafId = null;
    let timerId = null;
    setError('');
    setRemoteInfo(null);
    setEpisodesBySeason({});
    setManualSeason(null);
    setPosterErr(false);
    setBackdropErr(false);
    setActiveDetailTab(selectedPerson ? 'cast' : (isSeries ? 'episodes' : 'cast'));

    if (!item) {
      setLoading(false);
      return undefined;
    }

    if (isXtreamSeries) {
      setLoading(true);
      fetchXtreamSeriesEpisodes(xtreamCreds, item.seriesId)
        .then(function (res) {
          if (!active) return;
          setRemoteInfo(res.info || {});
          setEpisodesBySeason(res.episodesBySeason || {});
        })
        .catch(function (err) {
          if (active) setError(err.message || 'Unable to load series details from server.');
        })
        .finally(function () {
          if (active) setLoading(false);
        });
    } else if (isXtreamMovie) {
      setLoading(true);
      fetchXtreamVodInfo(xtreamCreds, item.streamId)
        .then(function (res) {
          if (!active) return;
          const infoObj = (res && res.info) || {};
          setRemoteInfo(infoObj);
          rememberMovieCredits(item, infoObj);
        })
        .catch(function () {
          // Gracefully fall back to catalog metadata
        })
        .finally(function () {
          if (active) setLoading(false);
        });
    } else if (needsM3uScan) {
      setLoading(false);
      rafId = window.requestAnimationFrame(function () {
        timerId = setTimeout(function () {
          if (active) setM3uReadyId(item.id);
        }, 20);
      });
    } else {
      setLoading(false);
    }

    return function () {
      active = false;
      if (rafId) window.cancelAnimationFrame(rafId);
      if (timerId) clearTimeout(timerId);
    };
  }, [item, isSeries, isXtreamSeries, isXtreamMovie, needsM3uScan, xtreamCreds]);

  // For M3U series (non-Xtream containers), automatically group sibling episodes into seasons
  const m3uSeasons = useMemo(function () {
    if (!isSeries || isXtreamSeries || !item || m3uPreparing) return {};
    const base = extractM3uSeriesBase(item.title);
    const map = {};
    if (base && Array.isArray(allSeriesItems) && allSeriesItems.length > 0) {
      const lowerBase = base.toLowerCase();
      for (let i = 0; i < allSeriesItems.length; i += 1) {
        const cand = allSeriesItems[i];
        if (!cand || !cand.title) continue;
        if (extractM3uSeriesBase(cand.title).toLowerCase() === lowerBase) {
          const se = parseSeasonEpisode(cand.title);
          const sKey = String(se.season);
          if (!map[sKey]) map[sKey] = [];
          map[sKey].push(Object.assign({}, cand, { season: se.season, episode: se.episode }));
        }
      }
    }
    const keys = Object.keys(map);
    for (let k = 0; k < keys.length; k += 1) {
      map[keys[k]].sort(function (a, b) { return (a.episode || 0) - (b.episode || 0); });
    }
    if (keys.length === 0) {
      const se = parseSeasonEpisode(item.title);
      map[String(se.season)] = [Object.assign({}, item, { season: se.season, episode: se.episode })];
    }
    return map;
  }, [isSeries, isXtreamSeries, item, allSeriesItems, m3uPreparing]);

  const effectiveEpisodesBySeason = isXtreamSeries ? episodesBySeason : m3uSeasons;
  const seasonKeys = useMemo(function () {
    return Object.keys(effectiveEpisodesBySeason).sort(function (a, b) {
      return Number(a) - Number(b);
    });
  }, [effectiveEpisodesBySeason]);

  // Universal Resume / Continue Watching detection (works whether opened from Continue Watching, Categories, Search, or Favorites!)
  const savedProgress = useMemo(function () {
    if (!item || !Array.isArray(watchProgress)) return null;
    const opts = isSeries ? { includeSeriesStatus: true } : undefined;
    const direct = findWatchProgressForItem(watchProgress, item, opts);
    if (direct && (isSeries ? isContinueWatchingEntry(direct) : isResumableProgress(direct))) {
      return direct;
    }

    if (isSeries) {
      let best = null;
      for (let s = 0; s < seasonKeys.length; s += 1) {
        const eps = effectiveEpisodesBySeason[seasonKeys[s]] || [];
        for (let e = 0; e < eps.length; e += 1) {
          const found = findWatchProgressForItem(watchProgress, eps[e], { includeSeriesStatus: true });
          if (found && isContinueWatchingEntry(found)) {
            if (!best || (found.updatedAt || 0) > (best.updatedAt || 0)) {
              best = found;
            }
          }
        }
      }
      return best;
    }
    return null;
  }, [item, watchProgress, isSeries, seasonKeys, effectiveEpisodesBySeason]);

  const defaultSeasonKey = useMemo(function () {
    return resolveContinueWatchingSeason(seasonKeys, effectiveEpisodesBySeason, savedProgress);
  }, [seasonKeys, effectiveEpisodesBySeason, savedProgress]);

  const isValidManualSeason = Boolean(
    manualSeason &&
    item &&
    manualSeason.itemId === item.id &&
    effectiveEpisodesBySeason[manualSeason.season]
  );

  const activeSeason = isValidManualSeason
    ? manualSeason.season
    : (defaultSeasonKey || seasonKeys[0] || '1');

  const activeEpisodes = effectiveEpisodesBySeason[activeSeason] || [];

  const info = remoteInfo || {};
  const castNames = useMemo(function () {
    return parseNamesList(info.cast || (item && item.cast));
  }, [info.cast, item]);

  const directorNames = useMemo(function () {
    return parseNamesList(info.director || (item && item.director));
  }, [info.director, item]);

  const [castPhotoMap, setCastPhotoMap] = useState({});

  useEffect(function () {
    if (activeDetailTab !== 'cast') return undefined;
    const allPeople = directorNames.concat(castNames);
    if (allPeople.length === 0) return undefined;

    let cancelled = false;
    // Hydrate any cached portraits immediately
    const initial = {};
    for (let i = 0; i < allPeople.length; i += 1) {
      const cached = getCachedPersonPhoto(allPeople[i]);
      if (cached) initial[allPeople[i]] = cached;
    }
    setCastPhotoMap(initial);

    fetchCastPhotos(
      allPeople,
      function (personName, photoUrl) {
        if (!cancelled && photoUrl) {
          setCastPhotoMap(function (prev) {
            if (prev[personName] === photoUrl) return prev;
            return Object.assign({}, prev, { [personName]: photoUrl });
          });
        }
      },
      function () { return cancelled; }
    );

    return function () { cancelled = true; };
  }, [activeDetailTab, directorNames, castNames]);

  // Target catalog for Cast clicks: Series when viewing a Series, Movies when viewing a Movie
  const targetPool = isSeries ? (allSeriesItems || []) : (allMoviesItems || []);
  const selectedPersonName = (selectedPerson && selectedPerson.name) || '';
  const filmKey = selectedPersonName ? (selectedPersonName + ':' + (isSeries ? 's' : 'm') + ':' + (item ? item.id : '')) : '';
  const isLocalFilmLoading = Boolean(selectedPersonName && localReadyKey !== filmKey);

  // Non-blocking chunked local scan + background Wikidata cross-match so clicking an actress
  // paints the Loading Spinner immediately on frame 1 and NEVER freezes the TV!
  useEffect(function () {
    if (!selectedPersonName) {
      setLocalPersonMatches([]);
      setLocalReadyKey('');
      setRemoteFilmographyMatches([]);
      setLoadingFilmography(false);
      setVisibleFilmCount(INITIAL_FILM_CARDS);
      filmFocusedKeyRef.current = '';
      return undefined;
    }

    let cancelled = false;
    setLocalPersonMatches([]);
    setRemoteFilmographyMatches([]);
    setLoadingFilmography(true);
    setVisibleFilmCount(INITIAL_FILM_CARDS);

    findLocalCatalogItemsByPersonAsync(targetPool, selectedPersonName, function () { return cancelled; })
      .then(function (found) {
        if (cancelled) return;
        let localList = found;
        if (item && item.id) {
          const hasCurrent = found.some(function (f) { return f.id === item.id; });
          if (!hasCurrent) {
            localList = [item].concat(found);
          }
        }
        setLocalPersonMatches(localList);
        setLocalReadyKey(filmKey);

        // Background online filmography lookup (cross-matched in non-blocking chunks)
        const existingMap = Object.create(null);
        for (let i = 0; i < localList.length; i += 1) {
          existingMap[localList[i].id] = true;
        }
        return fetchPersonFilmographyTitles(selectedPersonName, isSeries ? 'series' : 'movies')
          .then(function (titles) {
            if (cancelled || !titles || titles.length === 0) return [];
            return matchFilmographyTitlesToCatalogAsync(targetPool, titles, existingMap, function () { return cancelled; });
          })
          .then(function (extra) {
            if (!cancelled && extra && extra.length > 0) {
              setRemoteFilmographyMatches(extra);
            }
          });
      })
      .catch(function () {
        if (!cancelled) setLocalReadyKey(filmKey);
      })
      .finally(function () {
        if (!cancelled) setLoadingFilmography(false);
      });

    return function () { cancelled = true; };
  }, [filmKey, selectedPersonName, isSeries, targetPool, item]);

  const personMatchedItems = useMemo(function () {
    if (!selectedPersonName || isLocalFilmLoading) return [];
    if (remoteFilmographyMatches.length === 0) return localPersonMatches;
    const seen = Object.create(null);
    const merged = [];
    for (let i = 0; i < localPersonMatches.length; i += 1) {
      const m = localPersonMatches[i];
      if (m && m.id && !seen[m.id]) {
        seen[m.id] = true;
        merged.push(m);
      }
    }
    for (let j = 0; j < remoteFilmographyMatches.length; j += 1) {
      const r = remoteFilmographyMatches[j];
      if (r && r.id && !seen[r.id]) {
        seen[r.id] = true;
        merged.push(r);
      }
    }
    return merged;
  }, [selectedPersonName, isLocalFilmLoading, localPersonMatches, remoteFilmographyMatches]);

  // Auto-focus first matching poster card once local scan finishes
  useEffect(function () {
    if (!selectedPersonName || isLocalFilmLoading) return undefined;
    if (filmFocusedKeyRef.current === filmKey) return undefined;
    filmFocusedKeyRef.current = filmKey;
    const t = setTimeout(function () {
      const scope = document.querySelector('[data-modal-scope="cast-filmography"]');
      if (!scope) return;
      const firstCard = scope.querySelector('.smarters-poster-card, .media-card') || scope.querySelector('[data-focusable="true"]');
      if (firstCard) {
        try { firstCard.focus(); } catch (e) { /* ignore */ }
      }
    }, 20);
    return function () { clearTimeout(t); };
  }, [selectedPersonName, isLocalFilmLoading, filmKey, personMatchedItems.length]);

  const favIdMap = useMemo(function () {
    const map = Object.create(null);
    const list = favorites || [];
    for (let i = 0; i < list.length; i += 1) {
      if (list[i] && list[i].id) map[list[i].id] = true;
    }
    return map;
  }, [favorites]);

  const visiblePersonSlice = useMemo(function () {
    if (personMatchedItems.length <= visibleFilmCount) return personMatchedItems;
    return personMatchedItems.slice(0, visibleFilmCount);
  }, [personMatchedItems, visibleFilmCount]);

  // Pre-build stable card view-models so React.memo on MediaCard skips unchanged cards completely during D-pad navigation!
  const preparedPersonCards = useMemo(function () {
    return visiblePersonSlice.map(function (matched) {
      const savedProg = findWatchProgressForItem(watchProgress, matched);
      const hist = !isSeries ? findWatchHistoryForItem(watchHistory, matched) : null;
      const isDone = Boolean(hist && (hist.completed || hist.percent >= 100));
      const cardItem = (hist && hist.percent > 0)
        ? Object.assign({}, matched, {
            currentTime: !isDone && savedProg ? savedProg.currentTime : (!isDone && hist.currentTime >= 5 ? hist.currentTime : 0),
            duration: (savedProg && savedProg.duration) || hist.duration || matched.duration,
            progressPercent: isDone ? 100 : hist.percent,
            isWatchedComplete: isDone,
          })
        : savedProg
          ? Object.assign({}, matched, {
              currentTime: savedProg.currentTime,
              duration: savedProg.duration,
              progressPercent: savedProg.progressPercent,
            })
          : matched;
      return {
        id: matched.id,
        cardItem,
        showProgress: Boolean((hist && hist.percent > 0) || savedProg),
      };
    });
  }, [visiblePersonSlice, watchProgress, watchHistory, isSeries]);

  const scheduleLoadMoreFilmCards = useCallback(function () {
    if (filmBufferTimerRef.current) return;
    filmBufferTimerRef.current = setTimeout(function () {
      filmBufferTimerRef.current = null;
      setVisibleFilmCount(function (prev) {
        if (prev >= personMatchedItems.length) return prev;
        return Math.min(personMatchedItems.length, prev + FILM_CARDS_BATCH);
      });
    }, 65);
  }, [personMatchedItems.length]);

  useEffect(function () {
    return function () {
      if (filmBufferTimerRef.current) clearTimeout(filmBufferTimerRef.current);
    };
  }, []);

  const handleFilmScroll = useCallback(function (e) {
    const el = e.currentTarget;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 520) {
      scheduleLoadMoreFilmCards();
    }
  }, [scheduleLoadMoreFilmCards]);

  const handleFilmFocusCapture = useCallback(function (e) {
    const target = e.target;
    if (!target || !target.getAttribute) return;
    const rawIdx = target.getAttribute('data-card-idx');
    if (rawIdx === null) return;
    if (Number(rawIdx) >= visiblePersonSlice.length - 10 && visiblePersonSlice.length < personMatchedItems.length) {
      scheduleLoadMoreFilmCards();
    }
  }, [visiblePersonSlice.length, personMatchedItems.length, scheduleLoadMoreFilmCards]);

  if (!item) return null;

  const displayTitle = info.title || item.title;
  const posterUrl = (!posterErr && (info.poster || item.logo)) || '';
  const backdropUrl = (!backdropErr && (info.backdrop || info.poster || item.backdrop || item.logo)) || '';
  const plot = info.plot || item.plot || '';
  const genre = info.genre || item.genre || item.group || '';
  const releaseDate = info.releaseDate || item.releaseDate || '';
  const duration = info.duration || item.duration || '';
  const ratingObj = formatStarRating(info.rating || item.rating);

  const firstEpisode = seasonKeys.length > 0 && effectiveEpisodesBySeason[seasonKeys[0]]
    ? effectiveEpisodesBySeason[seasonKeys[0]][0]
    : null;

  const buildPlayableEpisode = function (ep) {
    return Object.assign({}, ep, {
      seriesId: item.seriesId || ep.seriesId,
      seriesTitle: displayTitle,
      logo: posterUrl || item.logo || ep.thumbnail,
      group: item.group || displayTitle,
      title: isXtreamSeries
        ? (displayTitle + ' - S' + ep.season + 'E' + ep.episode + (ep.title ? ' • ' + ep.title : ''))
        : ep.title,
    });
  };

  // Ordered full-series episode queue across all seasons for Prev Episode / Next Episode in VideoPlayer
  const allPlayableEpisodes = [];
  if (isSeries) {
    for (let s = 0; s < seasonKeys.length; s += 1) {
      const eps = effectiveEpisodesBySeason[seasonKeys[s]] || [];
      for (let e = 0; e < eps.length; e += 1) {
        allPlayableEpisodes.push(buildPlayableEpisode(eps[e]));
      }
    }
  }

  const hasResumableSaved = Boolean(savedProgress && isResumableProgress(savedProgress));

  // If the user finished the last episode previously, check whether a newer weekly episode is now available!
  let nextAfterCompleted = null;
  if (isSeries && savedProgress && savedProgress.isEpisodeComplete && allPlayableEpisodes.length > 0) {
    let matchedIdx = -1;
    for (let i = 0; i < allPlayableEpisodes.length; i += 1) {
      const ep = allPlayableEpisodes[i];
      if (
        (ep.id && savedProgress.id && ep.id === savedProgress.id) ||
        (ep.url && savedProgress.url && ep.url === savedProgress.url) ||
        (ep.season && ep.episode && savedProgress.season && savedProgress.episode &&
          Number(ep.season) === Number(savedProgress.season) &&
          Number(ep.episode) === Number(savedProgress.episode))
      ) {
        matchedIdx = i;
        break;
      }
    }
    if (matchedIdx >= 0 && matchedIdx < allPlayableEpisodes.length - 1) {
      nextAfterCompleted = allPlayableEpisodes[matchedIdx + 1];
    }
  }

  const handlePrimaryPlay = function () {
    const queue = isSeries ? allPlayableEpisodes : [];
    if (nextAfterCompleted) {
      pendingAutoPlayRef.current = false;
      onPlayDirect(nextAfterCompleted, 0, queue);
      return;
    }
    if (savedProgress && (savedProgress.isUpNext || savedProgress.isEpisodeComplete)) {
      pendingAutoPlayRef.current = false;
      onPlayDirect(
        Object.assign({}, item, savedProgress, {
          url: savedProgress.url || item.url,
          logo: posterUrl || item.logo || savedProgress.logo,
          currentTime: 0,
          progressPercent: 0,
        }),
        0,
        queue
      );
      return;
    }
    if (hasResumableSaved) {
      pendingAutoPlayRef.current = false;
      onPlayDirect(
        Object.assign({}, item, savedProgress, {
          url: savedProgress.url || item.url,
          logo: posterUrl || item.logo || savedProgress.logo,
        }),
        savedProgress.currentTime || 0,
        queue
      );
      return;
    }
    if (isSeries) {
      if (firstEpisode) {
        pendingAutoPlayRef.current = false;
        onPlayDirect(buildPlayableEpisode(firstEpisode), 0, queue);
      } else if (isLoadingDetails) {
        pendingAutoPlayRef.current = true;
      } else if (item.url) {
        onPlayDirect(item, 0, queue);
      }
    } else {
      onPlayDirect(item, 0, []);
    }
  };

  // If the user pressed OK on the Play button while episodes were still loading, launch Episode 1 immediately once loaded
  useEffect(function () {
    if (pendingAutoPlayRef.current && !isLoadingDetails && isSeries && firstEpisode) {
      pendingAutoPlayRef.current = false;
      onPlayDirect(buildPlayableEpisode(firstEpisode), 0, allPlayableEpisodes);
    }
  }, [isLoadingDetails, isSeries, firstEpisode]);

  const handleStartOver = function () {
    const queue = isSeries ? allPlayableEpisodes : [];
    const targetToReset = savedProgress || item;
    if (onResetProgress && targetToReset) {
      onResetProgress(targetToReset);
    }
    if (savedProgress && savedProgress.url) {
      onPlayDirect(
        Object.assign({}, item, savedProgress, {
          url: savedProgress.url,
          logo: posterUrl || item.logo || savedProgress.logo,
          currentTime: 0,
          progressPercent: 0,
        }),
        0,
        queue
      );
      return;
    }
    if (isSeries && firstEpisode) {
      onPlayDirect(buildPlayableEpisode(firstEpisode), 0, queue);
    } else if (item.url) {
      onPlayDirect(item, 0, queue);
    }
  };

  const primaryBtnLabel = nextAfterCompleted
    ? '▶ Play Next: S' + nextAfterCompleted.season + ' E' + nextAfterCompleted.episode
    : (savedProgress && savedProgress.isUpNext)
      ? (savedProgress.season && savedProgress.episode
          ? '▶ Play S' + savedProgress.season + ' E' + savedProgress.episode
          : '▶ Play Next Episode')
      : (savedProgress && savedProgress.isEpisodeComplete)
        ? (savedProgress.season && savedProgress.episode
            ? '▶ Replay S' + savedProgress.season + ' E' + savedProgress.episode
            : '▶ Replay Episode')
        : hasResumableSaved
          ? (isSeries && savedProgress.season && savedProgress.episode
              ? '▶ Resume S' + savedProgress.season + ' E' + savedProgress.episode + ' (' + formatPlaybackTime(savedProgress.currentTime) + ')'
              : '▶ Resume (' + formatPlaybackTime(savedProgress.currentTime) + ')')
          : (isSeries
              ? (firstEpisode ? '▶ Play S' + firstEpisode.season + ' E' + firstEpisode.episode : '▶ Play Series')
              : '▶ Watch Movie');

  const totalCastCount = directorNames.length + castNames.length;
  const movieHist = !isSeries ? findWatchHistoryForItem(watchHistory, item) : null;
  const movieWatchedPct = !isSeries
    ? (movieHist && movieHist.percent > 0
        ? movieHist.percent
        : (savedProgress && savedProgress.progressPercent > 0 ? savedProgress.progressPercent : 0))
    : 0;
  const movieIsCompleted = Boolean(!isSeries && ((movieHist && movieHist.completed) || movieWatchedPct >= 100));

  return (
    <div
      className="details-page"
      data-modal-scope="details-page"
      onFocusCapture={function (e) {
        if (primaryPlayBtnRef.current && e.target !== primaryPlayBtnRef.current) {
          userMovedFocusRef.current = true;
        }
      }}
    >
      {/* Subtle Fullscreen Backdrop (paused while Cast Filmography overlay is open to keep LG webOS GPU fast) */}
      {backdropUrl && !selectedPerson && (
        <img
          src={backdropUrl}
          alt=""
          aria-hidden="true"
          className="details-backdrop-img"
          onError={function () { setBackdropErr(true); }}
        />
      )}
      {!selectedPerson && <div className="details-backdrop-scrim" />}

      <div className="details-scroll" style={selectedPerson ? { display: 'none' } : undefined}>
        {/* Top Navigation Bar */}
        <div className="details-topbar">
          <div style={{ display: 'flex', alignItems: 'center' }}>
            <button
              type="button"
              data-focusable="true"
              className="smarters-icon-btn"
              style={{ marginRight: 16 }}
              onClick={onBack}
              aria-label="Back"
            >
              ←
            </button>
            <span className="details-type-badge">
              {isSeries ? 'SERIES' : 'MOVIE'}
            </span>
            <span className="details-cat-crumb" dir="auto">
              {item.group || (isSeries ? 'Series' : 'Movies')}
            </span>
          </div>

          <button
            type="button"
            data-focusable="true"
            className={'smarters-osd-pill' + (isFavorite ? ' active' : '')}
            onClick={function () { onToggleFavorite(item); }}
          >
            {isFavorite ? '★ In Favorites' : '☆ Add to Favorites'}
          </button>
        </div>

        {/* Hero Poster + Metadata & Actions */}
        <div className="details-hero">
          <div className="details-poster-box">
            {posterUrl ? (
              <img
                src={posterUrl}
                alt={displayTitle}
                className="details-poster-img"
                onError={function () { setPosterErr(true); }}
              />
            ) : (
              <div className="details-poster-fallback">
                <AppIcon name={isSeries ? 'series' : 'movies'} size={78} color="#22d3ee" />
              </div>
            )}
            {ratingObj && (
              <div className="details-poster-rating">★ {ratingObj.score}</div>
            )}
            {movieWatchedPct > 0 && (
              <div className="details-poster-progress" data-watched-pct={movieWatchedPct}>
                <div
                  className="details-poster-progress-fill"
                  style={{ width: Math.min(100, movieWatchedPct) + '%' }}
                />
              </div>
            )}
          </div>

          <div className="details-info-col">
            <h1 className="details-title" dir="auto">{displayTitle}</h1>

            {/* Meta Chips Row */}
            <div className="details-meta-row">
              {ratingObj && (
                <span className="details-meta-pill rating">
                  <span style={{ color: '#facc15', marginRight: 6 }}>{ratingObj.stars}</span>
                  <span>{ratingObj.score} / 10</span>
                </span>
              )}
              {!isSeries && movieWatchedPct > 0 && (
                <span className="details-meta-pill watched">
                  {movieIsCompleted ? '✓ Watched • 100%' : (movieWatchedPct + '% Watched')}
                </span>
              )}
              {releaseDate && (
                <span className="details-meta-pill">{releaseDate}</span>
              )}
              {duration && (
                <span className="details-meta-pill">{duration}</span>
              )}
              {genre && (
                <span className="details-meta-pill accent" dir="auto">{genre}</span>
              )}
              {isSeries && seasonKeys.length > 0 && (
                <span className="details-meta-pill">
                  {seasonKeys.length} {seasonKeys.length === 1 ? 'Season' : 'Seasons'}
                </span>
              )}
            </div>

            {/* Plot Synopsis */}
            <p className="details-plot" dir="auto">
              {plot || (loading
                ? 'Loading description, director, and cast details...'
                : 'Press Watch Now to begin streaming on your LG OLED TV.')}
            </p>

            {/* Quick Director Preview */}
            {directorNames.length > 0 && (
              <div className="details-credits">
                <div className="details-credit-row">
                  <span className="details-credit-label">Director:</span>
                  <span className="details-credit-value" dir="auto">{directorNames.join(', ')}</span>
                </div>
              </div>
            )}

            {/* Action Buttons */}
            <div className="details-actions">
              <button
                ref={primaryPlayBtnRef}
                type="button"
                data-focusable="true"
                className="details-btn-primary"
                onClick={handlePrimaryPlay}
              >
                {primaryBtnLabel}
              </button>

              {hasResumableSaved && (
                <button
                  type="button"
                  data-focusable="true"
                  className="details-btn-secondary"
                  onClick={handleStartOver}
                >
                  ↺ Start Over
                </button>
              )}

              {savedProgress && onRemoveContinue && (
                <button
                  type="button"
                  data-focusable="true"
                  className="details-btn-secondary details-btn-danger"
                  onClick={function () {
                    onRemoveContinue(savedProgress);
                    if (primaryPlayBtnRef.current) {
                      try { primaryPlayBtnRef.current.focus(); } catch (e) { /* ignore */ }
                    }
                  }}
                >
                  ✕ Remove Continue
                </button>
              )}

              <button
                type="button"
                data-focusable="true"
                className="details-btn-secondary"
                onClick={function () { onToggleFavorite(item); }}
              >
                {isFavorite ? '★ Favorited' : '☆ Favorite'}
              </button>

              <button
                type="button"
                data-focusable="true"
                className="details-btn-secondary"
                onClick={onBack}
              >
                ← Back
              </button>
            </div>
          </div>
        </div>

        {/* Loading Spinner for Remote Metadata / Series Episodes */}
        {isLoadingDetails && (
          <div style={{ marginTop: 18 }}>
            <LoadingSpinner
              size={56}
              label={isSeries ? 'Loading Seasons & Episodes...' : 'Loading Movie Details...'}
              sublabel="Fetching cast, synopsis, and streams from your IPTV server"
            />
          </div>
        )}

        {error && (
          <div className="panel" style={{ borderColor: 'rgba(239, 68, 68, 0.5)', color: '#fca5a5', marginTop: 18 }}>
            {error}
          </div>
        )}

        {/* Bottom Tabbed Section: Seasons [next right: Cast & Crew], then Episodes for the clicked season */}
        {!isLoadingDetails && (isSeries || totalCastCount > 0) && (
          <div className="details-seasons-section">
            <div className="details-seasons-header">
              {/* Season Selector Tabs directly on top of Episodes */}
              {isSeries && seasonKeys.length > 0 && (
                <div className="details-season-tabs">
                  {seasonKeys.map(function (sKey) {
                    const epCount = (effectiveEpisodesBySeason[sKey] || []).length;
                    const isSeasonActive = activeDetailTab === 'episodes' && activeSeason === sKey;
                    return (
                      <button
                        key={sKey}
                        type="button"
                        data-focusable="true"
                        className={'details-season-tab' + (isSeasonActive ? ' active' : '')}
                        onClick={function () {
                          setManualSeason({ itemId: item.id, season: sKey });
                          setActiveDetailTab('episodes');
                        }}
                      >
                        Season {sKey} ({epCount})
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Fallback Episodes tab only if a series has zero listed seasons */}
              {isSeries && seasonKeys.length === 0 && (
                <button
                  type="button"
                  data-focusable="true"
                  className={'details-main-tab' + (activeDetailTab === 'episodes' ? ' active' : '')}
                  onClick={function () { setActiveDetailTab('episodes'); }}
                >
                  Episodes (0)
                </button>
              )}

              {isSeries && (
                <div className="details-tabs-divider" aria-hidden="true" />
              )}

              {/* Cast & Crew tab right next to Seasons */}
              <button
                type="button"
                data-focusable="true"
                className={'details-main-tab details-cast-tab' + (activeDetailTab === 'cast' ? ' active' : '')}
                onClick={function () { setActiveDetailTab('cast'); }}
              >
                Cast &amp; Crew{totalCastCount > 0 ? (' (' + totalCastCount + ')') : ''}
              </button>
            </div>

            {/* Active Season Episodes Subheader + Single-Column Episodes List */}
            {isSeries && activeDetailTab === 'episodes' && (
              <div className="details-episodes-wrap">
                {seasonKeys.length > 0 && (
                  <div className="details-episodes-subheader">
                    <span className="details-episodes-sub-season">Season {activeSeason}</span>
                    <span className="details-episodes-sub-count">
                      • {activeEpisodes.length} {activeEpisodes.length === 1 ? 'Episode' : 'Episodes'}
                    </span>
                  </div>
                )}
                <div className="details-episodes-list">
                  {activeEpisodes.length === 0 ? (
                    <div className="panel" style={{ color: '#94a3b8' }}>
                      No episodes listed for Season {activeSeason}.
                    </div>
                  ) : (
                  activeEpisodes.map(function (ep) {
                    const epProg = findWatchProgressForItem(watchProgress, ep);
                    const epHist = findWatchHistoryForItem(watchHistory, ep);
                    const resumable = Boolean(epProg && isResumableProgress(epProg));
                    const watchedPct = epHist && epHist.percent > 0
                      ? epHist.percent
                      : (resumable && epProg && epProg.progressPercent > 0 ? epProg.progressPercent : 0);
                    const isCompleted = Boolean((epHist && epHist.completed) || watchedPct >= 100);
                    const upNextTarget = nextAfterCompleted || (savedProgress && savedProgress.isUpNext ? savedProgress : null);
                    const isUpNextEp = Boolean(
                      upNextTarget && (
                        (ep.id && upNextTarget.id && ep.id === upNextTarget.id) ||
                        (ep.url && upNextTarget.url && ep.url === upNextTarget.url) ||
                        (ep.season && ep.episode && upNextTarget.season && upNextTarget.episode &&
                          Number(ep.season) === Number(upNextTarget.season) &&
                          Number(ep.episode) === Number(upNextTarget.episode))
                      )
                    );
                    const playable = buildPlayableEpisode(ep);
                    return (
                      <button
                        key={ep.id}
                        type="button"
                        data-focusable="true"
                        className="details-episode-row"
                        onClick={function () {
                          if (onSelectEpisode) {
                            onSelectEpisode(playable, resumable ? epProg : null, allPlayableEpisodes);
                          } else {
                            onPlayDirect(playable, resumable ? (epProg.currentTime || 0) : 0, allPlayableEpisodes);
                          }
                        }}
                      >
                        <EpisodePreviewThumb ep={ep} fallbackImg={backdropUrl || posterUrl} />

                        <div className="details-ep-body">
                          <div className="details-ep-top">
                            <span className="details-ep-label">
                              Season {ep.season} • Episode {ep.episode}
                            </span>
                            {ep.duration && (
                              <span className="details-ep-dur">{ep.duration}</span>
                            )}
                          </div>

                          <div className="details-ep-title" dir="auto">{ep.title}</div>

                          {ep.plot && (
                            <div className="details-ep-plot" dir="auto">{ep.plot}</div>
                          )}

                          {isCompleted ? (
                            <div className="details-ep-watched">
                              ✓ Watched • 100%
                            </div>
                          ) : resumable ? (
                            <div className="details-ep-resume">
                              ▶ Resume at {formatPlaybackTime(epProg.currentTime)} • {watchedPct}%
                            </div>
                          ) : isUpNextEp ? (
                            <div className="details-ep-resume">
                              ▶ Up Next
                            </div>
                          ) : watchedPct > 0 ? (
                            <div className="details-ep-opened">
                              Opened • {watchedPct}%
                            </div>
                          ) : null}
                        </div>

                        {watchedPct > 0 && (
                          <div className="details-ep-progress" data-watched-pct={watchedPct}>
                            <div
                              className="details-ep-progress-fill"
                              style={{ width: Math.min(100, watchedPct) + '%' }}
                            />
                          </div>
                        )}
                      </button>
                    );
                  })
                )}
                </div>
              </div>
            )}

            {/* Cast & Crew Wrapping Grid with Large Portrait Cards (6 per row) */}
            {activeDetailTab === 'cast' && (
              <div>
                {totalCastCount === 0 ? (
                  <div className="panel" style={{ color: '#94a3b8', fontSize: 18 }}>
                    Cast information was not provided by your IPTV server for this title.
                  </div>
                ) : (
                  <div className="details-cast-grid" data-grid-nav="true">
                    {directorNames.map(function (name) {
                      return (
                        <div key={'dir_' + name} className="details-cast-wrap">
                          <button
                            type="button"
                            data-focusable="true"
                            data-grid-card="true"
                            data-cast-name={name}
                            className="details-cast-card"
                            onClick={function () {
                              if (onSelectPerson) {
                                onSelectPerson({
                                  name,
                                  role: 'Director',
                                  photoUrl: castPhotoMap[name] || getCachedPersonPhoto(name) || '',
                                });
                              }
                            }}
                          >
                            <CastAvatar name={name} photoUrl={castPhotoMap[name]} isDirector />
                            <div className="details-cast-info">
                              <div className="details-cast-role director">Director</div>
                              <div className="details-cast-name" dir="auto">{name}</div>
                              <div className="details-cast-hint">
                                {isSeries ? 'View Series →' : 'View Movies →'}
                              </div>
                            </div>
                          </button>
                        </div>
                      );
                    })}
                    {castNames.map(function (name) {
                      return (
                        <div key={'cast_' + name} className="details-cast-wrap">
                          <button
                            type="button"
                            data-focusable="true"
                            data-grid-card="true"
                            data-cast-name={name}
                            className="details-cast-card"
                            onClick={function () {
                              if (onSelectPerson) {
                                onSelectPerson({
                                  name,
                                  role: 'Cast',
                                  photoUrl: castPhotoMap[name] || getCachedPersonPhoto(name) || '',
                                });
                              }
                            }}
                          >
                            <CastAvatar name={name} photoUrl={castPhotoMap[name]} isDirector={false} />
                            <div className="details-cast-info">
                              <div className="details-cast-role">Cast</div>
                              <div className="details-cast-name" dir="auto">{name}</div>
                              <div className="details-cast-hint">
                                {isSeries ? 'View Series →' : 'View Movies →'}
                              </div>
                            </div>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Cast & Crew Filmography Overlay (Matching Movies if on Movie page, Matching Series if on Series page) */}
      {selectedPerson && (
        <div
          className="cast-film-overlay"
          data-modal-scope="cast-filmography"
          role="dialog"
          aria-modal="true"
          aria-label={selectedPerson.name + ' ' + (isSeries ? 'Series' : 'Movies')}
        >
          <div className="cast-film-header">
            <div className="cast-film-person">
              <button
                type="button"
                data-focusable="true"
                className="smarters-icon-btn"
                style={{ marginRight: 20 }}
                onClick={onClosePerson}
                aria-label="Back to Cast"
              >
                ←
              </button>
              <div className="cast-film-avatar">
                {selectedPerson.photoUrl ? (
                  <img src={selectedPerson.photoUrl} alt={selectedPerson.name} />
                ) : (
                  <span>{getInitials(selectedPerson.name)}</span>
                )}
              </div>
              <div style={{ minWidth: 0 }}>
                <h2 className="cast-film-name" dir="auto">{selectedPerson.name}</h2>
                <div className="cast-film-sub">
                  {isLocalFilmLoading ? (
                    (selectedPerson.role || 'Cast') + ' • Loading ' + (isSeries ? 'Series' : 'Movies') + '...'
                  ) : (
                    (selectedPerson.role || 'Cast') +
                    ' • ' +
                    personMatchedItems.length +
                    ' ' +
                    (isSeries ? 'Series' : (personMatchedItems.length === 1 ? 'Movie' : 'Movies')) +
                    ' in your library'
                  )}
                </div>
              </div>
            </div>

            {!isLocalFilmLoading && loadingFilmography && (
              <LoadingSpinner
                inline
                size={22}
                label={isSeries ? 'Searching more series...' : 'Searching more movies...'}
              />
            )}
          </div>

          <div
            className="cast-film-body"
            onScroll={handleFilmScroll}
            onFocusCapture={handleFilmFocusCapture}
          >
            {isLocalFilmLoading ? (
              <div style={{ paddingTop: 28 }}>
                <LoadingSpinner
                  size={62}
                  label={'Loading ' + selectedPerson.name + (isSeries ? ' Series...' : ' Movies...')}
                  sublabel="Scanning your IPTV library..."
                />
              </div>
            ) : preparedPersonCards.length === 0 ? (
              <div className="panel" style={{ color: '#94a3b8', fontSize: 20 }}>
                {loadingFilmography
                  ? 'Searching your library for matching ' + (isSeries ? 'series...' : 'movies...')
                  : 'No other matching ' + (isSeries ? 'series' : 'movies') + ' found for ' + selectedPerson.name + ' in your IPTV library.'}
              </div>
            ) : (
              <div className="smarters-poster-grid" data-grid-nav="true">
                {preparedPersonCards.map(function (entry, idx) {
                  return (
                    <MediaCard
                      key={entry.id}
                      item={entry.cardItem}
                      cardIdx={idx}
                      posterWall
                      isFavorite={Boolean(favIdMap[entry.id])}
                      showProgress={entry.showProgress}
                      onSelect={onOpenRelatedItem}
                      onToggleFavorite={onToggleFavorite}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
});

export default DetailsView;
