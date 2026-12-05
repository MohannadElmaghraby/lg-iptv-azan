import React, { useEffect, useRef } from 'react';
import AppIcon from './AppIcon.jsx';
import LoadingSpinner from './LoadingSpinner.jsx';
import { formatCountdown } from '../utils/azan.js';

export function formatLastSynced(timestampMs, nowMs) {
  const ts = Number(timestampMs) || 0;
  if (!ts) return 'Not synced yet';
  const diffMs = Math.max(0, (nowMs || Date.now()) - ts);
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return mins + 'm ago';
  const hrs = Math.floor(mins / 60);
  return hrs === 1 ? '1 hour ago' : hrs + ' hours ago';
}

export default function EntryHubView({
  catalog,
  favorites,
  nextPrayerInfo,
  kidsTimer,
  now,
  sourceConfig,
  lastSynced,
  syncingMap,
  onSyncCategory,
  onNavigate,
}) {
  const firstTileRef = useRef(null);
  const prayer = nextPrayerInfo && nextPrayerInfo.prayer;
  const countdown = nextPrayerInfo ? formatCountdown(nextPrayerInfo.remainingMs) : '--:--';
  const nowMs = now ? now.getTime() : Date.now();
  const hasRemoteSource = Boolean(
    sourceConfig &&
    ((sourceConfig.mode === 'xtream' && sourceConfig.xtream) ||
      (sourceConfig.mode === 'm3u_url' && sourceConfig.m3uUrl))
  );

  // Auto-highlight the first main content tile (Live TV) immediately when Home opens
  useEffect(function () {
    const focusDefaultTile = function () {
      const hasModal = document.querySelector(
        '[data-modal-scope="azan-overlay"], [data-modal-scope="kids-lock"], [data-modal-scope="exit-modal"], [data-modal-scope="resume-modal"], [data-modal-scope="details-page"], [data-modal-scope="player"]'
      );
      if (hasModal) return;
      if (firstTileRef.current) {
        try { firstTileRef.current.focus(); } catch (e) { /* ignore */ }
      }
    };
    focusDefaultTile();
    const t = setTimeout(focusDefaultTile, 50);
    return function () { clearTimeout(t); };
  }, []);

  const syncableCategories = [
    {
      id: 'live',
      title: 'Live TV',
      ar: 'البث المباشر',
      iconName: 'live',
      accent: '#38bdf8',
      meta: catalog.live.length > 0 ? catalog.live.length.toLocaleString() + ' Channels' : 'Browse Live Channels',
    },
    {
      id: 'movies',
      title: 'Movies',
      ar: 'الأفلام',
      iconName: 'movies',
      accent: '#f59e0b',
      meta: catalog.movies.length > 0 ? catalog.movies.length.toLocaleString() + ' Movies' : 'Browse Movies',
    },
    {
      id: 'series',
      title: 'Series',
      ar: 'المسلسلات',
      iconName: 'series',
      accent: '#a78bfa',
      meta: catalog.series.length > 0 ? catalog.series.length.toLocaleString() + ' Series' : 'Browse Series',
    },
  ];

  const utilityCategories = [
    {
      id: 'kids',
      title: 'Kids & Timer',
      ar: 'آسر وإياد',
      iconName: 'kids',
      accent: '#22c55e',
      meta: kidsTimer && kidsTimer.active ? 'Timer active' : 'Games • Ages 3–4 • Timer',
    },
    {
      id: 'azan',
      title: 'Prayer & Azan',
      ar: 'الصلاة والأذان',
      iconName: 'azan',
      accent: '#f0c94d',
      meta: prayer ? prayer.en + ' in ' + countdown : 'Offline Prayer Times',
    },
    {
      id: 'favorites',
      title: 'Favorites',
      ar: 'المفضلة',
      iconName: 'star',
      accent: '#facc15',
      meta: favorites.length > 0 ? favorites.length.toLocaleString() + ' Saved Items' : 'Hold OK on any item to save',
    },
  ];

  return (
    <div className="entry-hub-wrap">
      {/* Compact Brand Header */}
      <div className="panel hub-hero-bar">
        <div>
          <h1 style={{ fontSize: 32, margin: '0 0 4px 0', color: '#f0c94d', fontWeight: 900 }}>
            Asyad TV • <span dir="rtl" style={{ unicodeBidi: 'isolate' }}>أسياد</span> TV
          </h1>
          <div style={{ fontSize: 16, color: '#98a2b3' }}>
            Dedicated to <strong style={{ color: '#f5f7fa' }}>Asser &amp; Eyad</strong> (<span dir="rtl">آسر وإياد</span>) — Press Back twice to exit
          </div>
        </div>

        <div className="btn-row" style={{ marginBottom: 0 }}>
          <button
            type="button"
            data-focusable="true"
            className="tv-btn"
            style={{ marginBottom: 0 }}
            onClick={function () { onNavigate('search'); }}
          >
            <AppIcon name="search" size={18} style={{ marginRight: 8 }} />
            Search All
          </button>
          <button
            type="button"
            data-focusable="true"
            className="tv-btn primary"
            style={{ marginBottom: 0 }}
            onClick={function () { onNavigate('settings'); }}
          >
            <AppIcon name="settings" size={18} style={{ marginRight: 8 }} />
            Sources &amp; Setup
          </button>
        </div>
      </div>

      {/* Row 1: Big 3-Column Media Grid (Live TV | Movies | Series) with Per-Category Last Synced & Sync Now */}
      <div className="hub-tiles-row">
        {syncableCategories.map(function (cat, idx) {
          const isSyncing = Boolean(syncingMap && syncingMap[cat.id]);
          const syncedTs = lastSynced && lastSynced[cat.id];
          const syncedLabel = formatLastSynced(syncedTs, nowMs);
          return (
            <div key={cat.id} className="hub-tile-col">
              <button
                ref={idx === 0 ? firstTileRef : null}
                type="button"
                data-focusable="true"
                data-home-default={idx === 0 ? 'true' : undefined}
                data-nav-id={cat.id}
                className="hub-tile hub-tile-media"
                style={{ borderTop: '5px solid ' + cat.accent }}
                onClick={function () { onNavigate(cat.id); }}
              >
                <div className="hub-tile-icon">
                  <AppIcon name={cat.iconName} size={68} color={cat.accent} />
                </div>
                <div className="hub-tile-title">{cat.title}</div>
                <div className="hub-tile-ar" dir="rtl" style={{ color: cat.accent }}>
                  {cat.ar}
                </div>
                <div className="hub-tile-meta">{cat.meta}</div>
              </button>

              <div className="hub-sync-panel">
                <div className="hub-sync-status" data-sync-status={cat.id}>
                  Last synced: <strong>{syncedLabel}</strong>
                </div>
                <button
                  type="button"
                  data-focusable="true"
                  data-sync-btn={cat.id}
                  className={'hub-sync-btn' + (isSyncing ? ' syncing' : '')}
                  disabled={isSyncing}
                  onClick={function () {
                    if (onSyncCategory) onSyncCategory(cat.id);
                  }}
                >
                  {isSyncing ? (
                    <LoadingSpinner inline size={18} label={'Syncing ' + cat.title + '...'} />
                  ) : (
                    <span>↻ {hasRemoteSource ? ('Sync ' + cat.title + ' Now') : 'Connect Source to Sync'}</span>
                  )}
                </button>
              </div>
            </div>
          );
        })}

        {/* Row 2: Kids & Timer | Prayer & Azan | Favorites */}
        {utilityCategories.map(function (cat) {
          return (
            <div key={cat.id} className="hub-tile-col">
              <button
                type="button"
                data-focusable="true"
                data-nav-id={cat.id}
                className="hub-tile hub-tile-utility"
                style={{ borderTop: '5px solid ' + cat.accent }}
                onClick={function () { onNavigate(cat.id); }}
              >
                <div className="hub-tile-icon">
                  <AppIcon name={cat.iconName} size={68} color={cat.accent} />
                </div>
                <div className="hub-tile-title">{cat.title}</div>
                <div className="hub-tile-ar" dir="rtl" style={{ color: cat.accent }}>
                  {cat.ar}
                </div>
                <div className="hub-tile-meta">{cat.meta}</div>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
