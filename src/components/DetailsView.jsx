import React, { useEffect, useState, useMemo } from 'react';
import { fetchXtreamVodInfo, fetchXtreamSeriesEpisodes } from '../utils/xtreamClient.js';
import {
  formatPlaybackTime,
  findWatchProgressForItem,
  isResumableProgress,
} from '../utils/watchProgress.js';
import AppIcon from './AppIcon.jsx';
import LoadingSpinner from './LoadingSpinner.jsx';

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

export default function DetailsView({
  item,
  xtreamCreds,
  allSeriesItems,
  watchProgress,
  isFavorite,
  onToggleFavorite,
  onPlayDirect,
  onSelectEpisode,
  onBack,
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [remoteInfo, setRemoteInfo] = useState(null);
  const [episodesBySeason, setEpisodesBySeason] = useState({});
  const [activeSeason, setActiveSeason] = useState('1');
  const [posterErr, setPosterErr] = useState(false);
  const [backdropErr, setBackdropErr] = useState(false);

  const isSeries = Boolean(item && item.type === 'series');
  const isXtreamSeries = Boolean(isSeries && item.isSeriesContainer && item.seriesId && xtreamCreds);
  const isXtreamMovie = Boolean(item && item.type === 'movies' && item.streamId && xtreamCreds);

  // Fetch rich metadata (Plot, Cast, Director, Genre, Release Date, Duration, Seasons/Episodes)
  useEffect(function () {
    let active = true;
    setError('');
    setRemoteInfo(null);
    setEpisodesBySeason({});
    setPosterErr(false);
    setBackdropErr(false);

    if (!item) return undefined;

    if (isXtreamSeries) {
      setLoading(true);
      fetchXtreamSeriesEpisodes(xtreamCreds, item.seriesId)
        .then(function (res) {
          if (!active) return;
          setRemoteInfo(res.info || {});
          setEpisodesBySeason(res.episodesBySeason || {});
          const seasons = Object.keys(res.episodesBySeason || {});
          if (seasons.length > 0) setActiveSeason(seasons[0]);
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
          setRemoteInfo(res.info || {});
        })
        .catch(function () {
          // Gracefully fall back to catalog metadata
        })
        .finally(function () {
          if (active) setLoading(false);
        });
    }

    return function () { active = false; };
  }, [item, isXtreamSeries, isXtreamMovie, xtreamCreds]);

  // For M3U series (non-Xtream containers), automatically group sibling episodes into seasons
  const m3uSeasons = useMemo(function () {
    if (!isSeries || isXtreamSeries || !item) return {};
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
  }, [isSeries, isXtreamSeries, item, allSeriesItems]);

  const effectiveEpisodesBySeason = isXtreamSeries ? episodesBySeason : m3uSeasons;
  const seasonKeys = useMemo(function () {
    return Object.keys(effectiveEpisodesBySeason).sort(function (a, b) {
      return Number(a) - Number(b);
    });
  }, [effectiveEpisodesBySeason]);

  useEffect(function () {
    if (seasonKeys.length > 0 && !effectiveEpisodesBySeason[activeSeason]) {
      setActiveSeason(seasonKeys[0]);
    }
  }, [seasonKeys, activeSeason, effectiveEpisodesBySeason]);

  const activeEpisodes = effectiveEpisodesBySeason[activeSeason] || [];

  // Universal Resume detection (works whether opened from Continue Watching, Categories, Search, or Favorites!)
  const savedProgress = useMemo(function () {
    if (!item || !Array.isArray(watchProgress)) return null;
    const direct = findWatchProgressForItem(watchProgress, item);
    if (direct && isResumableProgress(direct)) return direct;

    // For series, check if any episode in any season has saved progress
    if (isSeries) {
      let best = null;
      for (let s = 0; s < seasonKeys.length; s += 1) {
        const eps = effectiveEpisodesBySeason[seasonKeys[s]] || [];
        for (let e = 0; e < eps.length; e += 1) {
          const found = findWatchProgressForItem(watchProgress, eps[e]);
          if (found && isResumableProgress(found)) {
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

  if (!item) return null;

  const info = remoteInfo || {};
  const displayTitle = info.title || item.title;
  const posterUrl = (!posterErr && (info.poster || item.logo)) || '';
  const backdropUrl = (!backdropErr && (info.backdrop || info.poster || item.backdrop || item.logo)) || '';
  const plot = info.plot || item.plot || '';
  const cast = info.cast || item.cast || '';
  const director = info.director || item.director || '';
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
      logo: ep.thumbnail || posterUrl || item.logo,
      group: item.group || displayTitle,
      title: isXtreamSeries
        ? (displayTitle + ' - S' + ep.season + 'E' + ep.episode + (ep.title ? ' • ' + ep.title : ''))
        : ep.title,
    });
  };

  const handlePrimaryPlay = function () {
    if (savedProgress) {
      onPlayDirect(
        Object.assign({}, item, savedProgress, {
          url: savedProgress.url || item.url,
          logo: savedProgress.logo || posterUrl || item.logo,
        }),
        savedProgress.currentTime || 0
      );
      return;
    }
    if (isSeries) {
      if (firstEpisode) {
        onPlayDirect(buildPlayableEpisode(firstEpisode), 0);
      } else if (item.url) {
        onPlayDirect(item, 0);
      }
    } else {
      onPlayDirect(item, 0);
    }
  };

  const handleStartOver = function () {
    if (savedProgress && savedProgress.url) {
      onPlayDirect(
        Object.assign({}, item, savedProgress, {
          url: savedProgress.url,
          logo: savedProgress.logo || posterUrl || item.logo,
        }),
        0
      );
      return;
    }
    if (isSeries && firstEpisode) {
      onPlayDirect(buildPlayableEpisode(firstEpisode), 0);
    } else if (item.url) {
      onPlayDirect(item, 0);
    }
  };

  const primaryBtnLabel = savedProgress
    ? (isSeries && savedProgress.season && savedProgress.episode
        ? '▶ Resume S' + savedProgress.season + ' E' + savedProgress.episode + ' (' + formatPlaybackTime(savedProgress.currentTime) + ')'
        : '▶ Resume (' + formatPlaybackTime(savedProgress.currentTime) + ')')
    : (isSeries
        ? (firstEpisode ? '▶ Play S' + firstEpisode.season + ' E' + firstEpisode.episode : '▶ Play Series')
        : '▶ Watch Movie');

  return (
    <div className="details-page" data-modal-scope="details-page">
      {/* Subtle Fullscreen Backdrop */}
      {backdropUrl && (
        <img
          src={backdropUrl}
          alt=""
          aria-hidden="true"
          className="details-backdrop-img"
          onError={function () { setBackdropErr(true); }}
        />
      )}
      <div className="details-backdrop-scrim" />

      <div className="details-scroll">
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

        {/* Hero Poster + Full Metadata & Actions */}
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

            {/* Director & Cast Grid */}
            <div className="details-credits">
              {director && (
                <div className="details-credit-row">
                  <span className="details-credit-label">Director:</span>
                  <span className="details-credit-value" dir="auto">{director}</span>
                </div>
              )}
              {cast && (
                <div className="details-credit-row">
                  <span className="details-credit-label">Cast:</span>
                  <span className="details-credit-value" dir="auto">{cast}</span>
                </div>
              )}
            </div>

            {/* Action Buttons */}
            <div className="details-actions">
              <button
                type="button"
                data-focusable="true"
                className="details-btn-primary"
                onClick={handlePrimaryPlay}
                disabled={isSeries && isXtreamSeries && loading && !savedProgress}
              >
                {primaryBtnLabel}
              </button>

              {savedProgress && (
                <button
                  type="button"
                  data-focusable="true"
                  className="details-btn-secondary"
                  onClick={handleStartOver}
                >
                  ↺ Start Over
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
        {loading && (
          <div style={{ marginTop: 18 }}>
            <LoadingSpinner
              size={52}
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

        {/* Full-Page Series Seasons & Episodes Section */}
        {isSeries && !loading && seasonKeys.length > 0 && (
          <div className="details-seasons-section">
            <div className="details-seasons-header">
              <h2 className="details-section-heading">Seasons &amp; Episodes</h2>
              <div className="details-season-tabs">
                {seasonKeys.map(function (sKey) {
                  const epCount = (effectiveEpisodesBySeason[sKey] || []).length;
                  return (
                    <button
                      key={sKey}
                      type="button"
                      data-focusable="true"
                      className={'details-season-tab' + (activeSeason === sKey ? ' active' : '')}
                      onClick={function () { setActiveSeason(sKey); }}
                    >
                      Season {sKey} ({epCount})
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="details-episodes-grid">
              {activeEpisodes.map(function (ep) {
                const epProg = findWatchProgressForItem(watchProgress, ep);
                const resumable = epProg && isResumableProgress(epProg);
                const playable = buildPlayableEpisode(ep);
                return (
                  <div key={ep.id} className="details-episode-wrap">
                    <button
                      type="button"
                      data-focusable="true"
                      className="details-episode-card"
                      onClick={function () {
                        if (onSelectEpisode) {
                          onSelectEpisode(playable, resumable ? epProg : null);
                        } else {
                          onPlayDirect(playable, resumable ? (epProg.currentTime || 0) : 0);
                        }
                      }}
                    >
                      <div className="details-ep-thumb">
                        {ep.thumbnail ? (
                          <img src={ep.thumbnail} alt="" className="details-ep-thumb-img" />
                        ) : (
                          <div className="details-ep-num-badge">E{ep.episode}</div>
                        )}
                      </div>

                      <div className="details-ep-body">
                        <div className="details-ep-top">
                          <span className="details-ep-label">
                            S{ep.season} • Episode {ep.episode}
                          </span>
                          {ep.duration && (
                            <span className="details-ep-dur">{ep.duration}</span>
                          )}
                        </div>
                        <div className="details-ep-title" dir="auto">{ep.title}</div>
                        {ep.plot && (
                          <div className="details-ep-plot" dir="auto">{ep.plot}</div>
                        )}
                        {resumable && (
                          <div className="details-ep-resume">
                            ▶ Resume at {formatPlaybackTime(epProg.currentTime)}
                          </div>
                        )}
                      </div>

                      {resumable && epProg.progressPercent > 0 && (
                        <div className="details-ep-progress">
                          <div
                            className="details-ep-progress-fill"
                            style={{ width: epProg.progressPercent + '%' }}
                          />
                        </div>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
