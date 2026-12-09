/**
 * Stream buffer resilience & background recovery utilities for LG webOS 4.0 (Chromium 53).
 * - Deep forward buffer with bounded backBufferLength (keeps TV RAM lean)
 * - Persistent hls.js background fragment/playlist/manifest retries
 * - Soft background HLS reconnect while buffered video is still playing ahead
 * - Stall watchdog that catches silent IPTV hangs on native MP4/MKV and Live streams
 */

export const MAX_AUTO_RETRIES = 4;
export const RETRY_BACKOFF_MS = [500, 1500, 3000, 4500];
export const MAX_BG_HLS_RECOVERIES = 4;
export const BG_HLS_MIN_BUFFER_SEC = 2;
export const STALL_MID_PLAYBACK_MS = 8000;
export const STALL_INITIAL_LOAD_MS = 12000;

/**
 * Detects LG webOS Smart TVs (webOS 3/4/5/6/22+, NetCast) where native <video>
 * decodes HLS (.m3u8) and MPEG-TS (.ts) directly in hardware via uMediaServer.
 */
export function isWebOsTv() {
  if (typeof window === 'undefined') return false;
  if (window.webOS || window.PalmSystem) return true;
  const ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
  return /Web0S|webOS|NetCast/i.test(ua);
}

/**
 * Returns true when Live TV should start directly on the native hardware <video> element
 * instead of booting JS hls.js transmuxing (avoids Web Worker startup, JS CPU overhead,
 * and CORS delays on LG webOS TVs, matching native IPTV apps' ~0.5-1s channel start).
 */
export function shouldPreferNativeLive(video) {
  if (isWebOsTv()) return true;
  if (video && typeof video.canPlayType === 'function') {
    try {
      const hlsSupport = video.canPlayType('application/vnd.apple.mpegurl');
      if (hlsSupport === 'probably' || hlsSupport === 'maybe') return true;
    } catch (e) { /* ignore */ }
  }
  return false;
}

/**
 * Returns an hls.js@1.5.x configuration tuned for BOTH fast startup and mid-stream resilience:
 * - Fast Live TV start: liveSyncDurationCount=2 + startFragPrefetch=true + fast manifest fail-over (1 retry)
 *   so CORS-blocked or failing manifests fall back to native <video> immediately instead of stalling.
 * - Deep mid-stream resilience: maxBufferLength 30s Live / 45s VOD, liveSyncOnStallIncrease=1,
 *   bounded backBufferLength=15s for LG TV RAM, and persistent fragLoadPolicy / playlistLoadPolicy retries.
 */
export function buildResilientHlsConfig(isLive) {
  const live = Boolean(isLive);
  return {
    enableWorker: true,
    lowLatencyMode: false,
    startFragPrefetch: true,
    abrEwmaDefaultEstimate: 5000000,
    maxBufferLength: live ? 30 : 45,
    maxMaxBufferLength: live ? 60 : 90,
    backBufferLength: 15,
    maxBufferHole: 0.5,
    nudgeMaxRetry: 6,
    liveSyncDurationCount: 2,
    liveMaxLatencyDurationCount: 10,
    liveSyncOnStallIncrease: 1,
    manifestLoadPolicy: {
      default: {
        maxTimeToFirstByteMs: 5000,
        maxLoadTimeMs: 10000,
        timeoutRetry: {
          maxNumRetry: 1,
          retryDelayMs: 300,
          maxRetryDelayMs: 1000,
        },
        errorRetry: {
          maxNumRetry: 1,
          retryDelayMs: 300,
          maxRetryDelayMs: 1000,
        },
      },
    },
    playlistLoadPolicy: {
      default: {
        maxTimeToFirstByteMs: 10000,
        maxLoadTimeMs: 20000,
        timeoutRetry: {
          maxNumRetry: 5,
          retryDelayMs: 600,
          maxRetryDelayMs: 4000,
        },
        errorRetry: {
          maxNumRetry: 6,
          retryDelayMs: 800,
          maxRetryDelayMs: 6000,
        },
      },
    },
    fragLoadPolicy: {
      default: {
        maxTimeToFirstByteMs: 10000,
        maxLoadTimeMs: 30000,
        timeoutRetry: {
          maxNumRetry: 6,
          retryDelayMs: 600,
          maxRetryDelayMs: 4000,
        },
        errorRetry: {
          maxNumRetry: 8,
          retryDelayMs: 800,
          maxRetryDelayMs: 6000,
        },
      },
    },
  };
}

/**
 * Computes how many seconds of continuous video are buffered ahead of `video.currentTime`.
 */
export function getBufferedAheadSeconds(video) {
  if (!video || !video.buffered || !video.buffered.length) return 0;
  const cur = Number(video.currentTime) || 0;
  let ahead = 0;
  try {
    for (let i = 0; i < video.buffered.length; i += 1) {
      const start = video.buffered.start(i);
      const end = video.buffered.end(i);
      if (cur >= start - 0.5 && cur <= end) {
        const span = Math.max(0, end - cur);
        if (span > ahead) ahead = span;
      }
    }
  } catch (e) {
    return 0;
  }
  return ahead;
}

