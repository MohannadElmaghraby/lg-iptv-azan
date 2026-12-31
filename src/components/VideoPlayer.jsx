import React, { useEffect, useRef, useState, useCallback } from 'react';
import Hls from 'hls.js';
import { formatPlaybackTime } from '../utils/watchProgress.js';
import { WEBOS_KEYS } from '../utils/spatialNav.js';
import { fetchXtreamShortEpg } from '../utils/xtreamClient.js';
import AppIcon from './AppIcon.jsx';
import LoadingSpinner from './LoadingSpinner.jsx';
import AspectRatioDrawer from './AspectRatioDrawer.jsx';
import {
  DEFAULT_ASPECT_STATE,
  buildVideoAspectStyle,
  getAspectDisplayLabel,
  isDefaultAspectState,
} from '../utils/videoAspect.js';
import {
  MAX_AUTO_RETRIES,
  RETRY_BACKOFF_MS,
  MAX_BG_HLS_RECOVERIES,
  buildResilientHlsConfig,
  isWebOsTv,
  shouldPreferNativeLive,
  planStreamAttempt,
  attachNativeSource,
  detachVideoSource,
  getBufferedAheadSeconds,
  getBufferedEndPercent,
  canSoftRecoverHlsInBackground,
  createStallWatchdog,
} from '../utils/streamResilience.js';

