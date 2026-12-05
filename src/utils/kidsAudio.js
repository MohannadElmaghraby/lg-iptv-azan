/**
 * Shared offline MP3 sequencer for the Kids section (LG webOS 4.0 / Chromium 53 safe).
 * - Never uses window.speechSynthesis.
 * - Every clip has a safety timeout so a missing/blocked file can never freeze a game.
 * - A token makes stale callbacks harmless after stopKidsAudio() or a newer sequence.
 */
import { stopKidsVoice } from './kidsGreeting.js';

let currentAudio = null;
let safetyTimer = null;
let token = 0;

function clearCurrent() {
  if (safetyTimer) {
    clearTimeout(safetyTimer);
    safetyTimer = null;
  }
  if (currentAudio) {
    try {
      currentAudio.pause();
    } catch (e) { /* ignore */ }
    currentAudio = null;
  }
}

export function stopKidsAudio() {
  token += 1;
  clearCurrent();
  stopKidsVoice();
}

/**
 * Play clips one after another, then call onDone.
 * options.maxMs: max time per clip before moving on (default 6000ms).
 * options.gapMs: pause between clips (default 120ms).
 */
export function playKidsSequence(srcs, onDone, options) {
  stopKidsAudio();
  const myToken = token;
  const list = (srcs || []).filter(Boolean);
  const maxMs = (options && options.maxMs) || 6000;
  const gapMs = options && typeof options.gapMs === 'number' ? options.gapMs : 120;
  let index = 0;

  const finishAll = function () {
    if (myToken !== token) return;
    clearCurrent();
    if (onDone) onDone();
  };

  const playNext = function () {
    if (myToken !== token) return;
    clearCurrent();
    if (index >= list.length) {
      finishAll();
      return;
    }
    const src = list[index];
    index += 1;
    let advanced = false;
    const advance = function (delay) {
      if (advanced || myToken !== token) return;
      advanced = true;
      if (safetyTimer) {
        clearTimeout(safetyTimer);
        safetyTimer = null;
      }
      safetyTimer = setTimeout(playNext, delay);
    };
    safetyTimer = setTimeout(function () { advance(0); }, maxMs);
    try {
      const a = new Audio(src);
      a.volume = 1.0;
      currentAudio = a;
      a.addEventListener('ended', function () { advance(gapMs); });
      a.addEventListener('error', function () { advance(250); });
      const p = a.play();
      if (p && typeof p.catch === 'function') {
        p.catch(function () { advance(250); });
      }
    } catch (e) {
      advance(250);
    }
  };

  playNext();
}

export function playKidsClip(src, onDone, options) {
  playKidsSequence([src], onDone, options);
}
