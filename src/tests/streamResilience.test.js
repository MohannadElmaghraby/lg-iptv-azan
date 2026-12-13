import { describe, it, expect, vi } from 'vitest';
import Hls from 'hls.js';
import {
  buildResilientHlsConfig,
  isWebOsTv,
  shouldPreferNativeLive,
  planStreamAttempt,
  getBufferedAheadSeconds,
  getBufferedEndPercent,
  canSoftRecoverHlsInBackground,
  createStallWatchdog,
  MAX_BG_HLS_RECOVERIES,
} from '../utils/streamResilience.js';

function makeTimeRanges(pairs) {
  return {
    length: pairs.length,
    start: (i) => pairs[i][0],
    end: (i) => pairs[i][1],
  };
}

describe('Stream Buffer Resilience & Background Recovery', () => {
  it('builds valid hls.js configs with fast Live TV start and deep mid-stream resilience', () => {
    const liveCfg = buildResilientHlsConfig(true);
    const vodCfg = buildResilientHlsConfig(false);

    // Every top-level key must be a recognized Hls.DefaultConfig key (catches typos like levelLoadPolicy)
    for (const key of Object.keys(liveCfg)) {
      expect(Object.prototype.hasOwnProperty.call(Hls.DefaultConfig, key)).toBe(true);
    }

    expect(liveCfg.lowLatencyMode).toBe(false);
    expect(liveCfg.startFragPrefetch).toBe(true);
    expect(liveCfg.maxBufferLength).toBe(24);
    expect(liveCfg.backBufferLength).toBe(15);
    expect(liveCfg.liveSyncDurationCount).toBe(2);
    // Initial manifest keeps reliable IPTV timeouts (10s TTFB, 2 retries) without stalling forever
    expect(liveCfg.manifestLoadPolicy.default.maxTimeToFirstByteMs).toBe(10000);
    expect(liveCfg.manifestLoadPolicy.default.errorRetry.maxNumRetry).toBe(2);
    expect(liveCfg.manifestLoadPolicy.default.timeoutRetry.maxNumRetry).toBe(2);
    // Mid-stream fragments/playlists keep generous silent background retries
    expect(liveCfg.fragLoadPolicy.default.errorRetry.maxNumRetry).toBeGreaterThanOrEqual(8);
    expect(liveCfg.playlistLoadPolicy.default.errorRetry.maxNumRetry).toBeGreaterThanOrEqual(6);

    expect(vodCfg.lowLatencyMode).toBe(false);
    expect(vodCfg.maxBufferLength).toBe(45);
    expect(vodCfg.maxMaxBufferLength).toBe(90);
    expect(vodCfg.backBufferLength).toBe(15);
  });

  it('uses hls.js first on LG webOS 4.0 and native HLS only on non-webOS native-HLS browsers', () => {
    // Plain jsdom / desktop Chrome without native HLS -> false (uses hls.js)
    const noNativeVideo = { canPlayType: () => '' };
    expect(isWebOsTv()).toBe(false);
    expect(shouldPreferNativeLive(noNativeVideo)).toBe(false);

    // Non-webOS native HLS capable <video> (Safari / iOS) -> true
    const nativeHlsVideo = { canPlayType: (t) => (t === 'application/vnd.apple.mpegurl' ? 'maybe' : '') };
    expect(shouldPreferNativeLive(nativeHlsVideo)).toBe(true);

    // LG webOS TV MUST return false so hls.js (MSE) runs first (plain <video src="...ts|.m3u8"> fails on webOS 4.0)
    window.webOS = { platformBack: () => {} };
    try {
      expect(isWebOsTv()).toBe(true);
      expect(shouldPreferNativeLive(noNativeVideo)).toBe(false);
      expect(shouldPreferNativeLive(nativeHlsVideo)).toBe(false);
    } finally {
      delete window.webOS;
    }
  });

  it('accurately measures buffered seconds ahead and buffered timeline percent', () => {
    expect(getBufferedAheadSeconds(null)).toBe(0);
    expect(getBufferedAheadSeconds({ currentTime: 10, buffered: makeTimeRanges([]) })).toBe(0);

    const video = {
      currentTime: 30,
      buffered: makeTimeRanges([
        [0, 10],
        [29.8, 55],
      ]),
    };
    expect(getBufferedAheadSeconds(video)).toBe(25);
    expect(getBufferedEndPercent(video, 100)).toBeCloseTo(55, 5);
    expect(getBufferedEndPercent(video, 0)).toBe(0);
    expect(getBufferedEndPercent(video, Infinity)).toBe(0);

    // Clamps to 100% max
    expect(getBufferedEndPercent({ currentTime: 90, buffered: makeTimeRanges([[0, 120]]) }, 100)).toBe(100);
  });

  it('allows silent background HLS recovery only when enough buffered video remains ahead', () => {
    expect(canSoftRecoverHlsInBackground(12, 0)).toBe(true);
    expect(canSoftRecoverHlsInBackground(2.0, MAX_BG_HLS_RECOVERIES - 1)).toBe(true);
    expect(canSoftRecoverHlsInBackground(1.9, 0)).toBe(false);
    expect(canSoftRecoverHlsInBackground(15, MAX_BG_HLS_RECOVERIES)).toBe(false);
  });

  it('stall watchdog detects initial hangs and midstream stalls without false positives when paused or buffered', () => {
    const onStall = vi.fn();
    let blocked = false;
    const video = {
      currentTime: 0,
      readyState: 0,
      paused: false,
      ended: false,
      buffered: makeTimeRanges([]),
    };

    const wd = createStallWatchdog({
      getVideo: () => video,
      isBlocked: () => blocked,
      onStallDetected: onStall,
      initStallMs: 3000,
      midStallMs: 2000,
      tickMs: 1000,
    });

    // 1. Initial load hang: fires on 3rd 1s tick (3000ms)
    wd.tick();
    wd.tick();
    expect(onStall).toHaveBeenCalledTimes(0);
    wd.tick();
    expect(onStall).toHaveBeenCalledTimes(1);
    expect(onStall).toHaveBeenLastCalledWith({ kind: 'initial', currentTime: 0, bufferedAhead: 0 });

    // 2. Playback starts & advances normally -> never fires
    video.readyState = 4;
    video.currentTime = 10;
    video.buffered = makeTimeRanges([[0, 25]]);
    wd.markPlaying();
    for (let t = 11; t <= 16; t += 1) {
      video.currentTime = t;
      wd.tick();
    }
    expect(onStall).toHaveBeenCalledTimes(1);

    // 3. Intentionally paused -> never fires even after many ticks
    video.paused = true;
    video.buffered = makeTimeRanges([[0, 16]]);
    for (let i = 0; i < 6; i += 1) wd.tick();
    expect(onStall).toHaveBeenCalledTimes(1);

    // 4. Playing with healthy buffer ahead (>= 1.5s) -> never fires
    video.paused = false;
    video.buffered = makeTimeRanges([[0, 22]]);
    for (let i = 0; i < 5; i += 1) wd.tick();
    expect(onStall).toHaveBeenCalledTimes(1);

    // 5. Blocked (e.g. Azan pause or retry already pending) -> never fires
    blocked = true;
    video.buffered = makeTimeRanges([[0, 16.2]]);
    for (let i = 0; i < 5; i += 1) wd.tick();
    expect(onStall).toHaveBeenCalledTimes(1);
    blocked = false;

    // 6. Mid-stream silent hang (not paused, time stuck at 16s, buffer dry < 1.5s) -> fires after 2 ticks (2000ms)
    wd.tick(); // 1000ms stuck
    expect(onStall).toHaveBeenCalledTimes(1);
    wd.tick(); // 2000ms stuck -> fires!
    expect(onStall).toHaveBeenCalledTimes(2);
    expect(onStall).toHaveBeenLastCalledWith({ kind: 'midstream', currentTime: 16, bufferedAhead: expect.any(Number) });

    // 7. Ended video -> never fires
    video.ended = true;
    for (let i = 0; i < 5; i += 1) wd.tick();
    expect(onStall).toHaveBeenCalledTimes(2);

    wd.stop();
  });

  it('plans Live TV attempts with hls.js first on LG webOS 4.0 and never starves HLS retries', () => {
    const url = 'http://provider.local/live/u/p/55.m3u8';
    const rawUrl = 'http://provider.local/live/u/p/55.ts';

    // Simulate LG webOS 4.0 (preferNative must be false)
    const plans = [0, 1, 2, 3, 4].map((attemptNum) =>
      planStreamAttempt({
        attemptNum,
        url,
        rawUrl,
        isLikelyMp4: false,
        hlsSupported: true,
        preferNative: false,
      })
    );

    // Attempt 0, 2, 4 MUST use hls.js with primary .m3u8; Attempt 1 uses rawUrl fallback; Attempt 3 uses primary native
    expect(plans[0]).toEqual({ mode: 'hls', targetUrl: url });
    expect(plans[1]).toEqual({ mode: 'native', targetUrl: rawUrl });
    expect(plans[2]).toEqual({ mode: 'hls', targetUrl: url });
    expect(plans[3]).toEqual({ mode: 'native', targetUrl: url });
    expect(plans[4]).toEqual({ mode: 'hls', targetUrl: url });

    // Non-webOS Safari (preferNative=true): starts native .m3u8, falls back to rawUrl, then still tries hls.js on 2 & 4
    const safariPlans = [0, 1, 2, 3, 4].map((attemptNum) =>
      planStreamAttempt({
        attemptNum,
        url,
        rawUrl,
        isLikelyMp4: false,
        hlsSupported: true,
        preferNative: true,
      })
    );
    expect(safariPlans[0]).toEqual({ mode: 'native', targetUrl: url });
    expect(safariPlans[1]).toEqual({ mode: 'native', targetUrl: rawUrl });
    expect(safariPlans[2]).toEqual({ mode: 'hls', targetUrl: url });
    expect(safariPlans[4]).toEqual({ mode: 'hls', targetUrl: url });

    // MP4 VOD: always native, alternating url/rawUrl
    const vod0 = planStreamAttempt({
      attemptNum: 0,
      url: 'http://provider.local/movie/1.mp4',
      rawUrl: 'http://provider.local/movie/1.mp4',
      isLikelyMp4: true,
      hlsSupported: true,
      preferNative: false,
    });
    expect(vod0).toEqual({ mode: 'native', targetUrl: 'http://provider.local/movie/1.mp4' });
  });
});