export default function VideoPlayer({
  item,
  startSeconds,
  liveChannels,
  episodeQueue,
  xtreamCreds,
  isFavorite,
  externalPauseReason,
  onToggleFavorite,
  onSaveProgress,
  onSwitchChannel,
  onSwitchEpisode,
  onTriggerTestAzan,
  onClose,
}) {
  const videoRef = useRef(null);
  const hlsRef = useRef(null);
  const osdTimerRef = useRef(null);
  const hudTimerRef = useRef(null);
  const holdIntervalRef = useRef(null);
  const holdStepCountRef = useRef(0);
  const keyHoldTimeoutRef = useRef(null);
  const keyHoldIntervalRef = useRef(null);
  const keyHoldDirRef = useRef(0);
  const keyHoldStepsRef = useRef(0);
  const osdNavModeRef = useRef(false);
  const didMouseDownRef = useRef(false);
  const playPauseBtnRef = useRef(null);
  const seekBarRef = useRef(null);
  const nextEpBannerBtnRef = useRef(null);
  const errorRetryBtnRef = useRef(null);
  const wasPlayingRef = useRef(false);
  const prevPauseReasonRef = useRef(null);
  const externalPauseReasonRef = useRef(externalPauseReason);
  externalPauseReasonRef.current = externalPauseReason;
  const initialSeekDoneRef = useRef(false);
  const resumeTargetRef = useRef(0);

  const [osdVisible, setOsdVisible] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(true);
  const [episodeEnded, setEpisodeEnded] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedPct, setBufferedPct] = useState(0);
  const [aspectState, setAspectState] = useState(DEFAULT_ASPECT_STATE);
  const [hudToast, setHudToast] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [retryStatus, setRetryStatus] = useState('');
  const [manualRetryCount, setManualRetryCount] = useState(0);
  const [usingNativeFallback, setUsingNativeFallback] = useState(false);

  // Quality, Audio, Subtitles (CC)
  const [qualities, setQualities] = useState([]);
  const [selectedQuality, setSelectedQuality] = useState(-1);
  const [audioTracks, setAudioTracks] = useState([]);
  const [selectedAudio, setSelectedAudio] = useState(0);
  const [subtitleTracks, setSubtitleTracks] = useState([]);
  const [selectedSubtitle, setSelectedSubtitle] = useState(-1);
  const [activeCueText, setActiveCueText] = useState('');
  const [openDrawer, setOpenDrawer] = useState(null);

  // Xtream EPG
  const [epgList, setEpgList] = useState([]);

  // Resolve Previous / Next Episode when watching a Series
  let currentEpIdx = -1;
  if (item && item.type === 'series' && Array.isArray(episodeQueue) && episodeQueue.length > 1) {
    for (let i = 0; i < episodeQueue.length; i += 1) {
      const q = episodeQueue[i];
      if (
        (q.id && item.id && q.id === item.id) ||
        (q.episodeId && item.episodeId && String(q.episodeId) === String(item.episodeId)) ||
        (q.url && item.url && q.url === item.url) ||
        (q.season && q.episode && item.season && item.episode &&
          Number(q.season) === Number(item.season) && Number(q.episode) === Number(item.episode))
      ) {
        currentEpIdx = i;
        break;
      }
    }
  }
  const prevEpisode = currentEpIdx > 0 ? episodeQueue[currentEpIdx - 1] : null;
  const nextEpisode = currentEpIdx >= 0 && currentEpIdx < episodeQueue.length - 1
    ? episodeQueue[currentEpIdx + 1]
    : null;
  const nextEpisodeRef = useRef(nextEpisode);
  nextEpisodeRef.current = nextEpisode;

  const showHudToast = useCallback(function (text) {
    setHudToast(text);
    if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
    hudTimerRef.current = setTimeout(function () {
      setHudToast('');
    }, 1800);
  }, []);

  const hideOsd = useCallback(function () {
    if (osdTimerRef.current) {
      clearTimeout(osdTimerRef.current);
      osdTimerRef.current = null;
    }
    osdNavModeRef.current = false;
    setOpenDrawer(null);
    setOsdVisible(false);
    try {
      const osdEl = document.querySelector('.player-osd');
      if (osdEl && document.activeElement && osdEl.contains(document.activeElement)) {
        document.activeElement.blur();
      }
    } catch (e) { /* ignore */ }
  }, []);

  const showOsd = useCallback(function (enterNavMode, preferredFocusTarget) {
    setOsdVisible(true);
    if (enterNavMode === true) {
      osdNavModeRef.current = true;
    }
    if (osdTimerRef.current) clearTimeout(osdTimerRef.current);
    osdTimerRef.current = setTimeout(function () {
      osdNavModeRef.current = false;
      setOsdVisible(false);
      setOpenDrawer(null);
    }, 5000);
    if (enterNavMode === true) {
      setTimeout(function () {
        if (preferredFocusTarget === 'seekbar' && seekBarRef.current) {
          try { seekBarRef.current.focus(); } catch (e) { /* ignore */ }
          return;
        }
        if (preferredFocusTarget === 'play' && playPauseBtnRef.current) {
          try { playPauseBtnRef.current.focus(); } catch (e) { /* ignore */ }
          return;
        }
        const osdEl = document.querySelector('.player-osd');
        if (osdEl && (!document.activeElement || !osdEl.contains(document.activeElement))) {
          if (playPauseBtnRef.current) {
            try { playPauseBtnRef.current.focus(); } catch (e) { /* ignore */ }
          }
        }
      }, 20);
    }
  }, []);

  const stopKeyHoldSeek = useCallback(function () {
    if (keyHoldTimeoutRef.current) {
      clearTimeout(keyHoldTimeoutRef.current);
      keyHoldTimeoutRef.current = null;
    }
    if (keyHoldIntervalRef.current) {
      clearInterval(keyHoldIntervalRef.current);
      keyHoldIntervalRef.current = null;
    }
    keyHoldDirRef.current = 0;
    keyHoldStepsRef.current = 0;
  }, []);

  const stopHoldSeek = useCallback(function () {
    if (holdIntervalRef.current) {
      clearInterval(holdIntervalRef.current);
      holdIntervalRef.current = null;
    }
    holdStepCountRef.current = 0;
    stopKeyHoldSeek();
  }, [stopKeyHoldSeek]);

  useEffect(function () {
    osdNavModeRef.current = false;
    setOsdVisible(false);
    setEpisodeEnded(false);
    return function () {
      if (osdTimerRef.current) clearTimeout(osdTimerRef.current);
      if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
      stopHoldSeek();
    };
  }, [item && item.id, stopHoldSeek]);

  useEffect(function () {
    let active = true;
    setEpgList([]);
    if (item && item.type === 'live' && item.source === 'xtream' && item.streamId && xtreamCreds) {
      fetchXtreamShortEpg(xtreamCreds, item.streamId, 2).then(function (list) {
        if (active) setEpgList(list);
      });
    }
    return function () { active = false; };
  }, [item, xtreamCreds]);

  const refreshTracks = useCallback(function () {
    const video = videoRef.current;
    const hls = hlsRef.current;
    const subs = [];

    if (hls && Array.isArray(hls.subtitleTracks) && hls.subtitleTracks.length > 0) {
      for (let i = 0; i < hls.subtitleTracks.length; i += 1) {
        const t = hls.subtitleTracks[i];
        subs.push({
          source: 'hls',
          index: i,
          label: t.name || t.lang || ('Track ' + (i + 1)),
          lang: t.lang || '',
        });
      }
    } else if (video && video.textTracks) {
      for (let i = 0; i < video.textTracks.length; i += 1) {
        const tt = video.textTracks[i];
        if (tt.kind === 'subtitles' || tt.kind === 'captions' || !tt.kind) {
          subs.push({
            source: 'native',
            index: i,
            label: tt.label || tt.language || ('Subtitle ' + (i + 1)),
            lang: tt.language || '',
          });
        }
      }
    }

    setSubtitleTracks(subs);

    if (hls && Array.isArray(hls.audioTracks) && hls.audioTracks.length > 0) {
      setAudioTracks(
        hls.audioTracks.map(function (a, idx) {
          return {
            index: idx,
            label: a.name || a.lang || ('Audio ' + (idx + 1)),
          };
        })
      );
    } else if (video && video.audioTracks && video.audioTracks.length > 0) {
      const natAudio = [];
      for (let j = 0; j < video.audioTracks.length; j += 1) {
        const at = video.audioTracks[j];
        natAudio.push({
          index: j,
          label: at.label || at.language || ('Audio ' + (j + 1)),
        });
      }
      setAudioTracks(natAudio);
    }
  }, []);

  useEffect(function () {
    const video = videoRef.current;
    const hls = hlsRef.current;
    setActiveCueText('');

    if (hls && Array.isArray(hls.subtitleTracks) && hls.subtitleTracks.length > 0) {
      hls.subtitleTrack = selectedSubtitle;
    }

    if (!video || !video.textTracks) return undefined;

    const cleanupListeners = [];
    for (let i = 0; i < video.textTracks.length; i += 1) {
      const track = video.textTracks[i];
      if (selectedSubtitle === -1) {
        track.mode = 'disabled';
      } else if (i === selectedSubtitle) {
        track.mode = 'hidden';
        const onCueChange = function () {
          try {
            const cues = track.activeCues;
            if (cues && cues.length > 0) {
              const lines = [];
              for (let c = 0; c < cues.length; c += 1) {
                if (cues[c].text) lines.push(cues[c].text.replace(/<[^>]+>/g, ''));
              }
              setActiveCueText(lines.join('\n'));
            } else {
              setActiveCueText('');
            }
          } catch (e) {
            setActiveCueText('');
          }
        };
        track.addEventListener('cuechange', onCueChange);
        cleanupListeners.push(function () {
          track.removeEventListener('cuechange', onCueChange);
        });
      } else {
        track.mode = 'disabled';
      }
    }

    return function () {
      for (let k = 0; k < cleanupListeners.length; k += 1) {
        cleanupListeners[k]();
      }
    };
  }, [selectedSubtitle, subtitleTracks]);

  // Reset saved reconnect timestamp when switching items/episodes
  useEffect(function () {
    resumeTargetRef.current = startSeconds > 0 ? startSeconds : 0;
  }, [item && item.id, startSeconds]);

  // Focus Retry Now button automatically if Stream Error appears after all auto-retries fail
  useEffect(function () {
    if (!errorMsg) return undefined;
    const t = setTimeout(function () {
      if (errorRetryBtnRef.current) {
        try { errorRetryBtnRef.current.focus(); } catch (e) { /* ignore */ }
      }
    }, 30);
    return function () { clearTimeout(t); };
  }, [errorMsg]);

  // Fast HLS + Native Playback with deep buffer, silent background HLS recovery & stall watchdog
  useEffect(function () {
    const video = videoRef.current;
    if (!video || !item || !item.url) return undefined;

    let cancelled = false;
    let retryCount = 0;
    let retryTimer = null;
    let bgHlsTimer = null;
    let stableTimer = null;
    let exhausted = false;
    let isDetaching = false;
    let bgHlsRecoveries = 0;
    let hlsMediaRetried = false;
    let hasLoadedManifest = false;
    let triedFastNative = false;
    let lastKnownTime = resumeTargetRef.current || 0;
    let lastKnownDur = 0;
    let lastBufferedRounded = -1;

    setErrorMsg('');
    setRetryStatus('');
    setUsingNativeFallback(false);
    setIsBuffering(true);
    setQualities([]);
    setSelectedQuality(-1);
    setAudioTracks([]);
    setSelectedAudio(0);
    setSubtitleTracks([]);
    setSelectedSubtitle(-1);
    setActiveCueText('');
    setCurrentTime(lastKnownTime);
    setDuration(0);
    setBufferedPct(0);
    initialSeekDoneRef.current = false;

    const url = item.url;
    const rawUrl = item.rawUrl || url;
    const isLikelyMp4 = /\.(mp4|mkv|webm|mov|m4v)(\?.*)?$/i.test(url);
    const isWebOs = isWebOsTv();
    const preferNativeLive = item.type === 'live' && shouldPreferNativeLive(video);

    const clearRetryTimers = function () {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (bgHlsTimer) {
        clearTimeout(bgHlsTimer);
        bgHlsTimer = null;
      }
      if (stableTimer) {
        clearTimeout(stableTimer);
        stableTimer = null;
      }
    };

    const destroyHls = function () {
      if (bgHlsTimer) {
        clearTimeout(bgHlsTimer);
        bgHlsTimer = null;
      }
      if (hlsRef.current) {
        try { hlsRef.current.destroy(); } catch (e) { /* ignore */ }
        hlsRef.current = null;
      }
    };

    const updateBufferedBar = function () {
      const d = (isFinite(video.duration) && video.duration > 0) ? video.duration : lastKnownDur;
      if (d <= 0) return;
      const pct = Math.round(getBufferedEndPercent(video, d));
      if (pct !== lastBufferedRounded) {
        lastBufferedRounded = pct;
        setBufferedPct(pct);
      }
    };

    const onNativeError = function () {
      if (cancelled || isDetaching || hlsRef.current) return;
      const err = video.error;
      if (err && err.code === 1) return;
      const hasActiveSource = Boolean(video.getAttribute('src') || (video.querySelector && video.querySelector('source')));
      if (!hasActiveSource) return;
      scheduleRetry('error');
    };

    const startNativePlayback = function (fallbackUrl) {
      setUsingNativeFallback(true);
      destroyHls();
      const nextSrc = fallbackUrl || url;
      isDetaching = true;
      detachVideoSource(video);
      isDetaching = false;
      attachNativeSource(video, nextSrc, {
        useSourceTag: isWebOs && item.type === 'live',
        onSourceError: onNativeError,
      });
    };

    const startHlsPlayback = function (targetUrl) {
      setUsingNativeFallback(false);
      destroyHls();
      bgHlsRecoveries = 0;
      hlsMediaRetried = false;
      hasLoadedManifest = false;
      isDetaching = true;
      detachVideoSource(video);
      isDetaching = false;
      const hls = new Hls(buildResilientHlsConfig(item.type === 'live'));
      hlsRef.current = hls;
      hls.loadSource(targetUrl);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, function (_ev, data) {
        if (cancelled) return;
        hasLoadedManifest = true;
        if (data && Array.isArray(data.levels)) {
          setQualities(
            data.levels.map(function (lvl, idx) {
              return {
                index: idx,
                label: lvl.height ? lvl.height + 'p' : 'Level ' + (idx + 1),
              };
            })
          );
        }
        refreshTracks();
        video.play().catch(function () {});
      });

      // Reset silent background recovery budget whenever fragments load cleanly again
      hls.on(Hls.Events.FRAG_LOADED, function () {
        if (cancelled) return;
        bgHlsRecoveries = 0;
        updateBufferedBar();
      });

      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, refreshTracks);
      hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, refreshTracks);

      hls.on(Hls.Events.ERROR, function (_ev, data) {
        if (cancelled || !data || !data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !hlsMediaRetried) {
          hlsMediaRetried = true;
          hls.recoverMediaError();
          return;
        }
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          // If XHR was outright CORS-blocked (HTTP status 0) before manifest ever parsed,
          // try native <video> once right away instead of waiting for retry backoff.
          const isCorsBlocked = Boolean(data.response && data.response.code === 0);
          if (!hasLoadedManifest && isCorsBlocked && !triedFastNative) {
            triedFastNative = true;
            destroyHls();
            startNativePlayback(rawUrl !== url ? rawUrl : url);
            return;
          }
          const ahead = getBufferedAheadSeconds(video);
          // If buffered video is still playing ahead, silently reconnect in the background
          // WITHOUT destroying hls or interrupting the picture!
          if (canSoftRecoverHlsInBackground(ahead, bgHlsRecoveries, MAX_BG_HLS_RECOVERIES)) {
            bgHlsRecoveries += 1;
            const bgDelay = Math.min(3000, bgHlsRecoveries * 900);
            if (bgHlsTimer) clearTimeout(bgHlsTimer);
            bgHlsTimer = setTimeout(function () {
              bgHlsTimer = null;
              if (!cancelled && hlsRef.current === hls) {
                try { hls.startLoad(); } catch (e) { /* ignore */ }
              }
            }, bgDelay);
            return;
          }
          // Even with empty buffer, give hls.startLoad() one immediate shot after manifest loaded
          if (hasLoadedManifest && bgHlsRecoveries === 0) {
            bgHlsRecoveries += 1;
            try { hls.startLoad(); } catch (e) { /* ignore */ }
            return;
          }
        }
        destroyHls();
        scheduleRetry('hls');
      });
    };

    const launchStream = function (attemptNum) {
      if (cancelled) return;
      if (item.type !== 'live' && lastKnownTime > 0) {
        resumeTargetRef.current = lastKnownTime;
      }
      initialSeekDoneRef.current = false;
      watchdog.reset(false);

      const plan = planStreamAttempt({
        attemptNum,
        url,
        rawUrl,
        isLikelyMp4,
        hlsSupported: Hls.isSupported(),
        preferNative: preferNativeLive,
      });
      if (plan.mode === 'hls') {
        startHlsPlayback(plan.targetUrl);
      } else {
        startNativePlayback(plan.targetUrl);
      }
    };

    const scheduleRetry = function (reason) {
      if (cancelled || retryTimer) return;
      if (stableTimer) {
        clearTimeout(stableTimer);
        stableTimer = null;
      }
      if (retryCount >= MAX_AUTO_RETRIES) {
        exhausted = true;
        setIsBuffering(false);
        setRetryStatus('');
        if (reason === 'disconnect' && lastKnownTime >= 5) {
          setErrorMsg('Stream disconnected at ' + formatPlaybackTime(lastKnownTime) + ' after ' + MAX_AUTO_RETRIES + ' reconnect attempts. Your progress was saved.');
        } else if (reason === 'stall' && lastKnownTime >= 5) {
          setErrorMsg('Stream stalled at ' + formatPlaybackTime(lastKnownTime) + ' after ' + MAX_AUTO_RETRIES + ' reconnect attempts. Your progress was saved.');
        } else {
          setErrorMsg('Unable to play this stream after ' + MAX_AUTO_RETRIES + ' reconnect attempts. Check the stream or press Retry Now.');
        }
        return;
      }
      retryCount += 1;
      const attempt = retryCount;
      const delayMs = RETRY_BACKOFF_MS[Math.min(attempt - 1, RETRY_BACKOFF_MS.length - 1)];
      setErrorMsg('');
      setIsBuffering(true);
      setRetryStatus('Reconnecting to stream (Attempt ' + attempt + ' of ' + MAX_AUTO_RETRIES + ')...');
      retryTimer = setTimeout(function () {
        retryTimer = null;
        if (cancelled) return;
        launchStream(attempt);
      }, delayMs);
    };

    const watchdog = createStallWatchdog({
      getVideo: function () { return video; },
      isBlocked: function () {
        return cancelled || exhausted || Boolean(retryTimer) || Boolean(bgHlsTimer) || Boolean(externalPauseReasonRef.current);
      },
      onStallDetected: function () {
        if (cancelled) return;
        // If HLS is active and stalled, try a non-destructive reload first if budget allows
        if (hlsRef.current && bgHlsRecoveries < 2) {
          bgHlsRecoveries += 1;
          try { hlsRef.current.startLoad(); } catch (e) { /* ignore */ }
          return;
        }
        destroyHls();
        scheduleRetry('stall');
      },
    });

    launchStream(0);
    watchdog.start();

    const onLoadedMeta = function () {
      const targetSec = resumeTargetRef.current || startSeconds || 0;
      if (!initialSeekDoneRef.current && targetSec > 0 && item.type !== 'live') {
        try {
          video.currentTime = targetSec;
          lastKnownTime = targetSec;
        } catch (e) { /* ignore */ }
        initialSeekDoneRef.current = true;
      }
      const d = isFinite(video.duration) ? video.duration : 0;
      if (d > 0) lastKnownDur = d;
      setDuration(d);
      updateBufferedBar();
      refreshTracks();
    };

    const onTimeUpdate = function () {
      const cur = video.currentTime || 0;
      const d = isFinite(video.duration) ? video.duration : 0;
      if (cur > 0) {
        lastKnownTime = cur;
        if (item.type !== 'live') resumeTargetRef.current = cur;
      }
      if (d > 0) lastKnownDur = d;
      setCurrentTime(cur);
      if (d > 0) setDuration(d);
      updateBufferedBar();
    };

    let openedRecorded = false;
    const isNearStreamEnd = function (actualCur, dur) {
      return Boolean(dur >= 60 && (actualCur >= dur * 0.90 || (dur - actualCur) <= 45));
    };
    const emitProgress = function (completedFlag) {
      if (!onSaveProgress || !item || item.type === 'live') return;
      const dur = (isFinite(video.duration) && video.duration > 0) ? video.duration : lastKnownDur;
      const liveCur = video.currentTime || 0;
      const actualCur = liveCur > 0 ? liveCur : lastKnownTime;
      const trulyCompleted = Boolean(completedFlag && isNearStreamEnd(actualCur, dur));
      const cur = trulyCompleted ? dur : actualCur;
      onSaveProgress({
        id: item.id,
        type: item.type,
        title: item.title,
        group: item.group,
        logo: item.logo,
        url: item.url,
        currentTime: cur,
        duration: dur,
        completed: trulyCompleted,
        nextEpisode: nextEpisodeRef.current || null,
        seriesId: item.seriesId,
        seriesTitle: item.seriesTitle,
        season: item.season,
        episode: item.episode,
        source: item.source,
      });
    };

    const onPlay = function () {
      setIsPlaying(true);
      setEpisodeEnded(false);
      if (!openedRecorded) {
        openedRecorded = true;
        emitProgress(false);
      }
    };
    const onPause = function () {
      setIsPlaying(false);
      const cur = video.currentTime || lastKnownTime;
      if (cur >= 5) {
        emitProgress(false);
      }
    };
    const onWaiting = function () { setIsBuffering(true); };
    const onCanPlay = function () {
      setIsBuffering(false);
      setRetryStatus('');
      setErrorMsg('');
      updateBufferedBar();
    };
    const onPlaying = function () {
      setIsBuffering(false);
      setRetryStatus('');
      setErrorMsg('');
      setIsPlaying(true);
      setEpisodeEnded(false);
      watchdog.markPlaying();
      if (!openedRecorded) {
        openedRecorded = true;
        emitProgress(false);
      }
      // Once playback runs smoothly for 5s, reset retry counters so future hiccups get fresh retries
      if (stableTimer) clearTimeout(stableTimer);
      stableTimer = setTimeout(function () {
        stableTimer = null;
        if (!cancelled) {
          retryCount = 0;
          bgHlsRecoveries = 0;
        }
      }, 5000);
    };
    const onEnded = function () {
      setIsPlaying(false);
      if (item.type === 'live') {
        scheduleRetry('disconnect');
        return;
      }
      const dur = (isFinite(video.duration) && video.duration > 0) ? video.duration : lastKnownDur;
      const liveCur = video.currentTime || 0;
      const actualCur = liveCur > 0 ? liveCur : lastKnownTime;
      const nearEnd = dur > 0 && (actualCur >= dur * 0.90 || (dur - actualCur) <= 45);
      if (nearEnd) {
        setEpisodeEnded(true);
        emitProgress(true);
      } else {
        // Stream cut out early (IPTV EOF/disconnect): save real timestamp & auto-reconnect!
        emitProgress(false);
        scheduleRetry('disconnect');
      }
    };
    video.addEventListener('loadedmetadata', onLoadedMeta);
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('progress', updateBufferedBar);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('loadeddata', onCanPlay);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('ended', onEnded);
    video.addEventListener('error', onNativeError);
    if (video.textTracks && video.textTracks.addEventListener) {
      video.textTracks.addEventListener('addtrack', refreshTracks);
    }

    return function () {
      cancelled = true;
      isDetaching = true;
      watchdog.stop();
      clearRetryTimers();
      if (onSaveProgress && item.type !== 'live') {
        const finalDur = (isFinite(video.duration) && video.duration > 0) ? video.duration : lastKnownDur;
        const finalCur = (video.currentTime && video.currentTime > 0) ? video.currentTime : lastKnownTime;
        onSaveProgress({
          id: item.id,
          type: item.type,
          title: item.title,
          group: item.group,
          logo: item.logo,
          url: item.url,
          currentTime: finalCur,
          duration: finalDur,
          nextEpisode: nextEpisodeRef.current || null,
          seriesId: item.seriesId,
          seriesTitle: item.seriesTitle,
          season: item.season,
          episode: item.episode,
          source: item.source,
        });
      }
      video.removeEventListener('loadedmetadata', onLoadedMeta);
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('progress', updateBufferedBar);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('loadeddata', onCanPlay);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('error', onNativeError);
      if (video.textTracks && video.textTracks.removeEventListener) {
        video.textTracks.removeEventListener('addtrack', refreshTracks);
      }
      destroyHls();
      detachVideoSource(video);
    };
  }, [item, startSeconds, manualRetryCount, refreshTracks]);

  // Periodic watch progress save
  useEffect(function () {
    if (!item || item.type === 'live' || !onSaveProgress) return undefined;
    const interval = setInterval(function () {
      const video = videoRef.current;
      if (video && !video.paused && video.currentTime >= 5) {
        onSaveProgress({
          id: item.id,
          type: item.type,
          title: item.title,
          group: item.group,
          logo: item.logo,
          url: item.url,
          currentTime: video.currentTime,
          duration: isFinite(video.duration) ? video.duration : 0,
          nextEpisode: nextEpisodeRef.current || null,
          seriesId: item.seriesId,
          seriesTitle: item.seriesTitle,
          season: item.season,
          episode: item.episode,
          source: item.source,
        });
      }
    }, 4000);
    return function () { clearInterval(interval); };
  }, [item, onSaveProgress]);

  // Auto-pause & auto-resume for Azan and Kids Lock
  useEffect(function () {
    const video = videoRef.current;
    if (!video) return;

    if (externalPauseReason && !prevPauseReasonRef.current) {
      wasPlayingRef.current = !video.paused;
      if (!video.paused) {
        video.pause();
      }
    } else if (!externalPauseReason && prevPauseReasonRef.current) {
      if (prevPauseReasonRef.current === 'azan' && wasPlayingRef.current) {
        video.play().catch(function () {});
      }
      wasPlayingRef.current = false;
    }

    prevPauseReasonRef.current = externalPauseReason;
  }, [externalPauseReason]);

  const togglePlayPause = useCallback(function () {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().catch(function () {});
      showHudToast('▶ Playing');
    } else {
      video.pause();
      showHudToast('⏸ Paused');
    }
    showOsd();
  }, [showOsd, showHudToast]);

  const seekBy = useCallback(function (deltaSeconds, enterNavMode) {
    const video = videoRef.current;
    if (!video) return;
    const canSeek = (item && item.type !== 'live') || (video.seekable && video.seekable.length > 0 && isFinite(video.duration));
    if (!canSeek) return;
    const maxDur = isFinite(video.duration) ? video.duration : Infinity;
    const next = Math.max(0, Math.min(maxDur, (video.currentTime || 0) + deltaSeconds));
    video.currentTime = next;
    setCurrentTime(next);
    showOsd(enterNavMode === true);
  }, [item, showOsd]);

  // Long-press / hold accelerating seek (-10s -> -30s -> -60s)
  const startHoldSeek = useCallback(function (direction) {
    stopHoldSeek();
    seekBy(direction * 10, true);
    holdStepCountRef.current = 1;
    holdIntervalRef.current = setInterval(function () {
      holdStepCountRef.current += 1;
      const step = holdStepCountRef.current >= 7 ? 60 : holdStepCountRef.current >= 3 ? 30 : 10;
      seekBy(direction * step, true);
    }, 220);
  }, [seekBy, stopHoldSeek]);

  const handleStartOver = function () {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = 0;
    video.play().catch(function () {});
    showHudToast('↺ Started Over');
    showOsd(true);
  };

  const handleJumpEpisode = useCallback(function (targetEp) {
    if (!targetEp || !onSwitchEpisode) return;
    setEpisodeEnded(false);
    hideOsd();
    onSwitchEpisode(targetEp);
  }, [onSwitchEpisode, hideOsd]);

  const zapChannel = useCallback(function (dir) {
    if (!item || item.type !== 'live' || !Array.isArray(liveChannels) || liveChannels.length < 2) return;
    let idx = -1;
    for (let i = 0; i < liveChannels.length; i += 1) {
      if (liveChannels[i].id === item.id) {
        idx = i;
        break;
      }
    }
    if (idx === -1) idx = 0;
    const nextIdx = (idx + dir + liveChannels.length) % liveChannels.length;
    onSwitchChannel(liveChannels[nextIdx]);
    showOsd(false);
  }, [item, liveChannels, onSwitchChannel, showOsd]);

  const handleChangeAspect = function (nextState) {
    setAspectState(nextState);
    showHudToast('Aspect: ' + getAspectDisplayLabel(nextState));
    showOsd(true);
  };

  useEffect(function () {
    if (openDrawer === 'aspect') {
      const timer = setTimeout(function () {
        const btn = document.querySelector('.aspect-drawer .aspect-step-btn');
        if (btn && typeof btn.focus === 'function') {
          try { btn.focus(); } catch (e) { /* ignore */ }
        }
      }, 20);
      return function () { clearTimeout(timer); };
    }
    return undefined;
  }, [openDrawer]);

  const cycleSubtitles = function () {
    if (subtitleTracks.length === 0) return;
    if (selectedSubtitle >= subtitleTracks.length - 1) {
      setSelectedSubtitle(-1);
      showHudToast('Subtitles: Off');
    } else {
      const nextSub = selectedSubtitle + 1;
      setSelectedSubtitle(nextSub);
      showHudToast('Subtitles: ' + subtitleTracks[nextSub].label);
    }
    showOsd(true);
  };

  const handleSelectQuality = function (idx) {
    setSelectedQuality(idx);
    if (hlsRef.current) {
      hlsRef.current.currentLevel = idx;
    }
    setOpenDrawer(null);
    showOsd(true);
  };

  const handleSelectAudio = function (idx) {
    setSelectedAudio(idx);
    if (hlsRef.current && hlsRef.current.audioTracks && hlsRef.current.audioTracks.length > idx) {
      hlsRef.current.audioTrack = idx;
    } else if (videoRef.current && videoRef.current.audioTracks) {
      for (let i = 0; i < videoRef.current.audioTracks.length; i += 1) {
        videoRef.current.audioTracks[i].enabled = i === idx;
      }
    }
    setOpenDrawer(null);
    showOsd(true);
  };

  // Player media keys:
  // - Right/Left arrows: immediately seek +10s/-10s (+ hold fast seek) and show the player OSD bar (auto-hides or hides on Back)
  // - Up/Down arrows: open player controls (OSD) in button-navigation mode for Aspect, CC, Audio, Prev/Next Episode, etc.
  // - OK: pause/play directly (unless navigating another OSD button)
  // - Back: close drawer -> hide OSD -> exit video
  useEffect(function () {
    const startArrowKeySeek = function (dir, keepNavMode) {
      stopKeyHoldSeek();
      keyHoldDirRef.current = dir;
      keyHoldStepsRef.current = 1;
      seekBy(dir * 10, Boolean(keepNavMode));
      keyHoldTimeoutRef.current = setTimeout(function () {
        keyHoldIntervalRef.current = setInterval(function () {
          keyHoldStepsRef.current += 1;
          const step = keyHoldStepsRef.current >= 7 ? 60 : keyHoldStepsRef.current >= 3 ? 30 : 10;
          seekBy(dir * step, Boolean(keepNavMode));
        }, 240);
      }, 360);
    };

    const onKeyDown = function (e) {
      if (externalPauseReason) return;
      const code = e.keyCode || e.which;

      // 1. BACK / ESC: close drawer -> hide OSD details first -> exit video on next press
      if (code === WEBOS_KEYS.BACK || code === WEBOS_KEYS.ESCAPE) {
        e.preventDefault();
        e.stopPropagation();
        stopKeyHoldSeek();
        if (openDrawer) {
          setOpenDrawer(null);
        } else if (osdVisible) {
          hideOsd();
        } else {
          onClose();
        }
        return;
      }

      if (code === WEBOS_KEYS.STOP) {
        e.preventDefault();
        e.stopPropagation();
        stopKeyHoldSeek();
        onClose();
        return;
      }

      // 2. Dedicated media keys
      if (code === WEBOS_KEYS.PLAY) {
        e.preventDefault();
        e.stopPropagation();
        if (videoRef.current) videoRef.current.play().catch(function () {});
        showHudToast('▶ Playing');
        return;
      }
      if (code === WEBOS_KEYS.PAUSE) {
        e.preventDefault();
        e.stopPropagation();
        if (videoRef.current) videoRef.current.pause();
        showHudToast('⏸ Paused');
        return;
      }
      if (code === WEBOS_KEYS.MEDIA_PLAY_PAUSE || code === WEBOS_KEYS.SPACE) {
        e.preventDefault();
        e.stopPropagation();
        togglePlayPause();
        return;
      }

      // 3. Middle OK / Enter button: if episode ended and Up Next banner is visible, start next episode;
      // otherwise pause/play directly unless navigating another OSD button (seek bar also toggles pause/play on OK)
      if (code === WEBOS_KEYS.OK) {
        if (errorMsg) {
          return;
        }
        if (episodeEnded && nextEpisode && !osdVisible) {
          e.preventDefault();
          e.stopPropagation();
          handleJumpEpisode(nextEpisode);
          return;
        }
        const osdEl = document.querySelector('.player-osd');
        const active = document.activeElement;
        const onOtherOsdButton =
          osdVisible &&
          osdNavModeRef.current &&
          osdEl &&
          active &&
          active.tagName === 'BUTTON' &&
          osdEl.contains(active) &&
          active !== playPauseBtnRef.current &&
          active !== seekBarRef.current;

        if (!onOtherOsdButton) {
          e.preventDefault();
          e.stopPropagation();
          togglePlayPause();
          return;
        }
        showOsd(true);
        return;
      }

      // 4. Rewind / Fast-Forward dedicated keys (seek immediately + show OSD bar + long press keeps moving)
      if (code === WEBOS_KEYS.REWIND || code === WEBOS_KEYS.FAST_FORWARD) {
        e.preventDefault();
        e.stopPropagation();
        const dir = code === WEBOS_KEYS.FAST_FORWARD ? 1 : -1;
        if (e.repeat && keyHoldDirRef.current === dir) return;
        const onSeekBar = Boolean(seekBarRef.current && document.activeElement === seekBarRef.current);
        startArrowKeySeek(dir, onSeekBar);
        return;
      }

      // 5. Left / Right arrows:
      // - When OSD is hidden, in quick-seek mode, OR focused on the timeline seek bar:
      //   Left seeks -10s back and Right seeks +10s forward (hold accelerates ±10s -> ±30s -> ±60s).
      // - Otherwise, navigate horizontally across OSD buttons.
      if (code === WEBOS_KEYS.LEFT || code === WEBOS_KEYS.RIGHT) {
        const onSeekBar = Boolean(seekBarRef.current && document.activeElement === seekBarRef.current);
        const inButtonNav = Boolean(openDrawer) || (osdVisible && osdNavModeRef.current && !onSeekBar);
        if (!inButtonNav) {
          e.preventDefault();
          e.stopPropagation();
          if (item && item.type !== 'live') {
            const dir = code === WEBOS_KEYS.RIGHT ? 1 : -1;
            if (e.repeat && keyHoldDirRef.current === dir) return;
            startArrowKeySeek(dir, onSeekBar);
          }
          return;
        }
        showOsd(true);
        return;
      }

      // 6. Channel Up / Down dedicated remote keys
      if (code === WEBOS_KEYS.CH_UP || code === WEBOS_KEYS.PAGE_UP) {
        e.preventDefault();
        e.stopPropagation();
        zapChannel(-1);
        return;
      }
      if (code === WEBOS_KEYS.CH_DOWN || code === WEBOS_KEYS.PAGE_DOWN) {
        e.preventDefault();
        e.stopPropagation();
        zapChannel(1);
        return;
      }

      // 7. Up / Down arrows:
      // Predictable 3-row VOD navigation: Top Bar <-> Timeline Seek Bar (current time) <-> Bottom Controls (-10s / Play / +10s)
      if (code === WEBOS_KEYS.UP || code === WEBOS_KEYS.DOWN) {
        const isVod = Boolean(item && item.type !== 'live');
        if (!openDrawer && (!osdVisible || !osdNavModeRef.current)) {
          e.preventDefault();
          e.stopPropagation();
          showOsd(true, code === WEBOS_KEYS.UP && isVod ? 'seekbar' : 'play');
          return;
        }
        const active = document.activeElement;
        const bottomEl = document.querySelector('.smarters-bottom-controls');
        const topEl = document.querySelector('.smarters-player-top');
        const onSeekBar = Boolean(seekBarRef.current && active === seekBarRef.current);

        if (code === WEBOS_KEYS.UP && isVod && seekBarRef.current && bottomEl && active && bottomEl.contains(active)) {
          e.preventDefault();
          e.stopPropagation();
          showOsd(true, 'seekbar');
          return;
        }
        if (code === WEBOS_KEYS.DOWN && onSeekBar && playPauseBtnRef.current) {
          e.preventDefault();
          e.stopPropagation();
          showOsd(true, 'play');
          return;
        }
        if (code === WEBOS_KEYS.DOWN && !openDrawer && isVod && seekBarRef.current && topEl && active && topEl.contains(active)) {
          e.preventDefault();
          e.stopPropagation();
          showOsd(true, 'seekbar');
          return;
        }
        showOsd(true);
        return;
      }
    };

    const onKeyUp = function (e) {
      const code = e.keyCode || e.which;
      if (
        code === WEBOS_KEYS.LEFT ||
        code === WEBOS_KEYS.RIGHT ||
        code === WEBOS_KEYS.REWIND ||
        code === WEBOS_KEYS.FAST_FORWARD
      ) {
        stopKeyHoldSeek();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', stopKeyHoldSeek);
    return function () {
      stopKeyHoldSeek();
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', stopKeyHoldSeek);
    };
  }, [
    externalPauseReason,
    osdVisible,
    openDrawer,
    episodeEnded,
    nextEpisode,
    errorMsg,
    item,
    showOsd,
    hideOsd,
    showHudToast,
    togglePlayPause,
    seekBy,
    stopKeyHoldSeek,
    zapChannel,
    handleJumpEpisode,
    onClose,
  ]);

  const handleSeekBarClick = function (e) {
    e.stopPropagation();
    const video = videoRef.current;
    if (!video || !isFinite(video.duration) || video.duration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const next = ratio * video.duration;
    video.currentTime = next;
    setCurrentTime(next);
    showHudToast('Seek: ' + formatPlaybackTime(next));
    showOsd(true);
  };

  const handleStageClick = function (e) {
    let el = e && e.target;
    while (el && el !== e.currentTarget) {
      const tag = el.tagName ? el.tagName.toUpperCase() : '';
      const cls = typeof el.className === 'string' ? el.className : '';
      if (
        tag === 'BUTTON' ||
        cls.indexOf('smarters-seek-bar') !== -1 ||
        cls.indexOf('player-progress-bar') !== -1 ||
        cls.indexOf('player-drawer') !== -1
      ) {
        return;
      }
      el = el.parentNode;
    }
    togglePlayPause();
  };

  const aspectStyle = buildVideoAspectStyle(aspectState);
  const aspectLabel = getAspectDisplayLabel(aspectState);
  const aspectModified = !isDefaultAspectState(aspectState);
  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div
      className="fullscreen-overlay"
      onClick={handleStageClick}
      data-modal-scope="player"
    >
      {/* Centered Stage Box so independent Top/Bottom, Left/Right, and presets reshape reliably in Chromium 53 */}
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#000000',
          overflow: 'hidden',
        }}
      >
        <video
          ref={videoRef}
          className="player-video-el"
          preload="auto"
          style={aspectStyle}
          playsInline
        />
      </div>

      {/* IPTV Smarters Pro Animated Buffering / Reconnecting Spinner */}
      {isBuffering && !errorMsg && (
        <div className="smarters-player-buffering">
          <LoadingSpinner
            size={60}
            label={retryStatus ? 'Reconnecting...' : 'Loading Stream...'}
            sublabel={retryStatus || 'Buffering for smooth playback'}
          />
        </div>
      )}

      {/* Action / Aspect / Subtitle Status Toast */}
      {hudToast && (
        <div
          className="player-hud-toast"
          style={{
            position: 'absolute',
            top: '14%',
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '12px 26px',
            borderRadius: 16,
            backgroundColor: 'rgba(5, 8, 16, 0.92)',
            border: '2px solid #22d3ee',
            fontSize: 22,
            fontWeight: 800,
            color: '#f8fafc',
            textAlign: 'center',
            zIndex: 24,
            pointerEvents: 'none',
          }}
        >
          {hudToast}
        </div>
      )}

      {/* Up Next Episode Card when a Series Episode Finishes */}
      {episodeEnded && nextEpisode && !errorMsg && (
        <div
          style={{
            position: 'absolute',
            right: 48,
            bottom: osdVisible ? 175 : 54,
            padding: '20px 26px',
            borderRadius: 18,
            backgroundColor: 'rgba(8, 14, 26, 0.96)',
            border: '2px solid #22d3ee',
            boxShadow: '0 16px 40px rgba(0, 0, 0, 0.75)',
            zIndex: 26,
            maxWidth: 460,
          }}
          onClick={function (e) { e.stopPropagation(); }}
        >
          <div style={{ fontSize: 14, fontWeight: 800, color: '#38bdf8', textTransform: 'uppercase', marginBottom: 6 }}>
            Up Next Episode
          </div>
          <div style={{ fontSize: 20, fontWeight: 800, color: '#ffffff', marginBottom: 14 }} dir="auto">
            {nextEpisode.title}
          </div>
          <button
            ref={nextEpBannerBtnRef}
            type="button"
            data-focusable="true"
            className="tv-btn primary"
            style={{ width: '100%', marginRight: 0, marginBottom: 0 }}
            onClick={function () { handleJumpEpisode(nextEpisode); }}
          >
            ▶ Play Next Episode (OK)
          </button>
        </div>
      )}

      {/* High-contrast OLED Subtitles / Captions (CC) Overlay */}
      {selectedSubtitle !== -1 && activeCueText && (
        <div className={'player-subtitle-box' + (showOsd ? ' osd-open' : '')}>
          <div className="player-subtitle-cue" dir="auto">
            {activeCueText}
          </div>
        </div>
      )}

      {errorMsg && (
        <div
          style={{
            position: 'absolute',
            top: '38%',
            left: '15%',
            right: '15%',
            padding: 28,
            borderRadius: 16,
            backgroundColor: 'rgba(12, 16, 24, 0.95)',
            border: '2px solid rgba(239, 68, 68, 0.5)',
            textAlign: 'center',
            zIndex: 25,
          }}
          onClick={function (e) { e.stopPropagation(); }}
        >
          <div style={{ fontSize: 22, fontWeight: 700, marginBottom: 10 }}>Stream Error</div>
          <div style={{ fontSize: 16, color: '#fca5a5', marginBottom: 20 }}>{errorMsg}</div>
          <div className="btn-row" style={{ justifyContent: 'center', marginBottom: 0 }}>
            <button
              ref={errorRetryBtnRef}
              type="button"
              data-focusable="true"
              className="tv-btn primary"
              onClick={function () {
                setErrorMsg('');
                setManualRetryCount(function (c) { return c + 1; });
              }}
            >
              ↻ Retry Now
            </button>
            <button type="button" data-focusable="true" className="tv-btn" onClick={onClose}>
              Back to Browse
            </button>
          </div>
        </div>
      )}

      {/* IPTV Smarters Pro Auto-Hiding TV Player OSD */}
      {osdVisible && (
        <div className="player-osd smarters-player-osd">
          {/* Top Gradient Bar: Back + Title on Left | Aspect Ratio, CC, Audio, Quality, Star on Right */}
          <div className="smarters-player-top" onClick={function (e) { e.stopPropagation(); }}>
            <div style={{ display: 'flex', alignItems: 'center', minWidth: 0, flex: 1, marginRight: 20 }}>
              <button
                type="button"
                data-focusable="true"
                className="smarters-icon-btn"
                style={{ marginRight: 16 }}
                onClick={function (e) { e.stopPropagation(); onClose(); }}
                title="Exit Video"
                aria-label="Exit Video"
              >
                ←
              </button>
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', marginBottom: 4 }}>
                  <span
                    style={{
                      padding: '3px 10px',
                      borderRadius: 6,
                      fontSize: 13,
                      fontWeight: 900,
                      backgroundColor: item.type === 'live' ? '#ef4444' : '#0ea5e9',
                      color: '#ffffff',
                      marginRight: 12,
                      flexShrink: 0,
                    }}
                  >
                    {item.type === 'live' ? '● LIVE' : item.type === 'movies' ? 'MOVIE' : 'SERIES'}
                  </span>
                  <h2
                    style={{
                      fontSize: 28,
                      fontWeight: 800,
                      margin: 0,
                      color: '#ffffff',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    dir="auto"
                  >
                    {item.title}
                  </h2>
                </div>
                <div style={{ fontSize: 15, color: '#cbd5e1' }} dir="auto">
                  {item.group || 'Stream'} • {usingNativeFallback ? 'Native Player' : 'HLS Fast Cache'}
                  {epgList.length > 0 ? ' • Now: ' + epgList[0].title : ''}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
              <button
                type="button"
                data-focusable="true"
                className={'smarters-osd-pill' + (aspectModified || openDrawer === 'aspect' ? ' active' : '')}
                onClick={function () {
                  setOpenDrawer(openDrawer === 'aspect' ? null : 'aspect');
                  showOsd(true);
                }}
              >
                Aspect: {aspectLabel}
              </button>

              <button
                type="button"
                data-focusable="true"
                className={'smarters-osd-pill' + (selectedSubtitle !== -1 ? ' active' : '')}
                onClick={function () {
                  if (subtitleTracks.length > 0 && openDrawer !== 'subtitles') {
                    setOpenDrawer('subtitles');
                  } else if (subtitleTracks.length > 0) {
                    cycleSubtitles();
                  } else {
                    setOpenDrawer(openDrawer === 'subtitles' ? null : 'subtitles');
                  }
                }}
              >
                CC: {selectedSubtitle === -1 ? 'Off' : (subtitleTracks[selectedSubtitle] ? subtitleTracks[selectedSubtitle].label : 'On')}
              </button>

              <button
                type="button"
                data-focusable="true"
                className="smarters-osd-pill"
                onClick={function () { setOpenDrawer(openDrawer === 'audio' ? null : 'audio'); }}
              >
                Audio ({audioTracks.length || 1})
              </button>

              {qualities.length > 0 && (
                <button
                  type="button"
                  data-focusable="true"
                  className="smarters-osd-pill"
                  onClick={function () { setOpenDrawer(openDrawer === 'quality' ? null : 'quality'); }}
                >
                  {selectedQuality === -1 ? 'Auto HD' : (qualities[selectedQuality] ? qualities[selectedQuality].label : 'Auto')}
                </button>
              )}

              <button
                type="button"
                data-focusable="true"
                className={'smarters-osd-pill' + (isFavorite ? ' active' : '')}
                onClick={function () { onToggleFavorite(item); }}
              >
                {isFavorite ? '★' : '☆'}
              </button>

              {onTriggerTestAzan && (
                <button
                  type="button"
                  data-focusable="true"
                  className="smarters-osd-pill"
                  onClick={function () { onTriggerTestAzan(); }}
                  title="Test Azan Auto-Pause"
                >
                  <AppIcon name="azan" size={16} color="#f0c94d" />
                </button>
              )}
            </div>
          </div>

          {/* Aspect Ratio & Screen Fit Drawer */}
          {openDrawer === 'aspect' && (
            <AspectRatioDrawer
              aspectState={aspectState}
              onChangeAspect={handleChangeAspect}
              onKeepAlive={function () { showOsd(true); }}
              onClose={function () { setOpenDrawer(null); }}
            />
          )}

          {/* Track Selection Drawers */}
          {openDrawer && openDrawer !== 'aspect' && (
            <div
              className="panel player-drawer"
              style={{
                alignSelf: 'flex-end',
                marginRight: 38,
                width: 430,
                backgroundColor: 'rgba(8, 13, 24, 0.66)',
                border: '2px solid rgba(34, 211, 238, 0.45)',
                pointerEvents: 'auto',
              }}
              onClick={function (e) { e.stopPropagation(); }}
            >
              <div style={{ fontSize: 18, fontWeight: 800, color: '#38bdf8', marginBottom: 12 }}>
                {openDrawer === 'subtitles'
                  ? 'Subtitles / Captions (CC)'
                  : openDrawer === 'quality'
                    ? 'Video Quality'
                    : 'Audio Tracks'}
              </div>

              {openDrawer === 'subtitles' && (
                <div className="btn-row">
                  <button
                    type="button"
                    data-focusable="true"
                    className={'chip' + (selectedSubtitle === -1 ? ' active' : '')}
                    onClick={function () { setSelectedSubtitle(-1); setOpenDrawer(null); }}
                  >
                    Off
                  </button>
                  {subtitleTracks.length === 0 ? (
                    <div style={{ fontSize: 14, color: '#98a2b3', marginTop: 6 }}>
                      No embedded HLS or HTML5 subtitle tracks detected in this stream.
                    </div>
                  ) : (
                    subtitleTracks.map(function (st) {
                      return (
                        <button
                          key={st.index}
                          type="button"
                          data-focusable="true"
                          className={'chip' + (selectedSubtitle === st.index ? ' active' : '')}
                          onClick={function () { setSelectedSubtitle(st.index); setOpenDrawer(null); }}
                        >
                          {st.label}
                        </button>
                      );
                    })
                  )}
                </div>
              )}

              {openDrawer === 'quality' && (
                <div className="btn-row">
                  <button
                    type="button"
                    data-focusable="true"
                    className={'chip' + (selectedQuality === -1 ? ' active' : '')}
                    onClick={function () { handleSelectQuality(-1); }}
                  >
                    Auto
                  </button>
                  {qualities.map(function (q) {
                    return (
                      <button
                        key={q.index}
                        type="button"
                        data-focusable="true"
                        className={'chip' + (selectedQuality === q.index ? ' active' : '')}
                        onClick={function () { handleSelectQuality(q.index); }}
                      >
                        {q.label}
                      </button>
                    );
                  })}
                </div>
              )}

              {openDrawer === 'audio' && (
                <div className="btn-row">
                  {audioTracks.length === 0 ? (
                    <div style={{ fontSize: 14, color: '#98a2b3' }}>Default Audio Track</div>
                  ) : (
                    audioTracks.map(function (a) {
                      return (
                        <button
                          key={a.index}
                          type="button"
                          data-focusable="true"
                          className={'chip' + (selectedAudio === a.index ? ' active' : '')}
                          onClick={function () { handleSelectAudio(a.index); }}
                        >
                          {a.label}
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}

          {/* Bottom Mid-Down Classic Video Player Dock (Seek Bar + Centered -10s / || / +10s) */}
          <div className="smarters-player-bottom" onClick={function (e) { e.stopPropagation(); }}>
            {item.type !== 'live' ? (
              <div className="smarters-seek-row">
                <span className="smarters-time-text">{formatPlaybackTime(currentTime)}</span>
                <button
                  ref={seekBarRef}
                  type="button"
                  data-focusable="true"
                  className="smarters-seek-bar"
                  role="slider"
                  aria-label="Video timeline"
                  aria-valuemin={0}
                  aria-valuemax={Math.floor(duration || 0)}
                  aria-valuenow={Math.floor(currentTime || 0)}
                  aria-valuetext={formatPlaybackTime(currentTime)}
                  onClick={handleSeekBarClick}
                  title="Left / Right: ±10s • Hold: Fast Seek • OK: Play/Pause"
                >
                  {bufferedPct > 0 && (
                    <div
                      className="smarters-seek-buffered"
                      data-buffered-pct={bufferedPct}
                      style={{ width: Math.max(progressPct, bufferedPct) + '%' }}
                    />
                  )}
                  <div className="smarters-seek-fill" style={{ width: progressPct + '%' }}>
                    <div className="smarters-seek-thumb" />
                  </div>
                </button>
                <span className="smarters-time-text" style={{ textAlign: 'right' }}>
                  {duration > 0 ? formatPlaybackTime(duration) : '--:--'}
                </span>
              </div>
            ) : (
              <div className="smarters-seek-row">
                <span style={{ fontSize: 16, fontWeight: 800, color: '#ef4444', marginRight: 16 }}>
                  ● LIVE STREAM
                </span>
                <span style={{ fontSize: 16, color: '#cbd5e1' }} dir="auto">
                  {epgList.length > 0
                    ? 'Now: ' + epgList[0].title + (epgList[1] ? '   |   Next: ' + epgList[1].title : '')
                    : 'Use CH ▲/▼ to switch channels • ▲/▼ for Player Controls'}
                </span>
              </div>
            )}

            <div className="smarters-bottom-controls">
              <div className="smarters-bottom-side">
                <div style={{ fontSize: 14, color: '#94a3b8' }}>
                  OK: Pause • ◀ / ▶: ±10s (Hold: Fast) • ▲: Timeline • ▼: Controls • Back: Hide / Exit
                </div>
              </div>

              <div className="smarters-transport-group">
                {prevEpisode && (
                  <button
                    type="button"
                    data-focusable="true"
                    className="smarters-transport-btn"
                    onClick={function () { handleJumpEpisode(prevEpisode); }}
                    title={'Previous Episode: ' + prevEpisode.title}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" style={{ marginRight: 6, verticalAlign: 'middle' }} aria-hidden="true">
                      <rect x="4" y="5" width="3" height="14" fill="currentColor" />
                      <polygon points="20,5 9,12 20,19" fill="currentColor" />
                    </svg>
                    Prev Ep
                  </button>
                )}

                {item.type === 'live' && liveChannels && liveChannels.length > 1 ? (
                  <button
                    type="button"
                    data-focusable="true"
                    className="smarters-transport-btn"
                    onClick={function () { zapChannel(-1); }}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" style={{ marginRight: 6, verticalAlign: 'middle' }} aria-hidden="true">
                      <polygon points="15,4 5,12 15,20" fill="currentColor" />
                    </svg>
                    Prev CH
                  </button>
                ) : (
                  <button
                    type="button"
                    data-focusable="true"
                    className="smarters-transport-btn"
                    onMouseDown={function () {
                      didMouseDownRef.current = true;
                      startHoldSeek(-1);
                    }}
                    onMouseUp={stopHoldSeek}
                    onMouseLeave={stopHoldSeek}
                    onTouchStart={function () {
                      didMouseDownRef.current = true;
                      startHoldSeek(-1);
                    }}
                    onTouchEnd={stopHoldSeek}
                    onClick={function () {
                      if (didMouseDownRef.current) {
                        didMouseDownRef.current = false;
                        return;
                      }
                      seekBy(-10, true);
                    }}
                    onKeyDown={function (e) {
                      if ((e.keyCode || e.which) === WEBOS_KEYS.OK) {
                        e.preventDefault();
                        seekBy(e.repeat ? -30 : -10, true);
                      }
                    }}
                    title="Rewind 10 seconds"
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" style={{ marginRight: 6, verticalAlign: 'middle' }} aria-hidden="true">
                      <polygon points="11,5 2,12 11,19" fill="currentColor" />
                      <polygon points="22,5 13,12 22,19" fill="currentColor" />
                    </svg>
                    -10s
                  </button>
                )}

                <button
                  ref={playPauseBtnRef}
                  type="button"
                  data-focusable="true"
                  className="smarters-transport-btn play-main"
                  onClick={togglePlayPause}
                  aria-label={isPlaying ? 'Pause' : 'Play'}
                  title={isPlaying ? 'Pause' : 'Play'}
                >
                  {isPlaying ? (
                    <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden="true">
                      <rect x="5" y="4" width="5" height="16" rx="1.5" fill="#ffffff" />
                      <rect x="14" y="4" width="5" height="16" rx="1.5" fill="#ffffff" />
                    </svg>
                  ) : (
                    <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden="true">
                      <polygon points="6,4 20,12 6,20" fill="#ffffff" />
                    </svg>
                  )}
                </button>

                {item.type === 'live' && liveChannels && liveChannels.length > 1 ? (
                  <button
                    type="button"
                    data-focusable="true"
                    className="smarters-transport-btn"
                    onClick={function () { zapChannel(1); }}
                  >
                    Next CH
                    <svg width="18" height="18" viewBox="0 0 24 24" style={{ marginLeft: 6, verticalAlign: 'middle' }} aria-hidden="true">
                      <polygon points="9,4 19,12 9,20" fill="currentColor" />
                    </svg>
                  </button>
                ) : (
                  <button
                    type="button"
                    data-focusable="true"
                    className="smarters-transport-btn"
                    onMouseDown={function () {
                      didMouseDownRef.current = true;
                      startHoldSeek(1);
                    }}
                    onMouseUp={stopHoldSeek}
                    onMouseLeave={stopHoldSeek}
                    onTouchStart={function () {
                      didMouseDownRef.current = true;
                      startHoldSeek(1);
                    }}
                    onTouchEnd={stopHoldSeek}
                    onClick={function () {
                      if (didMouseDownRef.current) {
                        didMouseDownRef.current = false;
                        return;
                      }
                      seekBy(10, true);
                    }}
                    onKeyDown={function (e) {
                      if ((e.keyCode || e.which) === WEBOS_KEYS.OK) {
                        e.preventDefault();
                        seekBy(e.repeat ? 30 : 10, true);
                      }
                    }}
                    title="Forward 10 seconds"
                  >
                    +10s
                    <svg width="18" height="18" viewBox="0 0 24 24" style={{ marginLeft: 6, verticalAlign: 'middle' }} aria-hidden="true">
                      <polygon points="2,5 11,12 2,19" fill="currentColor" />
                      <polygon points="13,5 22,12 13,19" fill="currentColor" />
                    </svg>
                  </button>
                )}

                {nextEpisode && (
                  <button
                    type="button"
                    data-focusable="true"
                    className="smarters-transport-btn"
                    onClick={function () { handleJumpEpisode(nextEpisode); }}
                    title={'Next Episode: ' + nextEpisode.title}
                  >
                    Next Ep
                    <svg width="18" height="18" viewBox="0 0 24 24" style={{ marginLeft: 6, verticalAlign: 'middle' }} aria-hidden="true">
                      <polygon points="4,5 15,12 4,19" fill="currentColor" />
                      <rect x="17" y="5" width="3" height="14" fill="currentColor" />
                    </svg>
                  </button>
                )}
              </div>

              <div className="smarters-bottom-side right">
                {item.type !== 'live' && currentTime > 5 && (
                  <button
                    type="button"
                    data-focusable="true"
                    className="smarters-osd-pill"
                    onClick={handleStartOver}
                  >
                    ↺ Start Over
                  </button>
                )}
                <button
                  type="button"
                  data-focusable="true"
                  className="smarters-osd-pill danger"
                  onClick={onClose}
                >
                  ✕ Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
