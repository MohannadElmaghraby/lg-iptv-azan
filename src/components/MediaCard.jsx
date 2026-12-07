import React, { useState, useRef, useEffect } from 'react';
import { formatPlaybackTime } from '../utils/watchProgress.js';
import AppIcon from './AppIcon.jsx';
import { WEBOS_KEYS } from '../utils/spatialNav.js';

const LONG_PRESS_MS = 550;

const MediaCard = React.memo(function MediaCard({
  item,
  isFavorite,
  onSelect,
  onToggleFavorite,
  onRemoveProgress,
  showProgress,
  posterWall,
  cardIdx,
  onFocus,
}) {
  const [imgError, setImgError] = useState(false);
  const holdTimerRef = useRef(null);
  const longPressFiredRef = useRef(false);
  const keyHoldActiveRef = useRef(false);

  const clearHoldTimer = function () {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  useEffect(function () {
    return clearHoldTimer;
  }, []);

  const triggerFavoriteToggle = function () {
    longPressFiredRef.current = true;
    clearHoldTimer();
    if (onToggleFavorite) {
      onToggleFavorite(item);
    }
  };

  const startPointerHold = function () {
    if (!onToggleFavorite) return;
    longPressFiredRef.current = false;
    clearHoldTimer();
    holdTimerRef.current = setTimeout(triggerFavoriteToggle, LONG_PRESS_MS);
  };

  const cancelPointerHold = function () {
    clearHoldTimer();
  };

  const handleCardKeyDown = function (e) {
    const code = e.keyCode || e.which;
    if (code !== WEBOS_KEYS.OK) return;

    // Prevent browser from firing click immediately on Enter keydown so we can distinguish tap vs hold
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;

    longPressFiredRef.current = false;
    keyHoldActiveRef.current = true;
    clearHoldTimer();
    if (onToggleFavorite) {
      holdTimerRef.current = setTimeout(triggerFavoriteToggle, LONG_PRESS_MS);
    }
  };

  const handleCardKeyUp = function (e) {
    const code = e.keyCode || e.which;
    if (code !== WEBOS_KEYS.OK) return;
    e.preventDefault();
    e.stopPropagation();
    clearHoldTimer();
    const wasHolding = keyHoldActiveRef.current;
    keyHoldActiveRef.current = false;
    if (longPressFiredRef.current) {
      longPressFiredRef.current = false;
      return;
    }
    if (wasHolding && onSelect) {
      onSelect(item);
    }
  };

  const handleCardClick = function () {
    clearHoldTimer();
    if (longPressFiredRef.current) {
      longPressFiredRef.current = false;
      return;
    }
    if (onSelect) onSelect(item);
  };

  const typeLabel =
    item.type === 'live' ? 'LIVE' : item.type === 'movies' ? 'MOVIE' : 'SERIES';

  const isWatchedComplete = Boolean(
    showProgress && (item.isWatchedComplete || item.isEpisodeComplete || Number(item.progressPercent) >= 100)
  );

  const progressPct = !showProgress
    ? 0
    : isWatchedComplete
      ? 100
      : Number(item.progressPercent) > 0
        ? Math.min(100, Math.max(5, Math.round(Number(item.progressPercent))))
        : item.duration > 0 && item.currentTime > 0
          ? Math.min(99, Math.max(5, Math.round((item.currentTime / item.duration) * 100)))
          : 0;

  const ratingNum =
    item.rating !== undefined &&
    item.rating !== null &&
    String(item.rating).trim() !== '' &&
    String(item.rating) !== '0'
      ? String(item.rating).trim().slice(0, 4)
      : '';

  if (posterWall) {
    return (
      <div className="smarters-poster-wrap">
        {/* Non-D-pad-focusable gold star badge when favorited */}
        {isFavorite && (
          <div className="card-action-overlay">
            <span
              className="card-icon-btn starred"
              onClick={function (e) {
                e.stopPropagation();
                if (onToggleFavorite) onToggleFavorite(item);
              }}
              title="Favorited (Hold OK to toggle)"
              aria-hidden="true"
            >
              ★
            </span>
          </div>
        )}

        <button
          type="button"
          data-focusable="true"
          data-grid-card="true"
          data-card-idx={cardIdx}
          data-item-id={item.id}
          className="smarters-poster-card media-card"
          onClick={handleCardClick}
          onFocus={onFocus}
          onMouseDown={startPointerHold}
          onMouseUp={cancelPointerHold}
          onMouseLeave={cancelPointerHold}
          onTouchStart={startPointerHold}
          onTouchEnd={cancelPointerHold}
          onKeyDown={handleCardKeyDown}
          onKeyUp={handleCardKeyUp}
          onBlur={cancelPointerHold}
          title="OK: Open • Hold OK: Add/Remove Favorite"
        >
          {ratingNum && <span className="smarters-rating-pill">{ratingNum}</span>}

          {item.logo && !imgError ? (
            <img
              src={item.logo}
              alt={item.title}
              className="smarters-poster-img"
              loading="lazy"
              onError={function () { setImgError(true); }}
            />
          ) : (
            <div className="smarters-poster-fallback">
              <AppIcon
                name={item.type === 'movies' ? 'movies' : 'series'}
                size={68}
                color="#38bdf8"
              />
            </div>
          )}

          <div className="smarters-poster-caption">
            <div className="smarters-poster-title media-title" dir="auto">
              {item.title}
            </div>
            {showProgress && item.isUpNext ? (
              <div className="smarters-poster-sub">
                ▶ Up Next{item.season && item.episode ? (' • S' + item.season + ' E' + item.episode) : ''}
              </div>
            ) : showProgress && isWatchedComplete ? (
              <div className="smarters-poster-sub watched">
                ✓ Watched{item.type === 'series' && item.season && item.episode ? (' S' + item.season + ' E' + item.episode) : ' • 100%'}
              </div>
            ) : showProgress && item.currentTime > 0 ? (
              <div className="smarters-poster-sub">
                Resume at {formatPlaybackTime(item.currentTime)}{progressPct > 0 ? (' • ' + progressPct + '%') : ''}
              </div>
            ) : showProgress && progressPct > 0 ? (
              <div className="smarters-poster-sub">
                Opened • {progressPct}%
              </div>
            ) : null}
          </div>

          {showProgress && progressPct > 0 && (
            <div className="smarters-poster-progress" data-watched-pct={progressPct}>
              <div className="smarters-poster-progress-fill" style={{ width: progressPct + '%' }} />
            </div>
          )}
        </button>

        {onRemoveProgress && (
          <button
            type="button"
            tabIndex={-1}
            className="card-remove-footer-btn"
            onClick={function (e) {
              e.stopPropagation();
              onRemoveProgress(item.id);
            }}
            aria-label={'Remove ' + item.title + ' from Continue Watching'}
            title="Remove from Continue Watching"
          >
            ✕ Remove
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="media-card-wrap">
      {isFavorite && (
        <div className="card-action-overlay">
          <span
            className="card-icon-btn starred"
            onClick={function (e) {
              e.stopPropagation();
              if (onToggleFavorite) onToggleFavorite(item);
            }}
            title="Favorited (Hold OK to toggle)"
            aria-hidden="true"
          >
            ★
          </span>
        </div>
      )}

      <button
        type="button"
        data-focusable="true"
        data-grid-card="true"
        data-card-idx={cardIdx}
        data-item-id={item.id}
        className="media-card"
        onClick={handleCardClick}
        onFocus={onFocus}
        onMouseDown={startPointerHold}
        onMouseUp={cancelPointerHold}
        onMouseLeave={cancelPointerHold}
        onTouchStart={startPointerHold}
        onTouchEnd={cancelPointerHold}
        onKeyDown={handleCardKeyDown}
        onKeyUp={handleCardKeyUp}
        onBlur={cancelPointerHold}
        title="OK: Play • Hold OK: Add/Remove Favorite"
      >
        <div className={'media-thumb' + (item.type !== 'live' ? ' poster' : '')}>
          {item.logo && !imgError ? (
            <img
              src={item.logo}
              alt={item.title}
              loading="lazy"
              onError={function () { setImgError(true); }}
            />
          ) : (
            <span className="media-placeholder-icon">
              <AppIcon
                name={item.type === 'live' ? 'live' : item.type === 'movies' ? 'movies' : 'series'}
                size={58}
              />
            </span>
          )}
          <span className="media-type-badge">{typeLabel}</span>
        </div>

        <div className="media-card-body">
          <div className="media-title" dir="auto">
            {item.title}
          </div>
          <div className="media-group" dir="auto">
            {showProgress && isWatchedComplete
              ? '✓ Watched • 100%'
              : showProgress && item.currentTime > 0
                ? 'Resume at ' + formatPlaybackTime(item.currentTime) + (progressPct > 0 ? ' • ' + progressPct + '%' : '')
                : showProgress && progressPct > 0
                  ? 'Opened • ' + progressPct + '%'
                  : (item.group || 'General')}
          </div>
          {showProgress && progressPct > 0 && (
            <div className="progress-track" data-watched-pct={progressPct}>
              <div className="progress-fill" style={{ width: progressPct + '%' }} />
            </div>
          )}
        </div>
      </button>

      {onRemoveProgress && (
        <button
          type="button"
          tabIndex={-1}
          className="card-remove-footer-btn"
          onClick={function (e) {
            e.stopPropagation();
            onRemoveProgress(item.id);
          }}
          aria-label={'Remove ' + item.title + ' from Continue Watching'}
          title="Remove from Continue Watching"
        >
          ✕ Remove
        </button>
      )}
    </div>
  );
});

export default MediaCard;
