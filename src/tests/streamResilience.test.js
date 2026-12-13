import { describe, it, expect, vi } from 'vitest';
import Hls from 'hls.js';
import hlsPkg from 'hls.js/package.json';
import {
  buildResilientHlsConfig,
  isWebOsTv,
  shouldPreferNativeLive,
  getNativeStreamMime,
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
  it('pins hls.js to stable 1.5.x (avoids hls.js@1.7.x LG webOS MediaSource bug #8014)', () => {
    expect(hlsPkg.version).toMatch(/^1\.5\./);
  });

  it('builds valid hls.js configs with fast Live TV start, 30MB cap, and enableWorker=false on LG webOS', () => {
    const liveCfg = buildResilientHlsConfig(true);
    const vodCfg = buildResilientHlsConfig(false);

    // Every top-level key must be a recognized Hls.DefaultConfig key (catches typos like levelLoadPolicy)
    for (const key of Object.keys(liveCfg)) {
      expect(Object.prototype.hasOwnProperty.call(Hls.DefaultConfig, key)).toBe(true);
    }

    expect(liveCfg.enableWorker).toBe(true); // desktop Chromium
    expect(liveCfg.lowLatencyMode).toBe(false);
    expect(liveCfg.startFragPrefetch).toBe(true);
    expect(liveCfg.maxBufferSize).toBe(30 * 1000 * 1000);
    expect(liveCfg.maxBufferLength).toBe(24);
    expect(liveCfg.backBufferLength).toBe(15);
    expect(liveCfg.liveSyncDurationCount).toBe(2);
    expect(liveCfg.manifestLoadPolicy.default.maxTimeToFirstByteMs).toBe(10000);
    expect(liveCfg.manifestLoadPolicy.default.errorRetry.maxNumRetry).toBe(2);
    expect(liveCfg.manifestLoadPolicy.default.timeoutRetry.maxNumRetry).toBe(2);
    expect(liveCfg.fragLoadPolicy.default.errorRetry.maxNumRetry).toBeGreaterThanOrEqual(8);
    expect(liveCfg.playlistLoadPolicy.default.errorRetry.maxNumRetry).toBeGreaterThanOrEqual(6);

    expect(vodCfg.lowLatencyMode).toBe(false);
    expect(vodCfg.maxBufferLength).toBe(45);
    expect(vodCfg.maxMaxBufferLength).toBe(90);
    expect(vodCfg.backBufferLength).toBe(15);

    // On LG webOS, Blob Web Workers in file:// apps must be disabled (lennylxx/webos-iptv-player)
    window.webOS = { platformBack: () => {} };
    try {
      expect(buildResilientHlsConfig(true).enableWorker).toBe(false);
    } finally {
      delete window.webOS;
    }
  });

  it('maps stream URLs to explicit LG webOS uMediaServer MIME types', () => {
    expect(getNativeStreamMime('http://srv/live/u/p/55.m3u8')).toBe('application/vnd.apple.mpegurl');
    expect(getNativeStreamMime('http://srv/live/u/p/55.m3u8?token=abc')).toBe('application/vnd.apple.mpegurl');
    expect(getNativeStreamMime('http://srv/live/u/p/55.ts')).toBe('video/mp2t');
    expect(getNativeStreamMime('http://srv/movie/10.mp4')).toBe('video/mp4');
    expect(getNativeStreamMime('http://srv/movie/10.mkv')).toBe('video/x-matroska');
    expect(getNativeStreamMime('http://srv/live/u/p/55')).toBe('');
  });

  it('prefers native hardware <source type> on LG webOS and native-HLS browsers', () => {
    const noNativeVideo = { canPlayType: () => '' };
    expect(isWebOsTv()).toBe(false);
    expect(shouldPreferNativeLive(noNativeVideo)).toBe(false);

    const nativeHlsVideo = { canPlayType: (t) => (t === 'application/vnd.apple.mpegurl' ? 'maybe' : '') };
    expect(shouldPreferNativeLive(nativeHlsVideo)).toBe(true);

    // LG webOS TV -> true (mounts explicit <source type="application/vnd.apple.mpegurl"> / "video/mp2t")
    window.webOS = { platformBack: () => {} };
    try {
      expect(isWebOsTv()).toBe(true);
      expect(shouldPreferNativeLive(noNativeVideo)).toBe(true);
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

    expect(getBufferedEndPercent({ currentTime: 90, buffered: makeTimeRanges([[0, 120]]) }, 100)).toBe(100);
  });

  it('allows silent background HLS recovery only when enough buffered video remains ahead', () => {
    expect(canSoftRecoverHlsInBackground(12, 0)).toBe(true);
    expect(canSoftRecoverHlsInBackground(2.0, MAX_BG_HLS_RECOVERIES - 1)).toBe(true);
    expect(canSoftRecoverHlsInBackground(1.9, 0)).toBe(false);
    expect(canSoftRecoverHlsInBackground(15, MAX_BG_HLS_RECOVERIES)).toBe(false);
  });

  it('stall watchdog catches real hangs while never killing working webOS native live streams with cur===0', () => {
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

    // 2. Native LG webOS Live TS stream playing (readyState=4, currentTime stays 0, buffered empty) -> NEVER falsely kills!
    video.readyState = 4;
    video.currentTime = 0;
    video.buffered = makeTimeRanges([]);
    wd.markPlaying();
    for (let i = 0; i < 6; i += 1) wd.tick();
    expect(onStall).toHaveBeenCalledTimes(1);

    // 3. Normal advancing playback -> never fires
    video.currentTime = 10;
    video.buffered = makeTimeRanges([[0, 25]]);
    for (let t = 11; t <= 16; t += 1) {
      video.currentTime = t;
      wd.tick();
    }
    expect(onStall).toHaveBeenCalledTimes(1);

    // 4. Intentionally paused -> never fires
    video.paused = true;
    video.buffered = makeTimeRanges([[0, 16]]);
    for (let i = 0; i < 6; i += 1) wd.tick();
    expect(onStall).toHaveBeenCalledTimes(1);

    // 5. Blocked (Azan pause or retry pending) -> never fires
    video.paused = false;
    blocked = true;
    video.buffered = makeTimeRanges([[0, 16.2]]);
    for (let i = 0; i < 5; i += 1) wd.tick();
    expect(onStall).toHaveBeenCalledTimes(1);
    blocked = false;

    // 6. Real mid-stream silent hang (time stuck at 16s, buffer dry < 1.5s) -> fires after 2 ticks
    wd.tick();
    expect(onStall).toHaveBeenCalledTimes(1);
    wd.tick();
    expect(onStall).toHaveBeenCalledTimes(2);
    expect(onStall).toHaveBeenLastCalledWith({ kind: 'midstream', currentTime: 16, bufferedAhead: expect.any(Number) });

    // 7. Ended video -> never fires
    video.ended = true;
    for (let i = 0; i < 5; i += 1) wd.tick();
    expect(onStall).toHaveBeenCalledTimes(2);

    wd.stop();
  });

  it('plans Live TV attempts cleanly for LG webOS (Native HLS -> Native TS -> hls.js) and Desktop (hls.js first)', () => {
    const url = 'http://provider.local/live/u/p/55.m3u8';
    const rawUrl = 'http://provider.local/live/u/p/55.ts';

    // LG webOS 4.0 (preferNative=true): Native HLS -> Native TS -> hls.js -> Native HLS -> hls.js
    const webOsPlans = [0, 1, 2, 3, 4].map((attemptNum) =>
      planStreamAttempt({
        attemptNum,
        url,
        rawUrl,
        isLikelyMp4: false,
        hlsSupported: true,
        preferNative: true,
      })
    );
    expect(webOsPlans[0]).toEqual({ mode: 'native', targetUrl: url });
    expect(webOsPlans[1]).toEqual({ mode: 'native', targetUrl: rawUrl });
    expect(webOsPlans[2]).toEqual({ mode: 'hls', targetUrl: url });
    expect(webOsPlans[3]).toEqual({ mode: 'native', targetUrl: url });
    expect(webOsPlans[4]).toEqual({ mode: 'hls', targetUrl: url });

    // Desktop Chromium (preferNative=false): hls.js on 0, 2, 4; native on 1, 3
    const desktopPlans = [0, 1, 2, 3, 4].map((attemptNum) =>
      planStreamAttempt({
        attemptNum,
        url,
        rawUrl,
        isLikelyMp4: false,
        hlsSupported: true,
        preferNative: false,
      })
    );
    expect(desktopPlans[0]).toEqual({ mode: 'hls', targetUrl: url });
    expect(desktopPlans[1]).toEqual({ mode: 'native', targetUrl: rawUrl });
    expect(desktopPlans[2]).toEqual({ mode: 'hls', targetUrl: url });
    expect(desktopPlans[3]).toEqual({ mode: 'native', targetUrl: url });
    expect(desktopPlans[4]).toEqual({ mode: 'hls', targetUrl: url });

    // MP4 VOD: always native
    const vod0 = planStreamAttempt({
      attemptNum: 0,
      url: 'http://provider.local/movie/1.mp4',
      rawUrl: 'http://provider.local/movie/1.mp4',
      isLikelyMp4: true,
      hlsSupported: true,
      preferNative: true,
    });
    expect(vod0).toEqual({ mode: 'native', targetUrl: 'http://provider.local/movie/1.mp4' });
  });
});


