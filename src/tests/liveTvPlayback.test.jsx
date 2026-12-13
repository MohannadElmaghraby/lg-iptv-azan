import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const hlsInstances = [];

vi.mock('hls.js', () => {
  class MockHls {
    constructor(config) {
      this.config = config;
      this.handlers = {};
      this.sourceUrl = '';
      this.media = null;
      this.attachedWithCleanVideo = false;
      this.destroyed = false;
      this.startLoadCalls = 0;
      this.recoverMediaCalls = 0;
      this.audioTracks = [];
      this.subtitleTracks = [];
      hlsInstances.push(this);
    }

    on(event, fn) {
      if (!this.handlers[event]) this.handlers[event] = [];
      this.handlers[event].push(fn);
    }

    emit(event, data) {
      const list = this.handlers[event] || [];
      for (let i = 0; i < list.length; i += 1) {
        list[i](event, data);
      }
    }

    loadSource(url) {
      this.sourceUrl = url;
    }

    attachMedia(video) {
      this.media = video;
      // Switching from failed native <source> / src to hls.js MUST clear both src and <source> children first!
      this.attachedWithCleanVideo = !video.getAttribute('src') && !video.querySelector('source');
    }

    startLoad() {
      this.startLoadCalls += 1;
    }

    recoverMediaError() {
      this.recoverMediaCalls += 1;
    }

    destroy() {
      this.destroyed = true;
    }
  }

  MockHls.isSupported = () => true;
  MockHls.Events = {
    MANIFEST_PARSED: 'hlsManifestParsed',
    FRAG_LOADED: 'hlsFragLoaded',
    AUDIO_TRACKS_UPDATED: 'hlsAudioTracksUpdated',
    SUBTITLE_TRACKS_UPDATED: 'hlsSubtitleTracksUpdated',
    ERROR: 'hlsError',
  };
  MockHls.ErrorTypes = {
    NETWORK_ERROR: 'networkError',
    MEDIA_ERROR: 'mediaError',
  };

  return { default: MockHls };
});

import Hls from 'hls.js';
import LiveTvView from '../components/LiveTvView.jsx';
import VideoPlayer from '../components/VideoPlayer.jsx';

const SAMPLE_CHANNELS = [
  {
    id: 'xt_live_55',
    streamId: '55',
    source: 'xtream',
    type: 'live',
    title: 'beIN Sports 1 HD',
    group: 'Sports',
    url: 'http://provider.local:8080/live/demo/pass/55.m3u8',
    rawUrl: 'http://provider.local:8080/live/demo/pass/55.ts',
  },
  {
    id: 'xt_live_56',
    streamId: '56',
    source: 'xtream',
    type: 'live',
    title: 'Al Jazeera Live',
    group: 'News',
    url: 'http://provider.local:8080/live/demo/pass/56.m3u8',
    rawUrl: 'http://provider.local:8080/live/demo/pass/56.ts',
  },
];

