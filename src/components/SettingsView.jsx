import React, { useState, useEffect, useRef } from 'react';
import { KIDS_PLAYLIST_PRESETS } from '../data/kidsLessons.js';
import AppIcon from './AppIcon.jsx';
import { readStorage } from '../utils/storage.js';
import {
  exportBackupSnapshot,
  importBackupSnapshot,
  loadCloudBackupConfig,
  saveCloudBackupConfig,
  backupToGitHubGist,
  restoreFromGitHubGist,
  getProtectedDataSummary,
} from '../utils/userDataVault.js';
import { focusElement, WEBOS_KEYS } from '../utils/spatialNav.js';

export const LAST_XTREAM_KEY = 'last_xtream_v1';

function formatBackupDate(ts) {
  if (!ts) return 'Never';
  try {
    return new Date(ts).toLocaleString();
  } catch (e) {
    return 'Saved';
  }
}

export default function SettingsView({
  sourceConfig,
  catalog,
  parentPin,
  convertTsToM3u8,
  loadingSource,
  sourceStatus,
  onToggleConvertTs,
  onLoadM3uUrl,
  onLoadM3uFileText,
  onLoadXtream,
  onClearCatalog,
  onAddKidsChannels,
  onBackupRestored,
}) {
  const lastXtream = (sourceConfig && sourceConfig.xtream) || readStorage(LAST_XTREAM_KEY, null) || {};
  const [m3uUrl, setM3uUrl] = useState((sourceConfig && sourceConfig.m3uUrl) || '');
  const [xtServer, setXtServer] = useState(lastXtream.serverUrl || '');
  const [xtUser, setXtUser] = useState(lastXtream.username || '');
  const [xtPass, setXtPass] = useState(lastXtream.password || '');

  // Provider protection state: hidden & PIN-locked whenever a provider is already saved
  const [providerUnlocked, setProviderUnlocked] = useState(false);
  const [showPinModal, setShowPinModal] = useState(false);
  const [pinEntered, setPinEntered] = useState('');
  const pinEnteredRef = useRef('');
  const [pinError, setPinError] = useState('');
  const [showClearConfirm, setShowClearConfirm] = useState(false);

  // Backup & Restore state
  const [backupStatus, setBackupStatus] = useState(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [showCloudPanel, setShowCloudPanel] = useState(false);
  const initialCloud = loadCloudBackupConfig();
  const [cloudToken, setCloudToken] = useState(initialCloud.token || '');
  const [cloudGistId, setCloudGistId] = useState(initialCloud.gistId || '');
  const [lastCloudBackupAt, setLastCloudBackupAt] = useState(initialCloud.lastBackupAt || 0);

  const prevHadSourceRef = useRef(Boolean(sourceConfig));
  const effectivePin = parentPin || '0000';
  const hasSavedSource = Boolean(sourceConfig);
  const showProviderForms = !hasSavedSource || providerUnlocked;
  const dataSummary = getProtectedDataSummary();

  const updatePin = function (val) {
    pinEnteredRef.current = val;
    setPinEntered(val);
  };

  // Keep local form fields synced when a backup or vault restores sourceConfig
  useEffect(function () {
    if (sourceConfig && sourceConfig.xtream) {
      setXtServer(sourceConfig.xtream.serverUrl || '');
      setXtUser(sourceConfig.xtream.username || '');
      setXtPass(sourceConfig.xtream.password || '');
    }
    if (sourceConfig && sourceConfig.m3uUrl) {
      setM3uUrl(sourceConfig.m3uUrl);
    }
    // Automatically lock provider settings right after connecting a provider from scratch
    if (!prevHadSourceRef.current && sourceConfig) {
      setProviderUnlocked(false);
    }
    prevHadSourceRef.current = Boolean(sourceConfig);
  }, [sourceConfig]);

  // Focus default safe button when opening PIN modal or Clear Source modal
  useEffect(function () {
    if (showClearConfirm) {
      const keepBtn = document.querySelector('[data-modal-scope="clear-source-modal"] .clear-source-keep');
      if (keepBtn) focusElement(keepBtn);
    } else if (showPinModal) {
      const firstKey = document.querySelector('[data-modal-scope="settings-pin-modal"] .pin-key');
      if (firstKey) focusElement(firstKey);
    }
  }, [showClearConfirm, showPinModal]);

  const handlePinDigit = function (digit) {
    const cur = pinEnteredRef.current || '';
    if (cur.length >= 4) return;
    const next = cur + digit;
    updatePin(next);
    setPinError('');
    if (next.length === 4) {
      if (next === effectivePin) {
        updatePin('');
        setPinError('');
        setShowPinModal(false);
        setProviderUnlocked(true);
      } else {
        setPinError('Incorrect PIN. Try again.');
        setTimeout(function () { updatePin(''); }, 450);
      }
    }
  };

  // Allow TV remote physical number keys (0-9) and Back/Escape inside PIN & Clear modals
  useEffect(function () {
    if (!showPinModal && !showClearConfirm) return undefined;
    const onKeyDown = function (e) {
      const code = e.keyCode || e.which;
      if (code === WEBOS_KEYS.BACK || code === WEBOS_KEYS.ESCAPE) {
        e.preventDefault();
        e.stopPropagation();
        if (showClearConfirm) {
          setShowClearConfirm(false);
        } else if (showPinModal) {
          setShowPinModal(false);
          updatePin('');
          setPinError('');
        }
        return;
      }
      if (showPinModal) {
        if (code >= 48 && code <= 57) {
          e.preventDefault();
          handlePinDigit(String(code - 48));
        } else if (code === 8) {
          e.preventDefault();
          updatePin((pinEnteredRef.current || '').slice(0, -1));
          setPinError('');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return function () { window.removeEventListener('keydown', onKeyDown, true); };
  });

  const handleFileChange = function (e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function (ev) {
      if (ev.target && typeof ev.target.result === 'string') {
        onLoadM3uFileText(ev.target.result, file.name);
      }
    };
    reader.readAsText(file);
  };

  const handleExportBackupFile = function () {
    try {
      const snapshot = exportBackupSnapshot();
      const jsonText = JSON.stringify(snapshot, null, 2);
      const blob = new Blob([jsonText], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = 'asyadtv-backup-' + stamp + '.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
      setBackupStatus({
        error: false,
        message: 'Backup exported (' + dataSummary.continueCount + ' Continue Watching, ' + dataSummary.favoritesCount + ' Favorites, ' + dataSummary.pinnedCount + ' Pinned).',
      });
    } catch (err) {
      setBackupStatus({
        error: true,
        message: 'Could not export backup file on this device. Try Cloud Backup below.',
      });
    }
  };

  const handleImportBackupFile = function (e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async function (ev) {
      if (!ev.target || typeof ev.target.result !== 'string') return;
      setBackupBusy(true);
      try {
        const res = await importBackupSnapshot(ev.target.result);
        if (res.ok) {
          setBackupStatus({
            error: false,
            message: 'Restored ' + res.restoredKeys.length + ' saved sections (' + res.summary.continueCount + ' Continue Watching, ' + res.summary.favoritesCount + ' Favorites).',
          });
          if (onBackupRestored) onBackupRestored(res.restoredKeys);
        } else {
          setBackupStatus({ error: true, message: res.error || 'Import failed.' });
        }
      } finally {
        setBackupBusy(false);
        e.target.value = '';
      }
    };
    reader.readAsText(file);
  };

  const handleCloudBackupNow = async function () {
    setBackupBusy(true);
    setBackupStatus(null);
    try {
      const res = await backupToGitHubGist(cloudToken, cloudGistId);
      if (res.ok) {
        setCloudGistId(res.gistId);
        setLastCloudBackupAt(res.updatedAt);
        setBackupStatus({
          error: false,
          message: 'Cloud Backup saved! Gist ID: ' + res.gistId + ' (' + res.summary.continueCount + ' Continue Watching, ' + res.summary.favoritesCount + ' Favorites).',
        });
      } else {
        setBackupStatus({ error: true, message: res.error || 'Cloud backup failed.' });
      }
    } finally {
      setBackupBusy(false);
    }
  };

  const handleCloudRestore = async function () {
    setBackupBusy(true);
    setBackupStatus(null);
    try {
      const res = await restoreFromGitHubGist(cloudToken, cloudGistId);
      if (res.ok) {
        setLastCloudBackupAt(Date.now());
        setBackupStatus({
          error: false,
          message: 'Restored from Cloud (' + res.summary.continueCount + ' Continue Watching, ' + res.summary.favoritesCount + ' Favorites, ' + res.summary.pinnedCount + ' Pinned).',
        });
        if (onBackupRestored) onBackupRestored(res.restoredKeys);
      } else {
        setBackupStatus({ error: true, message: res.error || 'Cloud restore failed.' });
      }
    } finally {
      setBackupBusy(false);
    }
  };

  const handleConfirmClearSource = function () {
    setShowClearConfirm(false);
    setProviderUnlocked(false);
    if (onClearCatalog) onClearCatalog();
  };

  const liveCount = (catalog && catalog.live) ? catalog.live.length : 0;
  const moviesCount = (catalog && catalog.movies) ? catalog.movies.length : 0;
  const seriesCount = (catalog && catalog.series) ? catalog.series.length : 0;

  return (
    <div>
      {/* Playback Compatibility Toggle */}
      <div className="panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ maxWidth: 820 }}>
          <h3 className="section-title" style={{ marginBottom: 6 }}>
            LG webOS 4.0 Stream Compatibility
          </h3>
          <div style={{ fontSize: 15, color: '#98a2b3' }}>
            Automatically rewrite <code>output=ts</code> to <code>output=m3u8</code> (HLS) for smoother playback on your 2018 LG OLED E8, with automatic native <code>&lt;video&gt;</code> fallback.
          </div>
        </div>
        <button
          type="button"
          data-focusable="true"
          className={'tv-btn' + (convertTsToM3u8 ? ' emerald' : '')}
          onClick={function () { onToggleConvertTs(!convertTsToM3u8); }}
        >
          {convertTsToM3u8 ? '✓ output=ts → m3u8: ON' : 'output=ts → m3u8: OFF'}
        </button>
      </div>

      {sourceStatus && (
        <div
          className="panel"
          style={{
            borderColor: sourceStatus.error ? 'rgba(239, 68, 68, 0.5)' : 'rgba(16, 185, 129, 0.45)',
            color: sourceStatus.error ? '#fca5a5' : '#6ee7b7',
            fontSize: 16,
            fontWeight: 600,
          }}
        >
          {sourceStatus.message}
        </div>
      )}

      {/* Protected Provider Summary Card (shown when a provider is already connected & locked) */}
      {hasSavedSource && !providerUnlocked && (
        <div className="panel settings-protected-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ maxWidth: 840, marginBottom: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
                <AppIcon name="shield" size={24} color="#34d399" style={{ marginRight: 10 }} />
                <h3 className="section-title" style={{ margin: 0 }}>
                  IPTV Provider Connected &amp; Protected
                </h3>
              </div>
              <div style={{ fontSize: 18, fontWeight: 700, color: '#f8fafc', marginBottom: 6 }}>
                {sourceConfig.label || 'Saved IPTV Source'}
              </div>
              <div style={{ fontSize: 15, color: '#94a3b8', marginBottom: 6 }}>
                {liveCount.toLocaleString()} Live Channels &bull; {moviesCount.toLocaleString()} Movies &bull; {seriesCount.toLocaleString()} Series
              </div>
              <div style={{ fontSize: 14, color: '#cbd5e1' }}>
                Provider credentials and removal controls are hidden &amp; PIN-locked to prevent accidental deletion.
              </div>
            </div>

            <div className="btn-row" style={{ marginBottom: 0 }}>
              <button
                type="button"
                data-focusable="true"
                className="tv-btn"
                onClick={function () {
                  updatePin('');
                  setPinError('');
                  setShowPinModal(true);
                }}
              >
                <AppIcon name="lock" size={18} color="#facc15" style={{ marginRight: 8 }} />
                Unlock &amp; Manage Provider
              </button>

              <button
                type="button"
                data-focusable="true"
                className="tv-btn emerald"
                disabled={loadingSource}
                onClick={function () {
                  const preset = KIDS_PLAYLIST_PRESETS[0];
                  if (onAddKidsChannels) onAddKidsChannels(preset.url, preset.title);
                }}
              >
                Add Free Kids Channels to Live TV
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Provider Setup & Edit Forms (visible during first setup OR after Parent PIN unlock) */}
      {showProviderForms && (
        <>
          {hasSavedSource && providerUnlocked && (
            <div
              className="panel"
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                borderColor: 'rgba(250, 204, 21, 0.45)',
                backgroundColor: 'rgba(250, 204, 21, 0.06)',
              }}
            >
              <div style={{ fontSize: 16, fontWeight: 700, color: '#fef08a' }}>
                <AppIcon name="lock" size={18} color="#facc15" style={{ marginRight: 10 }} />
                Provider Settings Unlocked — Edit credentials or lock again when finished.
              </div>
              <button
                type="button"
                data-focusable="true"
                className="tv-btn"
                onClick={function () { setProviderUnlocked(false); }}
              >
                Lock Provider Settings
              </button>
            </div>
          )}

          {/* Xtream Codes API */}
          <div className="panel">
            <h3 className="section-title" style={{ marginBottom: 14 }}>Xtream Codes API</h3>
            <div className="form-row">
              <div className="form-field">
                <label className="form-label">Server URL</label>
                <input
                  type="text"
                  data-focusable="true"
                  className="tv-input"
                  placeholder="http://example.com:8080"
                  value={xtServer}
                  onChange={function (e) { setXtServer(e.target.value); }}
                />
              </div>
              <div className="form-field">
                <label className="form-label">Username</label>
                <input
                  type="text"
                  data-focusable="true"
                  className="tv-input"
                  placeholder="Username"
                  value={xtUser}
                  onChange={function (e) { setXtUser(e.target.value); }}
                />
              </div>
              <div className="form-field">
                <label className="form-label">Password</label>
                <input
                  type="password"
                  data-focusable="true"
                  className="tv-input"
                  placeholder="Password"
                  value={xtPass}
                  onChange={function (e) { setXtPass(e.target.value); }}
                />
              </div>
            </div>

            <div className="btn-row" style={{ marginBottom: 0 }}>
              <button
                type="button"
                data-focusable="true"
                className="tv-btn primary"
                disabled={loadingSource || !xtServer.trim() || !xtUser.trim()}
                onClick={function () {
                  onLoadXtream({
                    serverUrl: xtServer.trim(),
                    username: xtUser.trim(),
                    password: xtPass.trim(),
                  });
                }}
              >
                {loadingSource ? 'Connecting...' : 'Connect & Save Xtream Codes'}
              </button>
            </div>
          </div>

          {/* M3U / M3U_Plus URL + File Upload */}
          <div className="panel">
            <h3 className="section-title" style={{ marginBottom: 14 }}>M3U / M3U_Plus Playlist</h3>
            <div className="form-row">
              <div className="form-field">
                <label className="form-label">M3U / M3U_Plus URL (saved locally in browser)</label>
                <input
                  type="text"
                  data-focusable="true"
                  className="tv-input"
                  placeholder="http://host/get.php?username=...&password=...&type=m3u_plus&output=ts"
                  value={m3uUrl}
                  onChange={function (e) { setM3uUrl(e.target.value); }}
                />
              </div>
            </div>

            <div className="btn-row" style={{ marginBottom: 0 }}>
              <button
                type="button"
                data-focusable="true"
                className="tv-btn primary"
                disabled={loadingSource || !m3uUrl.trim()}
                onClick={function () { onLoadM3uUrl(m3uUrl.trim()); }}
              >
                {loadingSource ? 'Loading Playlist...' : 'Load & Save M3U URL'}
              </button>

              <label className="tv-btn" data-focusable="true" tabIndex={0} style={{ cursor: 'pointer' }}>
                <AppIcon name="folder" size={18} style={{ marginRight: 8 }} />
                Upload Local .m3u / .m3u8
                <input
                  type="file"
                  accept=".m3u,.m3u8,.txt"
                  style={{ display: 'none' }}
                  onChange={handleFileChange}
                />
              </label>

              <button
                type="button"
                data-focusable="true"
                className="tv-btn emerald"
                disabled={loadingSource}
                onClick={function () {
                  const preset = KIDS_PLAYLIST_PRESETS[0];
                  if (onAddKidsChannels) onAddKidsChannels(preset.url, preset.title);
                }}
              >
                Add Free Kids Channels to Live TV
              </button>
            </div>
          </div>

          {/* Isolated Danger Zone — only visible when unlocked AND a source exists */}
          {hasSavedSource && providerUnlocked && (
            <div className="panel settings-danger-zone">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
                <div style={{ maxWidth: 820 }}>
                  <h3 className="section-title" style={{ marginBottom: 6, color: '#fca5a5' }}>
                    Danger Zone — Remove Saved Provider
                  </h3>
                  <div style={{ fontSize: 14, color: '#cbd5e1' }}>
                    Clears your saved Xtream / M3U connection and cached catalog. Your Continue Watching, Favorites, and Pinned Categories are preserved.
                  </div>
                </div>
                <button
                  type="button"
                  data-focusable="true"
                  className="tv-btn danger"
                  onClick={function () { setShowClearConfirm(true); }}
                >
                  Clear Saved Source
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Dual-Storage Vault & Backup / Restore Panel */}
      <div className="panel">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: 6 }}>
              <AppIcon name="cloud" size={22} color="#38bdf8" style={{ marginRight: 10 }} />
              <h3 className="section-title" style={{ margin: 0 }}>
                Data Protection &amp; Backup (Survive Reinstalls)
              </h3>
            </div>
            <div style={{ fontSize: 15, color: '#94a3b8' }}>
              Auto-Vault Active (<code>localStorage</code> + isolated <code>IndexedDB</code>) &bull; {dataSummary.continueCount} Continue Watching &bull; {dataSummary.favoritesCount} Favorites &bull; {dataSummary.pinnedCount} Pinned Categories
            </div>
          </div>
        </div>

        {backupStatus && (
          <div
            style={{
              padding: '12px 16px',
              borderRadius: 10,
              marginBottom: 14,
              border: '1px solid ' + (backupStatus.error ? 'rgba(239, 68, 68, 0.5)' : 'rgba(16, 185, 129, 0.45)'),
              backgroundColor: backupStatus.error ? 'rgba(239, 68, 68, 0.12)' : 'rgba(16, 185, 129, 0.12)',
              color: backupStatus.error ? '#fca5a5' : '#6ee7b7',
              fontSize: 15,
              fontWeight: 700,
            }}
          >
            {backupStatus.message}
          </div>
        )}

        <div className="btn-row" style={{ marginBottom: showCloudPanel ? 16 : 0 }}>
          <button
            type="button"
            data-focusable="true"
            className="tv-btn"
            disabled={backupBusy}
            onClick={handleExportBackupFile}
          >
            Export Backup (.json)
          </button>

          <label className="tv-btn" data-focusable="true" tabIndex={0} style={{ cursor: 'pointer' }}>
            Import Backup (.json)
            <input
              type="file"
              accept=".json,application/json"
              style={{ display: 'none' }}
              onChange={handleImportBackupFile}
            />
          </label>

          <button
            type="button"
            data-focusable="true"
            className={'tv-btn' + (showCloudPanel ? ' primary' : '')}
            onClick={function () { setShowCloudPanel(function (v) { return !v; }); }}
          >
            <AppIcon name="cloud" size={18} style={{ marginRight: 8 }} />
            {showCloudPanel ? 'Hide Cloud Backup' : 'Cloud Backup (GitHub Gist)'}
          </button>
        </div>

        {showCloudPanel && (
          <div className="settings-cloud-box">
            <div style={{ fontSize: 14, color: '#cbd5e1', marginBottom: 12 }}>
              Save an encrypted-transport private backup to your own Secret GitHub Gist (create a token with <code>gist</code> scope). Last cloud backup: <strong>{formatBackupDate(lastCloudBackupAt)}</strong>.
            </div>
            <div className="form-row">
              <div className="form-field">
                <label className="form-label">GitHub Token (gist scope)</label>
                <input
                  type="password"
                  data-focusable="true"
                  className="tv-input"
                  placeholder="ghp_..."
                  value={cloudToken}
                  onChange={function (e) {
                    setCloudToken(e.target.value);
                    saveCloudBackupConfig({ token: e.target.value, gistId: cloudGistId, lastBackupAt: lastCloudBackupAt });
                  }}
                />
              </div>
              <div className="form-field">
                <label className="form-label">Backup Gist ID (auto-filled after first backup)</label>
                <input
                  type="text"
                  data-focusable="true"
                  className="tv-input"
                  placeholder="Leave empty to create new secret Gist"
                  value={cloudGistId}
                  onChange={function (e) {
                    setCloudGistId(e.target.value);
                    saveCloudBackupConfig({ token: cloudToken, gistId: e.target.value, lastBackupAt: lastCloudBackupAt });
                  }}
                />
              </div>
            </div>
            <div className="btn-row" style={{ marginBottom: 0 }}>
              <button
                type="button"
                data-focusable="true"
                className="tv-btn primary"
                disabled={backupBusy || !cloudToken.trim()}
                onClick={handleCloudBackupNow}
              >
                {backupBusy ? 'Working...' : 'Backup Now to Cloud'}
              </button>
              <button
                type="button"
                data-focusable="true"
                className="tv-btn emerald"
                disabled={backupBusy || !cloudGistId.trim()}
                onClick={handleCloudRestore}
              >
                {backupBusy ? 'Working...' : 'Restore from Cloud'}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Parent PIN Unlock Modal for Provider Management */}
      {showPinModal && (
        <div
          className="modal-backdrop"
          data-modal-scope="settings-pin-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="settings-pin-title"
          style={{ zIndex: 255 }}
        >
          <div className="pin-box">
            <div style={{ marginBottom: 8 }}>
              <AppIcon name="lock" size={40} color="#facc15" />
            </div>
            <h2 id="settings-pin-title" style={{ fontSize: 28, margin: '0 0 8px 0', color: '#f8fafc' }}>
              Unlock Provider Settings
            </h2>
            <div style={{ fontSize: 16, color: '#cbd5e1' }}>
              Enter your 4-digit Parent PIN to edit or remove the saved IPTV provider.
              {effectivePin === '0000' && (
                <div style={{ fontSize: 14, color: '#94a3b8', marginTop: 4 }}>
                  Default PIN: 0000 (you can change it in Kids Zone)
                </div>
              )}
            </div>

            <div className="pin-dots">
              {[0, 1, 2, 3].map(function (idx) {
                return (
                  <div className="pin-dot" key={idx}>
                    {pinEntered.length > idx ? '●' : ''}
                  </div>
                );
              })}
            </div>

            {pinError && (
              <div style={{ color: '#fca5a5', fontSize: 16, fontWeight: 700, marginBottom: 12 }}>
                {pinError}
              </div>
            )}

            <div className="pin-keypad">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(function (digit) {
                return (
                  <button
                    key={digit}
                    type="button"
                    data-focusable="true"
                    className="pin-key"
                    onClick={function () { handlePinDigit(digit); }}
                  >
                    {digit}
                  </button>
                );
              })}
              <button
                type="button"
                data-focusable="true"
                className="pin-key"
                style={{ fontSize: 17 }}
                onClick={function () {
                  setShowPinModal(false);
                  updatePin('');
                  setPinError('');
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                data-focusable="true"
                className="pin-key"
                onClick={function () { handlePinDigit('0'); }}
              >
                0
              </button>
              <button
                type="button"
                data-focusable="true"
                className="pin-key"
                style={{ fontSize: 17 }}
                onClick={function () { updatePin((pinEnteredRef.current || '').slice(0, -1)); setPinError(''); }}
              >
                ⌫
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2-Step Confirmation Modal for Clear Saved Source */}
      {showClearConfirm && (
        <div
          className="modal-backdrop"
          data-modal-scope="clear-source-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="clear-source-title"
          style={{ zIndex: 260 }}
        >
          <div className="exit-modal-card">
            <h2 id="clear-source-title" className="exit-modal-title">
              Clear Saved IPTV Provider?
            </h2>
            <p className="exit-modal-sub" style={{ marginBottom: 10, color: '#f8fafc', fontWeight: 700 }}>
              {sourceConfig ? (sourceConfig.label || 'Saved IPTV Source') : ''}
            </p>
            <p className="exit-modal-sub" style={{ marginBottom: 30 }}>
              This removes your saved provider credentials and cached catalog. Your Continue Watching, Favorites, and Pinned Categories will be kept safely.
            </p>
            <div className="exit-modal-actions">
              <button
                type="button"
                data-focusable="true"
                className="exit-btn-cancel clear-source-keep"
                style={{ marginRight: 20 }}
                onClick={function () { setShowClearConfirm(false); }}
              >
                No, Keep Provider
              </button>
              <button
                type="button"
                data-focusable="true"
                className="exit-btn-confirm clear-source-yes"
                style={{ marginRight: 0 }}
                onClick={handleConfirmClearSource}
              >
                Yes, Clear Source
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
