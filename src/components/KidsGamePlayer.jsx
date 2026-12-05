import React, { useState, useEffect, useRef, useMemo } from 'react';
import { WEBOS_KEYS, focusElement } from '../utils/spatialNav.js';
import { playKidsClip, playKidsSequence, stopKidsAudio } from '../utils/kidsAudio.js';
import { addStars, readStars, readActivePlayer, writeActivePlayer, KIDS_PLAYERS } from '../utils/kidsStars.js';
import { STARS_PER_CELEBRATION, countClip, clip, praiseClip, tryAgainClip, shuffle } from '../data/kidsCounting.js';
import KidsIllustration from './KidsIllustration.jsx';
import AppIcon from './AppIcon.jsx';
import WebOSKeepAwake from './WebOSKeepAwake.jsx';
import { Celebration } from './KidsCountingStudio.jsx';

const KIDS_GAME_IDLE_SLEEP_MS = 5 * 60 * 1000;

export default function KidsGamePlayer({
  game,
  externalPauseReason,
  onTriggerTestAzan,
  onClose,
}) {
  const [playerId, setPlayerId] = useState(readActivePlayer);
  const [roundIdx, setRoundIdx] = useState(0);
  const [sessionStars, setSessionStars] = useState(0);
  const [totals, setTotals] = useState(readStars);
  const [feedback, setFeedback] = useState(null);
  const [lockedInput, setLockedInput] = useState(false);
  const [wrongIds, setWrongIds] = useState([]);
  const [helpIdx, setHelpIdx] = useState(-1);
  const [hintId, setHintId] = useState(null);
  const [celebrating, setCelebrating] = useState(false);
  const nextTimerRef = useRef(null);
  const aliveRef = useRef(true);
  const roundTokenRef = useRef(0);

  const rounds = (game && game.rounds) || [];
  const round = rounds[roundIdx] || rounds[0];
  const isCountingGame = Boolean(game && game.id === 'game_count_tap');

  // Shuffle answer positions every round so toddlers can't memorize "the right one is in the middle".
  const choiceOrder = useMemo(function () { return round ? shuffle(round.choices) : []; }, [game && game.id, roundIdx]);

  useEffect(function () {
    aliveRef.current = true;
    return function () {
      aliveRef.current = false;
      stopKidsAudio();
      if (nextTimerRef.current) clearTimeout(nextTimerRef.current);
    };
  }, []);

  useEffect(function () {
    roundTokenRef.current += 1;
    setFeedback(null);
    setLockedInput(false);
    setWrongIds([]);
    setHelpIdx(-1);
    setHintId(null);
    if (!externalPauseReason && round && round.audio) {
      playKidsClip(round.audio);
    }
    const t = setTimeout(function () {
      const first = document.querySelector('[data-modal-scope="kids-game"] .kids-choice-btn');
      if (first) focusElement(first);
    }, 80);
    return function () {
      clearTimeout(t);
      stopKidsAudio();
      if (nextTimerRef.current) clearTimeout(nextTimerRef.current);
    };
  }, [game && game.id, roundIdx]);

  useEffect(function () {
    if (externalPauseReason) {
      stopKidsAudio();
      setHelpIdx(-1);
      if (nextTimerRef.current) {
        clearTimeout(nextTimerRef.current);
        nextTimerRef.current = null;
        setLockedInput(false);
      }
    }
  }, [externalPauseReason]);

  useEffect(function () {
    if (celebrating) playKidsSequence([clip('cs_celebrate_en'), clip('cs_celebrate_ar')]);
  }, [celebrating]);

  const goNextRound = function () {
    setRoundIdx(function (idx) { return (idx + 1) % rounds.length; });
  };

  const finishCelebration = function () {
    stopKidsAudio();
    setCelebrating(false);
    goNextRound();
  };

  useEffect(function () {
    const onKeyDown = function (e) {
      if (externalPauseReason) return;
      const code = e.keyCode || e.which;
      if (code === WEBOS_KEYS.BACK || code === WEBOS_KEYS.ESCAPE || code === WEBOS_KEYS.STOP) {
        e.preventDefault();
        if (celebrating) {
          finishCelebration();
          return;
        }
        stopKidsAudio();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return function () { window.removeEventListener('keydown', onKeyDown); };
  }, [externalPauseReason, onClose, celebrating]);

  if (!game || !round) return null;

  const count = round.count || 1;
  const helping = helpIdx >= 0;

  const runCountTogether = function (correctChoice) {
    const token = roundTokenRef.current;
    const step = function (i) {
      if (!aliveRef.current || token !== roundTokenRef.current) return;
      if (i >= count) {
        setHelpIdx(-1);
        setHintId(correctChoice.id);
        return;
      }
      setHelpIdx(i);
      playKidsClip(countClip(i + 1), function () { step(i + 1); }, { maxMs: 1100, gapMs: 60 });
    };
    playKidsClip(clip('cs_count_together'), function () { step(0); });
  };

  const handleChoiceClick = function (choice) {
    if (lockedInput || externalPauseReason || helping || celebrating) return;

    if (choice.correct) {
      setLockedInput(true);
      setHintId(null);
      const nextTotals = addStars(playerId, 1);
      setTotals(nextTotals);
      const nextSession = sessionStars + 1;
      setSessionStars(nextSession);
      const celebrate = nextSession % STARS_PER_CELEBRATION === 0;
      setFeedback({ ok: true, text: 'Good Job!' });
      playKidsClip(praiseClip(playerId), function () {
        if (!aliveRef.current) return;
        nextTimerRef.current = setTimeout(function () {
          if (celebrate) setCelebrating(true);
          else goNextRound();
        }, 600);
      });
    } else {
      setWrongIds(wrongIds.concat([choice.id]));
      setFeedback({ ok: false, text: 'Try Again!' });
      const correctChoice = round.choices.filter(function (c) { return c.correct; })[0];
      if (isCountingGame && correctChoice) {
        playKidsClip(tryAgainClip(), function () { runCountTogether(correctChoice); });
      } else {
        playKidsClip(tryAgainClip());
      }
    }
  };

  const choosePlayer = function (id) {
    setPlayerId(id);
    writeActivePlayer(id);
  };

  const visualItems = [];
  for (let i = 0; i < count; i += 1) visualItems.push(i);
  const visualRows = count > 5 ? [visualItems.slice(0, 5), visualItems.slice(5)] : [visualItems];

  const accent = game.accent || '#38bdf8';
  const progress = sessionStars % STARS_PER_CELEBRATION;

  return (
    <div
      className="fullscreen-overlay"
      data-modal-scope="kids-game"
      style={{ backgroundColor: '#05080f', padding: '24px 42px', justifyContent: 'space-between' }}
    >
      <WebOSKeepAwake active={!externalPauseReason} idleTimeoutMs={KIDS_GAME_IDLE_SLEEP_MS} />

      {/* Top Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center' }}>
          {game.svgIcon && (
            <span style={{ display: 'inline-flex', marginRight: 16 }}>
              <KidsIllustration kind={game.svgIcon} size={56} />
            </span>
          )}
          <div>
            <div style={{ fontSize: 15, color: accent, fontWeight: 800 }}>
              {game.badge} • Round {roundIdx + 1} / {rounds.length}
            </div>
            <h2 style={{ fontSize: 30, margin: '4px 0 0 0' }}>
              {game.title}{' '}
              <span style={{ fontSize: 22, color: '#98a2b3', marginLeft: 10 }} dir="rtl">
                {game.arTitle}
              </span>
            </h2>
          </div>
        </div>

        <div className="btn-row" style={{ alignItems: 'center' }}>
          {KIDS_PLAYERS.map(function (pl) {
            return (
              <button
                key={pl.id}
                type="button"
                data-focusable="true"
                className={'chip' + (playerId === pl.id ? ' active' : '')}
                style={{ marginBottom: 0 }}
                onClick={function () { choosePlayer(pl.id); }}
              >
                {pl.label}
              </button>
            );
          })}

          <div className="cs-star-meter" aria-label="Stars toward celebration">
            {[0, 1, 2, 3, 4].map(function (i) {
              return (
                <span key={i} className={'cs-star-slot' + (i < progress ? ' on' : '')}>
                  <AppIcon name="star" size={28} color={i < progress ? '#facc15' : '#334155'} />
                </span>
              );
            })}
          </div>

          {onTriggerTestAzan && (
            <button type="button" data-focusable="true" className="tv-btn small" style={{ marginBottom: 0 }} onClick={onTriggerTestAzan}>
              Test Azan
            </button>
          )}
          <button
            type="button"
            data-focusable="true"
            className="tv-btn small danger"
            style={{ marginBottom: 0 }}
            onClick={function () { stopKidsAudio(); onClose(); }}
          >
            <AppIcon name="close" size={16} style={{ marginRight: 8 }} />
            Exit Game
          </button>
        </div>
      </div>

      {/* Central Question Stage */}
      <div
        key={game.id + '_' + roundIdx}
        style={{
          position: 'relative',
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
          margin: '16px 0',
          borderRadius: 28,
          background: 'radial-gradient(circle at center, rgba(20, 32, 54, 0.95) 0%, rgba(8, 12, 22, 0.99) 75%)',
          border: '3px solid ' + (feedback ? (feedback.ok ? '#10b981' : '#f59e0b') : accent),
          padding: '24px 36px',
          overflow: 'hidden',
        }}
      >
        <div style={{ marginBottom: 18 }}>
          {visualRows.map(function (row, rIdx) {
            return (
              <div key={rIdx} className="cs-animal-row">
                {row.map(function (n) {
                  const sz = count > 6 ? 92 : count > 3 ? 104 : 120;
                  let cls = 'cs-animal kids-pop-item';
                  if (helping) cls += n <= helpIdx ? ' lit' : ' dim';
                  if (helping && n === helpIdx) cls += ' current';
                  return (
                    <div key={n} className={cls}>
                      <KidsIllustration kind={round.svg || 'star'} size={sz} />
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        {helping && <div key={helpIdx} className="cs-help-number kids-pop-item" style={{ marginLeft: 0, fontSize: 90 }}>{helpIdx + 1}</div>}

        <div style={{ fontSize: 38, fontWeight: 800, color: '#f5f7fa', marginBottom: 6 }}>
          {round.prompt}
        </div>
        <div style={{ fontSize: 28, fontWeight: 700, color: '#f0c94d', marginBottom: 16 }} dir="rtl">
          {round.arPrompt}
        </div>

        <div className="btn-row" style={{ justifyContent: 'center', marginBottom: feedback ? 12 : 0 }}>
          <button
            type="button"
            data-focusable="true"
            className="tv-btn primary"
            style={{ marginBottom: 0 }}
            onClick={function () { if (round.audio && !helping) playKidsClip(round.audio); }}
          >
            <AppIcon name="speaker" size={20} style={{ marginRight: 8 }} />
            Hear Question
          </button>
        </div>

        {feedback && (
          <div
            className="kids-pop-item"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              padding: '12px 28px',
              borderRadius: 999,
              fontSize: 28,
              fontWeight: 800,
              backgroundColor: feedback.ok ? 'rgba(16, 185, 129, 0.22)' : 'rgba(245, 158, 11, 0.2)',
              border: '2px solid ' + (feedback.ok ? '#10b981' : '#f59e0b'),
              color: feedback.ok ? '#6ee7b7' : '#fde68a',
            }}
          >
            {feedback.ok && <AppIcon name="star" size={28} style={{ marginRight: 10 }} />}
            {feedback.text}
          </div>
        )}

        {celebrating && <Celebration playerId={playerId} totals={totals} onDone={finishCelebration} />}
      </div>

      {/* 3 Big Visual Voice-First Choice Tiles (shuffled every round) */}
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'stretch' }}>
        {choiceOrder.map(function (ch) {
          let extra = {};
          if (wrongIds.indexOf(ch.id) !== -1) extra = { opacity: 0.35 };
          const cls = 'kids-choice-btn' + (hintId === ch.id ? ' cs-hint-choice' : '');
          return (
            <button
              key={ch.id}
              type="button"
              data-focusable="true"
              className={cls}
              style={extra}
              aria-label={ch.id}
              onClick={function () { handleChoiceClick(ch); }}
            >
              {ch.colorHex ? (
                <div
                  style={{
                    width: 112,
                    height: 112,
                    borderRadius: '50%',
                    backgroundColor: ch.colorHex,
                    border: '4px solid rgba(255, 255, 255, 0.78)',
                    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)',
                  }}
                />
              ) : game.hideChoiceText && ch.svg ? (
                <KidsIllustration kind={ch.svg} size={114} />
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                  {ch.svg && (
                    <div style={{ marginBottom: 6 }}><KidsIllustration kind={ch.svg} size={64} /></div>
                  )}
                  <div style={{ fontSize: ch.svg ? 34 : 68, fontWeight: 900, color: '#f5f7fa' }} dir="auto">
                    {ch.label}
                  </div>
                  {ch.sub && (
                    <div style={{ fontSize: 20, color: '#98a2b3', fontWeight: 700, marginTop: 4 }} dir="auto">
                      {ch.sub}
                    </div>
                  )}
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
