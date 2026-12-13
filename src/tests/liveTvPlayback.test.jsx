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
      this.attachedWithCleanSrc = false;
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
      // Switching from failed native <video src="..."> back to hls.js MUST clear stale src first!
      this.attachedWithCleanSrc = !video.getAttribute('src');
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

describe('LG webOS 4.0 Live TV Playback & Recovery Integration', () => {
  let container;
  let root;
  let origPlay;
  let origPause;
  let origLoad;
  let origRaf;
  let origCancelRaf;
  let nativeLoadUrls;
  let failNativeStreams;

  beforeEach(() => {
    vi.useFakeTimers();
    hlsInstances.length = 0;
    nativeLoadUrls = [];
    failNativeStreams = true;

    // Simulate real LG OLED E8 (webOS 4.0 / Chromium 53)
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
      const src = this.getAttribute('src') || '';
      if (src) {
        nativeLoadUrls.push(src);
        // Simulate LG webOS 4.0 rejecting plain <video src="...ts|.m3u8">!
        if (failNativeStreams && /\.(ts|m3u8)(\?.*)?$/i.test(src)) {
          this.dispatchEvent(new Event('error'));
        }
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
    // Advance past LiveTvView's 1-frame + 20ms deferred ready timer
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

  it('starts Live TV directly with hls.js on LG webOS 4.0 (never raw .ts first) and clears spinner on first frame', () => {
    mountLiveTv();
    clickChannelRow('beIN Sports 1 HD');

    // Attempt 0 MUST boot hls.js with primary .m3u8, NOT raw .ts on native <video>
    expect(hlsInstances.length).toBe(1);
    expect(hlsInstances[0].sourceUrl).toBe(SAMPLE_CHANNELS[0].url);
    expect(hlsInstances[0].attachedWithCleanSrc).toBe(true);
    expect(nativeLoadUrls).toEqual([]);

    // Manifest parses and first video frame decodes -> zero error banner
    const video = document.querySelector('video.live-video-el');
    expect(video).toBeTruthy();
    act(() => {
      hlsInstances[0].emit(Hls.Events.MANIFEST_PARSED, { levels: [{ height: 1080 }] });
      video.dispatchEvent(new Event('loadeddata'));
      video.dispatchEvent(new Event('playing'));
    });

    expect(document.body.textContent).not.toContain('Unable to play this channel');
    expect(document.body.textContent).not.toContain('Reconnecting');
  });

  it('recovers from transient HTTP 503 manifest error via hls.js retry even when native .ts/.m3u8 fails on LG webOS 4.0', () => {
    mountLiveTv();
    clickChannelRow('beIN Sports 1 HD');
    expect(hlsInstances.length).toBe(1);

    // Attempt 0: server briefly returns HTTP 503 (NOT CORS code=0)
    act(() => {
      hlsInstances[0].emit(Hls.Events.ERROR, {
        fatal: true,
        type: Hls.ErrorTypes.NETWORK_ERROR,
        response: { code: 503 },
      });
    });

    // Must NOT immediately jump to broken .ts before backoff; enters Attempt 1 reconnect
    expect(hlsInstances[0].destroyed).toBe(true);
    expect(nativeLoadUrls).toEqual([]);

    // Advance 600ms -> Attempt 1 tries native .ts fallback (fails immediately on LG webOS 4.0!)
    act(() => {
      vi.advanceTimersByTime(650);
    });
    expect(nativeLoadUrls).toEqual([SAMPLE_CHANNELS[0].rawUrl]);

    // Advance 1500ms -> Attempt 2 MUST retry hls.js cleanly (clearing stale video.src!)
    act(() => {
      vi.advanceTimersByTime(1550);
    });
    expect(hlsInstances.length).toBe(2);
    expect(hlsInstances[1].sourceUrl).toBe(SAMPLE_CHANNELS[0].url);
    expect(hlsInstances[1].attachedWithCleanSrc).toBe(true);

    // Attempt 2 succeeds -> plays cleanly with zero error
    const video = document.querySelector('video.live-video-el');
    act(() => {
      hlsInstances[1].emit(Hls.Events.MANIFEST_PARSED, { levels: [] });
      video.dispatchEvent(new Event('playing'));
    });
    expect(document.body.textContent).not.toContain('Unable to play this channel');
  });

  it('falls back to native ONCE on genuine CORS code=0, then still retries hls.js if native fails', () => {
    mountLiveTv();
    clickChannelRow('beIN Sports 1 HD');
    expect(hlsInstances.length).toBe(1);

    // Attempt 0: genuine CORS-blocked XHR (response.code === 0)
    act(() => {
      hlsInstances[0].emit(Hls.Events.ERROR, {
        fatal: true,
        type: Hls.ErrorTypes.NETWORK_ERROR,
        response: { code: 0 },
      });
    });

    // Immediately tried native rawUrl ONCE with 0ms delay
    expect(nativeLoadUrls).toEqual([SAMPLE_CHANNELS[0].rawUrl]);

    // Because native ALSO failed on LG webOS 4.0, it schedules Attempt 1 -> Attempt 2 retries hls.js!
    act(() => {
      vi.advanceTimersByTime(650); // Attempt 1 (native)
    });
    act(() => {
      vi.advanceTimersByTime(1550); // Attempt 2 (hls.js!)
    });
    expect(hlsInstances.length).toBe(2);
    expect(hlsInstances[1].sourceUrl).toBe(SAMPLE_CHANNELS[0].url);
    expect(hlsInstances[1].attachedWithCleanSrc).toBe(true);
  });

  it('ignores spurious Chromium 53 error events on empty video src without triggering retries', () => {
    mountLiveTv();
    clickChannelRow('beIN Sports 1 HD');
    const video = document.querySelector('video.live-video-el');

    // Destroy hls manually and ensure src is empty, then fire a spurious Chromium 53 error event
    act(() => {
      hlsInstances[0].emit(Hls.Events.MANIFEST_PARSED, { levels: [] });
      video.removeAttribute('src');
      video.dispatchEvent(new Event('error'));
    });

    // Advance timers -> must NOT have scheduled any retry or created another Hls instance
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(hlsInstances.length).toBe(1);
    expect(nativeLoadUrls).toEqual([]);
  });

  it('cleanly switches channels on LG webOS without decoder/error leaks', () => {
    mountLiveTv();
    clickChannelRow('beIN Sports 1 HD');
    expect(hlsInstances.length).toBe(1);
    expect(hlsInstances[0].sourceUrl).toBe(SAMPLE_CHANNELS[0].url);

    clickChannelRow('Al Jazeera Live');
    expect(hlsInstances[0].destroyed).toBe(true);
    expect(hlsInstances.length).toBe(2);
    expect(hlsInstances[1].sourceUrl).toBe(SAMPLE_CHANNELS[1].url);
    expect(hlsInstances[1].attachedWithCleanSrc).toBe(true);
    expect(nativeLoadUrls).toEqual([]);
  });

  it('fullscreen VideoPlayer starts Live TV on hls.js first on LG webOS 4.0 and recovers after 503', () => {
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

    // Attempt 0 MUST start with hls.js, NOT raw .ts
    expect(hlsInstances.length).toBe(1);
    expect(hlsInstances[0].sourceUrl).toBe(SAMPLE_CHANNELS[0].url);
    expect(nativeLoadUrls).toEqual([]);

    // Transient 503 -> Attempt 1 native (fails on webOS 4.0) -> Attempt 2 hls.js cleanly recovers!
    act(() => {
      hlsInstances[0].emit(Hls.Events.ERROR, {
        fatal: true,
        type: Hls.ErrorTypes.NETWORK_ERROR,
        response: { code: 503 },
      });
    });
    act(() => {
      vi.advanceTimersByTime(650);
    });
    expect(nativeLoadUrls).toEqual([SAMPLE_CHANNELS[0].rawUrl]);
    act(() => {
      vi.advanceTimersByTime(1550);
    });
    expect(hlsInstances.length).toBe(2);
    expect(hlsInstances[1].sourceUrl).toBe(SAMPLE_CHANNELS[0].url);
    expect(hlsInstances[1].attachedWithCleanSrc).toBe(true);

    const video = container.querySelector('video.player-video-el');
    act(() => {
      hlsInstances[1].emit(Hls.Events.MANIFEST_PARSED, { levels: [] });
      video.dispatchEvent(new Event('playing'));
    });
    expect(container.textContent).not.toContain('Stream Error');
  });
});