describe('LG webOS 4.0 & Desktop Live TV Playback Integration', () => {
  let container;
  let root;
  let origPlay;
  let origPause;
  let origLoad;
  let origRaf;
  let origCancelRaf;
  let nativeMounts;
  let nativeFailureMode; // 'none' | 'hls_only' | 'all'

  beforeEach(() => {
    vi.useFakeTimers();
    hlsInstances.length = 0;
    nativeMounts = [];
    nativeFailureMode = 'none';

    // Default: simulate real LG OLED E8 (webOS 4.0 / Chromium 53)
    window.webOS = { platformBack: vi.fn() };
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;

    origRaf = window.requestAnimationFrame;
    origCancelRaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    window.cancelAnimationFrame = (id) => clearTimeout(id);

    origPlay = HTMLMediaElement.prototype.play;
    origPause = HTMLMediaElement.prototype.pause;
    origLoad = HTMLMediaElement.prototype.load;

    HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
    HTMLMediaElement.prototype.pause = vi.fn();
    HTMLMediaElement.prototype.load = vi.fn(function () {
      const sourceEl = this.querySelector('source');
      const src = sourceEl ? sourceEl.getAttribute('src') : (this.getAttribute('src') || '');
      const type = sourceEl ? (sourceEl.getAttribute('type') || '') : '';
      if (!src) return;
      nativeMounts.push({ src, type, usedSourceTag: Boolean(sourceEl) });

      if (nativeFailureMode === 'all') {
        // Real HTML5 fires error on <source> (does not bubble!) when <source> fails
        if (sourceEl) sourceEl.dispatchEvent(new Event('error'));
        else this.dispatchEvent(new Event('error'));
      } else if (nativeFailureMode === 'hls_only' && /\.m3u8(\?.*)?$/i.test(src)) {
        if (sourceEl) sourceEl.dispatchEvent(new Event('error'));
        else this.dispatchEvent(new Event('error'));
      }
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      if (root) root.unmount();
    });
    if (container && container.parentNode) container.parentNode.removeChild(container);
    HTMLMediaElement.prototype.play = origPlay;
    HTMLMediaElement.prototype.pause = origPause;
    HTMLMediaElement.prototype.load = origLoad;
    window.requestAnimationFrame = origRaf;
    window.cancelAnimationFrame = origCancelRaf;
    delete window.webOS;
    vi.useRealTimers();
  });

  function mountLiveTv() {
    act(() => {
      root.render(
        <LiveTvView
          items={SAMPLE_CHANNELS}
          groups={['Sports', 'News']}
          favorites={[]}
          xtreamCreds={null}
          azanSettings={null}
          kidsTimer={null}
          externalPauseReason={null}
          loadingSource={false}
          loadingMessage=""
          onToggleFavorite={vi.fn()}
          onTriggerTestAzan={vi.fn()}
          onBackHome={vi.fn()}
          onOpenAzan={vi.fn()}
          onOpenKids={vi.fn()}
        />
      );
    });
    act(() => {
      vi.advanceTimersByTime(60);
    });
  }

  function clickChannelRow(titleText) {
    const rows = Array.from(container.querySelectorAll('.live-channel-row'));
    const match = rows.find((el) => el.textContent && el.textContent.includes(titleText));
    expect(match).toBeTruthy();
    act(() => {
      match.click();
    });
  }

  it('on LG webOS 4.0, starts Live TV instantly via native <source type="application/vnd.apple.mpegurl"> (Attempt 0)', () => {
    mountLiveTv();
    clickChannelRow('beIN Sports 1 HD');

    expect(hlsInstances.length).toBe(0);
    expect(nativeMounts).toEqual([
      {
        src: SAMPLE_CHANNELS[0].url,
        type: 'application/vnd.apple.mpegurl',
        usedSourceTag: true,
      },
    ]);

    const video = document.querySelector('video.live-video-el');
    act(() => {
      video.dispatchEvent(new Event('loadeddata'));
      video.dispatchEvent(new Event('playing'));
    });
    expect(document.body.textContent).not.toContain('Unable to play this channel');
    expect(document.body.textContent).not.toContain('Reconnecting');
  });

  it('on LG webOS 4.0, fails over from native HLS to native MPEG-TS <source type="video/mp2t"> on Attempt 1', () => {
    nativeFailureMode = 'hls_only';
    mountLiveTv();
    clickChannelRow('beIN Sports 1 HD');

    // Attempt 0 (<source type="application/vnd.apple.mpegurl">) failed via non-bubbling <source> error
    expect(nativeMounts.length).toBe(1);
    expect(nativeMounts[0].type).toBe('application/vnd.apple.mpegurl');

    // After 400ms backoff -> Attempt 1 mounts <source src="...55.ts" type="video/mp2t">!
    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(nativeMounts.length).toBe(2);
    expect(nativeMounts[1]).toEqual({
      src: SAMPLE_CHANNELS[0].rawUrl,
      type: 'video/mp2t',
      usedSourceTag: true,
    });
    expect(hlsInstances.length).toBe(0);
  });

  it('on LG webOS 4.0, if BOTH native HLS and native TS fail, cleanly falls back to hls.js@1.5.20 (enableWorker=false) on Attempt 2', () => {
    nativeFailureMode = 'all';
    mountLiveTv();
    clickChannelRow('beIN Sports 1 HD');

    // Attempt 0: Native HLS failed -> Attempt 1 (400ms): Native TS failed -> Attempt 2 (900ms): hls.js!
    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(nativeMounts.length).toBe(2);
    expect(nativeMounts[1].type).toBe('video/mp2t');

    act(() => {
      vi.advanceTimersByTime(950);
    });
    expect(hlsInstances.length).toBe(1);
    expect(hlsInstances[0].sourceUrl).toBe(SAMPLE_CHANNELS[0].url);
    expect(hlsInstances[0].config.enableWorker).toBe(false);
    expect(hlsInstances[0].attachedWithCleanVideo).toBe(true);

    const video = document.querySelector('video.live-video-el');
    act(() => {
      hlsInstances[0].emit(Hls.Events.MANIFEST_PARSED, { levels: [{ height: 1080 }] });
      video.dispatchEvent(new Event('playing'));
    });
    expect(document.body.textContent).not.toContain('Unable to play this channel');
  });

  it('ignores MEDIA_ERR_ABORTED (code 1) and empty-source spurious Chromium 53 errors', () => {
    mountLiveTv();
    clickChannelRow('beIN Sports 1 HD');
    const video = document.querySelector('video.live-video-el');

    // 1. MEDIA_ERR_ABORTED during reload must be ignored
    Object.defineProperty(video, 'error', { value: { code: 1 }, configurable: true });
    act(() => {
      video.dispatchEvent(new Event('error'));
    });
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(nativeMounts.length).toBe(1);

    // 2. Empty src/source error must be ignored
    Object.defineProperty(video, 'error', { value: { code: 4 }, configurable: true });
    act(() => {
      video.removeAttribute('src');
      while (video.firstChild) video.removeChild(video.firstChild);
      video.dispatchEvent(new Event('error'));
    });
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(nativeMounts.length).toBe(1);
  });

  it('cleanly zaps between channels on LG webOS, detaching old <source> and mounting new channel', () => {
    mountLiveTv();
    clickChannelRow('beIN Sports 1 HD');
    expect(nativeMounts.length).toBe(1);
    expect(nativeMounts[0].src).toBe(SAMPLE_CHANNELS[0].url);

    clickChannelRow('Al Jazeera Live');
    expect(nativeMounts.length).toBe(2);
    expect(nativeMounts[1]).toEqual({
      src: SAMPLE_CHANNELS[1].url,
      type: 'application/vnd.apple.mpegurl',
      usedSourceTag: true,
    });
  });

  it('fullscreen VideoPlayer on LG webOS mounts native <source type> first and falls back to hls.js cleanly on Attempt 2', () => {
    nativeFailureMode = 'all';
    act(() => {
      root.render(
        <VideoPlayer
          item={SAMPLE_CHANNELS[0]}
          startSeconds={0}
          liveChannels={SAMPLE_CHANNELS}
          episodeQueue={[]}
          xtreamCreds={null}
          isFavorite={false}
          externalPauseReason={null}
          onToggleFavorite={vi.fn()}
          onSaveProgress={vi.fn()}
          onSwitchChannel={vi.fn()}
          onSwitchEpisode={vi.fn()}
          onTriggerTestAzan={vi.fn()}
          onClose={vi.fn()}
        />
      );
    });

    expect(nativeMounts[0]).toEqual({
      src: SAMPLE_CHANNELS[0].url,
      type: 'application/vnd.apple.mpegurl',
      usedSourceTag: true,
    });
    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(nativeMounts[1]).toEqual({
      src: SAMPLE_CHANNELS[0].rawUrl,
      type: 'video/mp2t',
      usedSourceTag: true,
    });
    act(() => {
      vi.advanceTimersByTime(950);
    });
    expect(hlsInstances.length).toBe(1);
    expect(hlsInstances[0].config.enableWorker).toBe(false);
    expect(hlsInstances[0].attachedWithCleanVideo).toBe(true);
  });

  it('on Desktop Chromium (non-webOS), starts directly on hls.js (enableWorker=true) and recovers from 503', () => {
    delete window.webOS;
    nativeFailureMode = 'all';
    mountLiveTv();
    clickChannelRow('beIN Sports 1 HD');

    expect(hlsInstances.length).toBe(1);
    expect(hlsInstances[0].config.enableWorker).toBe(true);
    expect(nativeMounts.length).toBe(0);

    // Transient HTTP 503 -> Attempt 1 native -> Attempt 2 hls.js cleanly recovers!
    act(() => {
      hlsInstances[0].emit(Hls.Events.ERROR, {
        fatal: true,
        type: Hls.ErrorTypes.NETWORK_ERROR,
        response: { code: 503 },
      });
    });
    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(nativeMounts.length).toBe(1);
    act(() => {
      vi.advanceTimersByTime(950);
    });
    expect(hlsInstances.length).toBe(2);
    expect(hlsInstances[1].attachedWithCleanVideo).toBe(true);
  });
});
