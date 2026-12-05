import React, { useState, useEffect, useRef } from 'react';
import { WEBOS_KEYS, focusElement } from '../utils/spatialNav.js';
import { playKidsClip, playKidsSequence, stopKidsAudio } from '../utils/kidsAudio.js';
import { addStars, readStars, readActivePlayer, writeActivePlayer, KIDS_PLAYERS, getPlayer } from '../utils/kidsStars.js';
import {
  STARS_PER_CELEBRATION,
  countClip,
  animalCountClip,
  howManyClip,
  addClip,
  clip,
  numberWord,
  animalLabel,
  makeChooseRound,
  makeMissingRound,
  makeMoreRound,
  makeAddRound,
  countdownStart,
  countWithMeTarget,
  countWithMeAnimal,
  praiseClip,
  tryAgainClip,
  tenFrameRows,
} from '../data/kidsCounting.js';
import KidsIllustration from './KidsIllustration.jsx';
import AppIcon from './AppIcon.jsx';
import WebOSKeepAwake from './WebOSKeepAwake.jsx';

const IDLE_SLEEP_MS = 5 * 60 * 1000;
const COUNT_STEP_MS = 1100;
const DOT_COLORS = ['#ef4444', '#f59e0b', '#facc15', '#22c55e', '#06b6d4', '#38bdf8', '#6366f1', '#a855f7', '#ec4899', '#f43f5e'];

/* ---------- Shared building blocks ---------- */

function useAlive() {
  const ref = useRef(true);
  useEffect(function () {
    ref.current = true;
    return function () { ref.current = false; };
  }, []);
  return ref;
}

function useFocusOnMount(selector, deps) {
  useEffect(function () {
    const t = setTimeout(function () {
      const el = document.querySelector('[data-modal-scope="kids-game"] ' + selector);
      if (el) focusElement(el);
    }, 60);
    return function () { clearTimeout(t); };
  }, deps || []);
}

/**
 * Animals laid out in ten-frame rows of 5.
 * litCount: how many are "counted" (null = all lit). currentIdx: highlighted animal.
 */