/**
 * Computes the buffered bar end percentage (0..100) for the timeline progress bar.
 */
export function getBufferedEndPercent(video, duration) {
  const dur = Number(duration) || 0;
  if (!video || !video.buffered || !video.buffered.length || !isFinite(dur) || dur <= 0) {
    return 0;
  }
  const cur = Number(video.currentTime) || 0;
  let bestEnd = 0;
  try {
    for (let i = 0; i < video.buffered.length; i += 1) {
      const start = video.buffered.start(i);
      const end = video.buffered.end(i);
      if (cur >= start - 0.5 && cur <= end) {
        bestEnd = end;
        break;
      }
      if (end > bestEnd && start <= cur + 1) {
        bestEnd = end;
      }
    }
  } catch (e) {
    return 0;
  }
  if (bestEnd <= 0) return 0;
  return Math.max(0, Math.min(100, (bestEnd / dur) * 100));
}

/**
 * Returns true if HLS can silently call `hls.startLoad()` in the background
 * without destroying the player or interrupting playback (because buffered video is still playing).
 */
export function canSoftRecoverHlsInBackground(bufferedAheadSec, bgRetriesUsed, maxBgRetries) {
  const limit = typeof maxBgRetries === 'number' ? maxBgRetries : MAX_BG_HLS_RECOVERIES;
  return (Number(bufferedAheadSec) || 0) >= BG_HLS_MIN_BUFFER_SEC && (Number(bgRetriesUsed) || 0) < limit;
}

/**
 * Lightweight 1-second stall watchdog that catches silent IPTV hangs where the server
 * stops sending bytes without closing the socket or triggering an HTML5 `error` event.
 * Never triggers while intentionally paused or ended.
 */
export function createStallWatchdog(options) {
  const opts = options || {};
  const getVideo = opts.getVideo;
  const isBlocked = opts.isBlocked || function () { return false; };
  const onStallDetected = opts.onStallDetected;
  const midStallMs = typeof opts.midStallMs === 'number' ? opts.midStallMs : STALL_MID_PLAYBACK_MS;
  const initStallMs = typeof opts.initStallMs === 'number' ? opts.initStallMs : STALL_INITIAL_LOAD_MS;
  const tickMs = typeof opts.tickMs === 'number' ? opts.tickMs : 1000;

  let timer = null;
  let hasPlayedOnce = false;
  let lastObservedTime = -1;
  let stalledMs = 0;

  const reset = function (keepPlayedState) {
    stalledMs = 0;
    lastObservedTime = -1;
    if (!keepPlayedState) {
      hasPlayedOnce = false;
    }
  };

  const markPlaying = function () {
    hasPlayedOnce = true;
    stalledMs = 0;
  };

  const tick = function () {
    const video = typeof getVideo === 'function' ? getVideo() : null;
    if (!video || isBlocked()) {
      stalledMs = 0;
      return;
    }
    if (video.ended) {
      stalledMs = 0;
      return;
    }

    const cur = Number(video.currentTime) || 0;
    const readyState = Number(video.readyState) || 0;
    const ahead = getBufferedAheadSeconds(video);

    // If user (or Azan/Kids Lock) intentionally paused after playback started, never fire stall!
    if (video.paused && hasPlayedOnce && readyState >= 2) {
      stalledMs = 0;
      lastObservedTime = cur;
      return;
    }

    // If initial playback has not started yet and video is stuck before HAVE_CURRENT_DATA
    if (!hasPlayedOnce && readyState < 2) {
      stalledMs += tickMs;
      if (stalledMs >= initStallMs) {
        stalledMs = 0;
        if (typeof onStallDetected === 'function') {
          onStallDetected({ kind: 'initial', currentTime: cur, bufferedAhead: ahead });
        }
      }
      return;
    }

    // Playback has started (or has metadata): check whether time is actually advancing
    if (lastObservedTime >= 0 && Math.abs(cur - lastObservedTime) >= 0.05) {
      hasPlayedOnce = true;
      stalledMs = 0;
      lastObservedTime = cur;
      return;
    }

    lastObservedTime = cur;

    // Only count as stalled if playback is supposed to be running and buffer ahead is running dry (< 1.5s)
    if (!video.paused && ahead < 1.5) {
      stalledMs += tickMs;
      if (stalledMs >= midStallMs) {
        stalledMs = 0;
        if (typeof onStallDetected === 'function') {
          onStallDetected({ kind: 'midstream', currentTime: cur, bufferedAhead: ahead });
        }
      }
    } else {
      stalledMs = 0;
    }
  };

  const start = function () {
    if (timer) return;
    timer = setInterval(tick, tickMs);
  };

  const stop = function () {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    stalledMs = 0;
  };

  return {
    start,
    stop,
    reset,
    markPlaying,
    tick,
  };
}