function AnimalGroup({ kind, count, size, litCount, currentIdx, perRow, onTap }) {
  const rows = [];
  const per = perRow || 5;
  for (let start = 0; start < count; start += per) {
    const row = [];
    for (let i = start; i < Math.min(count, start + per); i += 1) row.push(i);
    rows.push(row);
  }
  return (
    <div className="cs-animal-group">
      {rows.map(function (row, rIdx) {
        return (
          <div key={rIdx} className="cs-animal-row">
            {row.map(function (i) {
              let cls = 'cs-animal';
              if (litCount !== null && litCount !== undefined) cls += i < litCount ? ' lit' : ' dim';
              if (i === currentIdx) cls += ' current';
              return (
                <div key={i} className={cls} onClick={onTap || undefined}>
                  <KidsIllustration kind={kind} size={size} />
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

function TenFrame({ filled, target, color }) {
  const rows = [[0, 1, 2, 3, 4], [5, 6, 7, 8, 9]];
  return (
    <div className="ten-frame">
      {rows.map(function (row, rIdx) {
        return (
          <div key={rIdx} className="ten-frame-row">
            {row.map(function (i) {
              const inTarget = i < (target || 10);
              return (
                <div key={i} className={'ten-frame-cell' + (inTarget ? '' : ' off')}>
                  {i < filled && (
                    <div className="ten-frame-dot" style={{ backgroundColor: color || DOT_COLORS[i] }} />
                  )}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

function NumberDots({ n }) {
  const rows = tenFrameRows(n);
  return (
    <div className="cs-dots">
      {rows.map(function (row, rIdx) {
        return (
          <div key={rIdx} className="cs-dots-row">
            {row.map(function (i) {
              return <span key={i} className="cs-dot" style={{ backgroundColor: DOT_COLORS[i] }} />;
            })}
          </div>
        );
      })}
    </div>
  );
}

function ChoiceRow({ choices, onPick, wrong, hint, correct, disabled }) {
  return (
    <div className="cs-choice-row">
      {choices.map(function (n) {
        let cls = 'cs-num-btn';
        if (wrong.indexOf(n) !== -1) cls += ' wrong';
        if (hint === n) cls += ' hint';
        if (correct === n) cls += ' correct';
        return (
          <button
            key={n}
            type="button"
            data-focusable="true"
            className={cls}
            disabled={Boolean(disabled)}
            onClick={function () { onPick(n); }}
            aria-label={'Number ' + n}
          >
            <span className="cs-num-digit">{n}</span>
            <span className="cs-num-word">{numberWord(n)}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Counts animals one-by-one aloud (1, 2, 3...) while highlighting them, then calls onDone. */
function runCountTogether(total, setHelpIdx, aliveRef, onDone, withIntro) {
  const step = function (i) {
    if (!aliveRef.current) return;
    if (i >= total) {
      setHelpIdx(-1);
      if (onDone) onDone();
      return;
    }
    setHelpIdx(i);
    playKidsClip(countClip(i + 1), function () { step(i + 1); }, { maxMs: COUNT_STEP_MS, gapMs: 60 });
  };
  if (withIntro) {
    playKidsClip(clip('cs_count_together'), function () { step(0); });
  } else {
    step(0);
  }
}

/* ---------- Mode: Count With Me ---------- */

function CountWithMe({ roundIdx, paused, playerId, onReward, onSolved, onSkip }) {
  const alive = useAlive();
  const target = countWithMeTarget(roundIdx);
  const animal = countWithMeAnimal(roundIdx);
  const [counted, setCounted] = useState(0);
  const done = counted >= target;

  useFocusOnMount('.cs-primary-action', [roundIdx]);

  useEffect(function () {
    if (roundIdx === 0 && !paused) playKidsClip(clip('cs_intro_count'));
  }, []);

  const handleCount = function () {
    if (paused || done) return;
    const next = counted + 1;
    setCounted(next);
    if (next < target) {
      playKidsClip(countClip(next));
    } else {
      onReward();
      playKidsSequence([countClip(next), animalCountClip(animal, next), praiseClip(playerId)], function () {
        if (alive.current) setTimeout(function () { if (alive.current) onSolved(); }, 700);
      }, { maxMs: 4000 });
    }
  };

  const handleRestart = function () {
    if (paused) return;
    stopKidsAudio();
    setCounted(0);
  };

  return (
    <div className="cs-split">
      <div className="cs-split-main">
        <div className="cs-goal">Count to <b>{target}</b> {animalLabel(animal, target)}!</div>
        <AnimalGroup
          kind={animal}
          count={target}
          size={target > 5 ? 112 : 136}
          litCount={counted}
          currentIdx={counted - 1}
          onTap={handleCount}
        />
      </div>
      <div className="cs-split-side">
        <div key={counted} className="cs-big-number kids-pop-item">{counted}</div>
        <div className="cs-word">{counted > 0 ? numberWord(counted) : 'ready?'}</div>
        <TenFrame filled={counted} target={target} />
        <div className="cs-side-actions">
          <button type="button" data-focusable="true" className="tv-btn primary cs-primary-action cs-huge-btn" onClick={handleCount} disabled={done}>
            {done ? 'Great Counting!' : 'Count! (OK)'}
          </button>
          <div className="btn-row" style={{ justifyContent: 'center' }}>
            <button type="button" data-focusable="true" className="tv-btn" onClick={handleRestart}>
              <AppIcon name="replay" size={18} style={{ marginRight: 8 }} />
              Again
            </button>
            <button type="button" data-focusable="true" className="tv-btn" onClick={onSkip}>
              Next Number
              <AppIcon name="next" size={16} style={{ marginLeft: 8 }} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------- Mode: Count & Choose ---------- */

function CountAndChoose({ roundIdx, paused, playerId, prevRef, onReward, onSolved }) {
  const alive = useAlive();
  const [round] = useState(function () {
    const r = makeChooseRound(roundIdx, Math.random, prevRef.current);
    prevRef.current = r;
    return r;
  });
  const [wrong, setWrong] = useState([]);
  const [helpIdx, setHelpIdx] = useState(-1);
  const [hint, setHint] = useState(null);
  const [solved, setSolved] = useState(false);

  useFocusOnMount('.cs-num-btn', [roundIdx]);

  useEffect(function () {
    if (!paused) playKidsClip(howManyClip(round.animal));
  }, []);

  const helping = helpIdx >= 0;

  const handlePick = function (n) {
    if (paused || solved || helping) return;
    if (n === round.count) {
      setSolved(true);
      setHint(null);
      onReward();
      playKidsSequence([animalCountClip(round.animal, round.count), praiseClip(playerId)], function () {
        if (alive.current) setTimeout(function () { if (alive.current) onSolved(); }, 600);
      });
    } else {
      setWrong(wrong.concat([n]));
      playKidsClip(tryAgainClip(), function () {
        runCountTogether(round.count, setHelpIdx, alive, function () {
          playKidsClip(animalCountClip(round.animal, round.count));
          if (alive.current) setHint(round.count);
        }, true);
      });
    }
  };

  return (
    <div className="cs-column">
      <div className="cs-prompt">How many {animalLabel(round.animal, 2)}?</div>
      <div className="cs-stage-visual">
        <AnimalGroup
          kind={round.animal}
          count={round.count}
          size={round.count > 5 ? 118 : 142}
          litCount={helping ? helpIdx + 1 : null}
          currentIdx={helping ? helpIdx : -1}
        />
        {helping && <div key={helpIdx} className="cs-help-number kids-pop-item">{helpIdx + 1}</div>}
      </div>
      <ChoiceRow choices={round.choices} onPick={handlePick} wrong={wrong} hint={hint} correct={solved ? round.count : null} />
      <div className="btn-row" style={{ justifyContent: 'center', marginTop: 10 }}>
        <button type="button" data-focusable="true" className="tv-btn" onClick={function () { if (!helping) playKidsClip(howManyClip(round.animal)); }}>
          <AppIcon name="speaker" size={18} style={{ marginRight: 8 }} />
          Hear Question
        </button>
        <button
          type="button"
          data-focusable="true"
          className="tv-btn emerald"
          onClick={function () {
            if (helping || solved || paused) return;
            runCountTogether(round.count, setHelpIdx, alive, function () {
              playKidsClip(animalCountClip(round.animal, round.count));
            }, true);
          }}
        >
          Count With Me
        </button>
      </div>
    </div>
  );
}

/* ---------- Mode: Missing Number ---------- */

function MissingNumber({ roundIdx, paused, playerId, onReward, onSolved }) {
  const alive = useAlive();
  const [round] = useState(function () { return makeMissingRound(roundIdx, Math.random); });
  const [wrong, setWrong] = useState([]);
  const [solved, setSolved] = useState(false);
  const [activeBox, setActiveBox] = useState(-1);

  useFocusOnMount('.cs-num-btn', [roundIdx]);

  useEffect(function () {
    if (!paused) playKidsClip(clip('cs_q_next'));
  }, []);

  const handlePick = function (n) {
    if (paused || solved) return;
    if (n === round.answer) {
      setSolved(true);
      onReward();
      const step = function (i) {
        if (!alive.current) return;
        if (i >= round.sequence.length) {
          setActiveBox(-1);
          playKidsClip(praiseClip(playerId), function () {
            if (alive.current) setTimeout(function () { if (alive.current) onSolved(); }, 600);
          });
          return;
        }
        setActiveBox(i);
        playKidsClip(countClip(round.sequence[i]), function () { step(i + 1); }, { maxMs: COUNT_STEP_MS, gapMs: 60 });
      };
      step(0);
    } else {
      setWrong(wrong.concat([n]));
      playKidsClip(tryAgainClip());
    }
  };

  return (
    <div className="cs-column">
      <div className="cs-prompt">Which number is missing?</div>
      <div className="cs-seq-row">
        {round.sequence.map(function (num, i) {
          const isMissing = i === round.missingIdx && !solved;
          let cls = 'cs-seq-box';
          if (isMissing) cls += ' missing';
          if (i === activeBox) cls += ' active';
          if (i === round.missingIdx && solved) cls += ' solved';
          return (
            <div key={i} className={cls}>
              <div className="cs-seq-num">{isMissing ? '?' : num}</div>
              {!isMissing && <NumberDots n={num} />}
            </div>
          );
        })}
      </div>
      <ChoiceRow choices={round.choices} onPick={handlePick} wrong={wrong} hint={null} correct={solved ? round.answer : null} />
      <div className="btn-row" style={{ justifyContent: 'center', marginTop: 10 }}>
        <button type="button" data-focusable="true" className="tv-btn" onClick={function () { playKidsClip(clip('cs_q_next')); }}>
          <AppIcon name="speaker" size={18} style={{ marginRight: 8 }} />
          Hear Question
        </button>
      </div>
    </div>
  );
}

/* ---------- Mode: Countdown Rocket ---------- */

function CountdownRocket({ roundIdx, paused, playerId, onReward, onSolved }) {
  const alive = useAlive();
  const start = countdownStart(roundIdx);
  const [said, setSaid] = useState(null);
  const [launched, setLaunched] = useState(false);

  useFocusOnMount('.cs-primary-action', [roundIdx]);

  useEffect(function () {
    if (!paused) playKidsClip(clip('cs_countdown_intro'));
  }, []);

  const handlePress = function () {
    if (paused || launched) return;
    const n = said === null ? start : said - 1;
    if (n < 1) return;
    setSaid(n);
    if (n > 1) {
      playKidsClip(countClip(n));
    } else {
      onReward();
      playKidsClip(countClip(1), function () {
        if (!alive.current) return;
        setLaunched(true);
        playKidsSequence([clip('cs_blastoff'), praiseClip(playerId)], function () {
          if (alive.current) setTimeout(function () { if (alive.current) onSolved(); }, 900);
        });
      }, { maxMs: COUNT_STEP_MS });
    }
  };

  const blocks = [];
  for (let n = start; n >= 1; n -= 1) blocks.push(n);

  return (
    <div className="cs-split">
      <div className="cs-split-main cs-rocket-zone">
        <div className="cs-sky-stars">
          {[0, 1, 2, 3, 4, 5].map(function (i) {
            return <span key={i} className={'cs-sky-star s' + i}><AppIcon name="star" size={18 + (i % 3) * 8} color="#fde68a" /></span>;
          })}
        </div>
        <div className={'cs-rocket' + (launched ? ' launch' : '')}>
          <KidsIllustration kind="rocket" size={330} />
          {launched && <div className="cs-flame" />}
        </div>
        <div className="cs-launchpad" />
      </div>
      <div className="cs-split-side">
        <div key={String(said)} className="cs-big-number kids-pop-item">{launched ? 0 : (said === null ? start : said)}</div>
        <div className="cs-word">{launched ? 'Blast off!' : said === null ? 'Get ready!' : numberWord(said)}</div>
        <div className="cs-countdown-blocks">
          {blocks.map(function (n) {
            let cls = 'cs-countdown-block';
            if (said !== null && n >= said) cls += ' gone';
            if (n === said) cls += ' current';
            return <div key={n} className={cls}>{n}</div>;
          })}
        </div>
        <div className="cs-side-actions">
          <button type="button" data-focusable="true" className="tv-btn primary cs-primary-action cs-huge-btn" onClick={handlePress} disabled={launched}>
            {launched ? 'Whoosh!' : 'Count Down! (OK)'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------- Mode: Which Has More? ---------- */

function WhichHasMore({ roundIdx, paused, playerId, onReward, onSolved }) {
  const alive = useAlive();
  const [round] = useState(function () { return makeMoreRound(roundIdx, Math.random); });
  const [wrongSide, setWrongSide] = useState(null);
  const [solved, setSolved] = useState(false);
  const question = round.ask === 'more' ? 'cs_q_more' : 'cs_q_fewer';

  useFocusOnMount('.cs-panel-btn', [roundIdx]);

  useEffect(function () {
    if (!paused) playKidsClip(clip(question));
  }, []);

  const handlePick = function (side) {
    if (paused || solved) return;
    if (side === round.answer) {
      setSolved(true);
      onReward();
      playKidsClip(praiseClip(playerId), function () {
        if (alive.current) setTimeout(function () { if (alive.current) onSolved(); }, 900);
      });
    } else {
      setWrongSide(side);
      playKidsClip(tryAgainClip());
    }
  };

  const showCounts = solved || wrongSide !== null;
  const renderPanel = function (side) {
    const g = round[side];
    let cls = 'cs-panel-btn';
    if (solved && side === round.answer) cls += ' correct';
    if (wrongSide === side && !solved) cls += ' wrong';
    return (
      <button
        type="button"
        data-focusable="true"
        className={cls}
        onClick={function () { handlePick(side); }}
        aria-label={side + ' group'}
      >
        <AnimalGroup kind={g.animal} count={g.count} size={118} perRow={4} litCount={null} currentIdx={-1} />
        <div className="cs-panel-count">{showCounts ? g.count : ''}</div>
      </button>
    );
  };

  return (
    <div className="cs-column">
      <div className="cs-prompt">
        Which group has <b className={round.ask === 'more' ? 'cs-more' : 'cs-fewer'}>{round.ask === 'more' ? 'MORE' : 'FEWER'}</b>?
      </div>
      <div className="cs-panels">
        {renderPanel('left')}
        <div className="cs-vs">or</div>
        {renderPanel('right')}
      </div>
      <div className="btn-row" style={{ justifyContent: 'center', marginTop: 12 }}>
        <button type="button" data-focusable="true" className="tv-btn" onClick={function () { playKidsClip(clip(question)); }}>
          <AppIcon name="speaker" size={18} style={{ marginRight: 8 }} />
          Hear Question
        </button>
      </div>
    </div>
  );
}

/* ---------- Mode: Add Together ---------- */

function AddTogether({ roundIdx, paused, playerId, prevRef, onReward, onSolved }) {
  const alive = useAlive();
  const [round] = useState(function () {
    const r = makeAddRound(roundIdx, Math.random, prevRef.current);
    prevRef.current = r;
    return r;
  });
  const [wrong, setWrong] = useState([]);
  const [helpIdx, setHelpIdx] = useState(-1);
  const [hint, setHint] = useState(null);
  const [solved, setSolved] = useState(false);
  const helping = helpIdx >= 0;

  useFocusOnMount('.cs-num-btn', [roundIdx]);

  useEffect(function () {
    if (!paused) playKidsClip(clip('cs_q_add'));
  }, []);

  const countTogether = function (after) {
    runCountTogether(round.sum, setHelpIdx, alive, after, true);
  };

  const handlePick = function (n) {
    if (paused || solved || helping) return;
    if (n === round.sum) {
      setSolved(true);
      setHint(null);
      onReward();
      playKidsSequence([addClip(round.a, round.b), praiseClip(playerId)], function () {
        if (alive.current) setTimeout(function () { if (alive.current) onSolved(); }, 700);
      });
    } else {
      setWrong(wrong.concat([n]));
      playKidsClip(tryAgainClip(), function () {
        countTogether(function () { if (alive.current) setHint(round.sum); });
      });
    }
  };

  // Highlight progresses through group A, then group B.
  const litA = helping ? Math.min(round.a, helpIdx + 1) : null;
  const litB = helping ? Math.max(0, helpIdx + 1 - round.a) : null;
  const curA = helping && helpIdx < round.a ? helpIdx : -1;
  const curB = helping && helpIdx >= round.a ? helpIdx - round.a : -1;

  return (
    <div className="cs-column">
      <div className="cs-prompt">How many {animalLabel(round.animal, 2)} altogether?</div>
      <div className="cs-add-row">
        <div className="cs-add-box">
          <AnimalGroup kind={round.animal} count={round.a} size={104} perRow={3} litCount={litA} currentIdx={curA} />
          <div className="cs-add-num">{round.a}</div>
        </div>
        <div className="cs-math-sign">+</div>
        <div className="cs-add-box">
          <AnimalGroup kind={round.animal} count={round.b} size={104} perRow={3} litCount={litB} currentIdx={curB} />
          <div className="cs-add-num">{round.b}</div>
        </div>
        <div className="cs-math-sign">=</div>
        <div className={'cs-add-box result' + (solved ? ' solved' : '')}>
          {solved ? (
            <div className="kids-pop-item">
              <AnimalGroup kind={round.animal} count={round.sum} size={66} perRow={3} litCount={null} currentIdx={-1} />
              <div className="cs-add-num big">{round.sum}</div>
            </div>
          ) : (
            <div className="cs-add-question">{helping ? helpIdx + 1 : '?'}</div>
          )}
        </div>
      </div>
      <ChoiceRow choices={round.choices} onPick={handlePick} wrong={wrong} hint={hint} correct={solved ? round.sum : null} />
      <div className="btn-row" style={{ justifyContent: 'center', marginTop: 10 }}>
        <button type="button" data-focusable="true" className="tv-btn" onClick={function () { if (!helping) playKidsClip(clip('cs_q_add')); }}>
          <AppIcon name="speaker" size={18} style={{ marginRight: 8 }} />
          Hear Question
        </button>
        <button type="button" data-focusable="true" className="tv-btn emerald" onClick={function () { if (!helping && !solved && !paused) countTogether(null); }}>
          Count With Me
        </button>
      </div>
    </div>
  );
}

/* ---------- Celebration ---------- */

const CONFETTI = [];
for (let i = 0; i < 22; i += 1) {
  CONFETTI.push({
    left: (i * 4.6 + (i % 3) * 1.7) % 98,
    delay: (i % 7) * 0.35,
    duration: 2.6 + (i % 5) * 0.45,
    color: DOT_COLORS[i % DOT_COLORS.length],
    star: i % 3 === 0,
  });
}

export function Celebration({ playerId, totals, onDone }) {
  const player = getPlayer(playerId);
  useFocusOnMount('.cs-celebrate-btn', []);
  useEffect(function () {
    const t = setTimeout(onDone, 7000);
    return function () { clearTimeout(t); };
  }, []);
  return (
    <div className="cs-celebrate">
      {CONFETTI.map(function (c, i) {
        const style = {
          left: c.left + '%',
          animationDelay: c.delay + 's',
          WebkitAnimationDelay: c.delay + 's',
          animationDuration: c.duration + 's',
          WebkitAnimationDuration: c.duration + 's',
        };
        return (
          <span key={i} className="cs-confetti" style={style}>
            {c.star ? <AppIcon name="star" size={34} color={c.color} /> : <span className="cs-confetti-bit" style={{ backgroundColor: c.color }} />}
          </span>
        );
      })}
      <div className="cs-celebrate-card kids-pop-item">
        <KidsIllustration kind="trophy" size={220} />
        <div className="cs-celebrate-title">Hooray, {player.label}!</div>
        <div className="cs-celebrate-ar" dir="rtl">ما شاء الله يا {player.ar}! خمس نجوم</div>
        <div className="cs-celebrate-stars">
          {[0, 1, 2, 3, 4].map(function (i) {
            return <span key={i} className="cs-celebrate-star" style={{ animationDelay: (i * 0.15) + 's', WebkitAnimationDelay: (i * 0.15) + 's' }}><AppIcon name="star" size={64} /></span>;
          })}
        </div>
        <div className="cs-celebrate-totals">
          Asser: {totals.asser} stars • Eyad: {totals.eyad} stars
        </div>
        <button type="button" data-focusable="true" className="tv-btn primary cs-celebrate-btn cs-huge-btn" onClick={onDone}>
          Keep Playing!
        </button>
      </div>
    </div>
  );
}

/* ---------- Studio shell ---------- */

export default function KidsCountingStudio({ activity, externalPauseReason, onClose }) {
  const [playerId, setPlayerId] = useState(readActivePlayer);
  const [roundIdx, setRoundIdx] = useState(0);
  const [sessionStars, setSessionStars] = useState(0);
  const [totals, setTotals] = useState(readStars);
  const [celebrating, setCelebrating] = useState(false);
  const pendingCelebrationRef = useRef(false);
  const prevRoundRef = useRef(null);
  const paused = Boolean(externalPauseReason);

  useEffect(function () {
    return function () { stopKidsAudio(); };
  }, []);

  useEffect(function () {
    if (paused) stopKidsAudio();
  }, [paused]);

  useEffect(function () {
    if (celebrating) playKidsSequence([clip('cs_celebrate_en'), clip('cs_celebrate_ar')]);
  }, [celebrating]);

  const finishCelebration = function () {
    stopKidsAudio();
    setCelebrating(false);
    setRoundIdx(function (r) { return r + 1; });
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
  }, [externalPauseReason, celebrating, onClose]);

  if (!activity) return null;

  const handleReward = function () {
    const nextTotals = addStars(playerId, 1);
    setTotals(nextTotals);
    const nextSession = sessionStars + 1;
    setSessionStars(nextSession);
    if (nextSession % STARS_PER_CELEBRATION === 0) pendingCelebrationRef.current = true;
  };

  const handleSolved = function () {
    if (pendingCelebrationRef.current) {
      pendingCelebrationRef.current = false;
      setCelebrating(true);
      return;
    }
    setRoundIdx(function (r) { return r + 1; });
  };

  const handleSkip = function () {
    stopKidsAudio();
    setRoundIdx(function (r) { return r + 1; });
  };

  const choosePlayer = function (id) {
    setPlayerId(id);
    writeActivePlayer(id);
  };

  const modeKey = activity.id + '_' + roundIdx;
  const modeProps = {
    roundIdx: roundIdx,
    paused: paused || celebrating,
    playerId: playerId,
    prevRef: prevRoundRef,
    onReward: handleReward,
    onSolved: handleSolved,
    onSkip: handleSkip,
  };

  let body = null;
  if (activity.mode === 'count') body = <CountWithMe key={modeKey} {...modeProps} />;
  else if (activity.mode === 'choose') body = <CountAndChoose key={modeKey} {...modeProps} />;
  else if (activity.mode === 'next') body = <MissingNumber key={modeKey} {...modeProps} />;
  else if (activity.mode === 'countdown') body = <CountdownRocket key={modeKey} {...modeProps} />;
  else if (activity.mode === 'more') body = <WhichHasMore key={modeKey} {...modeProps} />;
  else if (activity.mode === 'add') body = <AddTogether key={modeKey} {...modeProps} />;

  const progress = sessionStars % STARS_PER_CELEBRATION;
  const accent = activity.accent || '#38bdf8';

  return (
    <div
      className="fullscreen-overlay cs-overlay"
      data-modal-scope="kids-game"
      style={{ backgroundColor: '#05080f', padding: '22px 42px', justifyContent: 'space-between' }}
    >
      <WebOSKeepAwake active={!paused} idleTimeoutMs={IDLE_SLEEP_MS} />

      <div className="cs-header">
        <div className="cs-header-title">
          <span className="cs-header-icon"><KidsIllustration kind={activity.svgIcon} size={58} /></span>
          <div>
            <div style={{ fontSize: 15, color: accent, fontWeight: 800 }}>COUNTING STUDIO • Round {roundIdx + 1}</div>
            <h2 style={{ fontSize: 32, margin: '2px 0 0 0' }}>
              {activity.title}{' '}
              <span style={{ fontSize: 24, color: '#f0c94d', marginLeft: 10 }} dir="rtl">{activity.arTitle}</span>
            </h2>
          </div>
        </div>

        <div className="btn-row" style={{ alignItems: 'center', marginBottom: 0 }}>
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
                  <AppIcon name="star" size={30} color={i < progress ? '#facc15' : '#334155'} />
                </span>
              );
            })}
          </div>
          <button
            type="button"
            data-focusable="true"
            className="tv-btn small danger"
            style={{ marginBottom: 0 }}
            onClick={function () { stopKidsAudio(); onClose(); }}
          >
            <AppIcon name="close" size={16} style={{ marginRight: 8 }} />
            Exit
          </button>
        </div>
      </div>

      <div className="cs-stage" style={{ borderColor: accent }}>
        {body}
        {celebrating && <Celebration playerId={playerId} totals={totals} onDone={finishCelebration} />}
      </div>
    </div>
  );
}
