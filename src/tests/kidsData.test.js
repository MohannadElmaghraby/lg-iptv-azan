import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { KIDS_LEARNING_LESSONS } from '../data/kidsLessons.js';
import { KIDS_GAMES } from '../data/kidsGames.js';
import {
  COUNTING_ACTIVITIES,
  COUNTING_ANIMALS,
  allCountingClips,
  makeNumberChoices,
  makeChooseRound,
  makeMissingRound,
  makeMoreRound,
  makeAddRound,
  countdownStart,
  countWithMeTarget,
  praiseClip,
  tenFrameRows,
  shuffle,
} from '../data/kidsCounting.js';
import { hasSvgIllustration } from '../components/KidsIllustration.jsx';

const PUBLIC_DIR = path.resolve(process.cwd(), 'public');
const SRC_DIR = path.resolve(process.cwd(), 'src');

function publicPath(rel) {
  return path.join(PUBLIC_DIR, rel.replace(/^\.\//, ''));
}

// Deterministic PRNG so generator tests are reproducible.
function seeded(seed) {
  let s = seed;
  return function () {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

// Emoji / pictograph ranges that render as empty boxes on LG webOS 4.0 (2018 system fonts).
const EMOJI_RE = /[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{2300}-\u{23FF}\u{25A0}-\u{25FF}\u{FE0F}\u{200D}]/u;

describe('Kids Lessons, Step Counting & Games Asset Integrity', () => {
  it('ensures every lesson slide audio MP3, SVG illustration, and counting 1-20 MP3 exists', () => {
    expect(KIDS_LEARNING_LESSONS.length).toBeGreaterThanOrEqual(9);
    for (const lesson of KIDS_LEARNING_LESSONS) {
      expect(lesson.slides.length).toBeGreaterThan(0);
      for (const slide of lesson.slides) {
        if (slide.audio) {
          const p = publicPath(slide.audio);
          expect(fs.existsSync(p), 'Missing lesson audio: ' + p).toBe(true);
          expect(fs.statSync(p).size).toBeGreaterThan(500);
        }
        if (slide.visual) {
          expect(hasSvgIllustration(slide.visual), 'Missing SVG illustration for visual: ' + slide.visual).toBe(true);
        }
        if (slide.compare) {
          expect(hasSvgIllustration(slide.compare.big)).toBe(true);
          expect(hasSvgIllustration(slide.compare.small)).toBe(true);
        }
        if (slide.addA) {
          expect(slide.addA).toBeGreaterThan(0);
          expect(slide.addA).toBeLessThan(slide.count);
          expect(slide.bigBadge).toBe(slide.addA + ' + ' + (slide.count - slide.addA) + ' = ' + slide.count);
        }
      }
    }

    for (let n = 1; n <= 20; n += 1) {
      const cntPath = path.join(PUBLIC_DIR, 'audio', 'kids', `cnt_${n}.mp3`);
      expect(fs.existsSync(cntPath), 'Missing counting MP3: ' + cntPath).toBe(true);
    }

    const azanPath = path.join(PUBLIC_DIR, 'audio', 'azan.mp3');
    expect(fs.existsSync(azanPath), 'Missing bundled azan.mp3').toBe(true);
    expect(fs.statSync(azanPath).size, 'azan.mp3 too small (expected real recording)').toBeGreaterThan(1000000);
  });

  it('keeps the countdown slide counting down and Big & Small showing both animals', () => {
    const math = KIDS_LEARNING_LESSONS.find((l) => l.id === 'lesson_counting_math');
    const countdown = math.slides.find((s) => s.word === 'Countdown!');
    expect(countdown.countdown).toBe(true);
    const bigSmall = math.slides.find((s) => s.word === 'Big & Small');
    expect(bigSmall.compare).toEqual({ big: 'elephant', small: 'mouse' });
  });

  it('ensures every preschool game round has 3 choices, 1 correct answer, valid audio and SVG art', () => {
    expect(KIDS_GAMES.length).toBe(4);
    for (const game of KIDS_GAMES) {
      expect(hasSvgIllustration(game.svgIcon), 'Missing game icon SVG: ' + game.svgIcon).toBe(true);
      for (const round of game.rounds) {
        expect(round.choices.length).toBe(3);
        const correctCount = round.choices.filter((c) => c.correct).length;
        expect(correctCount).toBe(1);
        const p = publicPath(round.audio);
        expect(fs.existsSync(p), 'Missing game round audio: ' + p).toBe(true);
        expect(hasSvgIllustration(round.svg), 'Missing round SVG: ' + round.svg).toBe(true);
        for (const ch of round.choices) {
          expect(ch.icon, 'Emoji icon field is not allowed (use svg)').toBeUndefined();
          if (ch.svg) expect(hasSvgIllustration(ch.svg), 'Missing choice SVG: ' + ch.svg).toBe(true);
        }
      }
    }

    for (const f of ['salam_ar.mp3', 'salam_en.mp3']) {
      const p = path.join(PUBLIC_DIR, 'audio', 'kids', f);
      expect(fs.existsSync(p), 'Missing clip: ' + p).toBe(true);
    }

    const keepAwakePath = path.join(PUBLIC_DIR, 'video', 'keepawake.mp4');
    expect(fs.existsSync(keepAwakePath), 'Missing webOS keepawake.mp4').toBe(true);
    const stat = fs.statSync(keepAwakePath);
    expect(stat.size).toBeGreaterThan(500);
    expect(stat.size).toBeLessThan(50000);
  });

  it('has zero emojis in Kids data and components (they render as boxes on LG webOS 4.0)', () => {
    const files = [
      'data/kidsLessons.js',
      'data/kidsGames.js',
      'data/kidsCounting.js',
      'components/KidsIllustration.jsx',
      'components/KidsLearningPlayer.jsx',
      'components/KidsGamePlayer.jsx',
      'components/KidsCountingStudio.jsx',
      'components/KidsTimerView.jsx',
      'utils/kidsStars.js',
    ];
    for (const rel of files) {
      const lines = fs.readFileSync(path.join(SRC_DIR, rel), 'utf8').split('\n');
      lines.forEach((line, i) => {
        expect(EMOJI_RE.test(line), rel + ':' + (i + 1) + ' contains an emoji/pictograph: ' + line.trim()).toBe(false);
      });
    }
  });
});

describe('Counting Studio', () => {
  it('bundles every Counting Studio voice clip as a real MP3', () => {
    const clips = allCountingClips();
    expect(clips.length).toBeGreaterThan(120);
    for (const c of clips) {
      const p = publicPath(c);
      expect(fs.existsSync(p), 'Missing Counting Studio clip: ' + p).toBe(true);
      expect(fs.statSync(p).size, 'Clip too small: ' + p).toBeGreaterThan(2000);
    }
  });

  it('defines 6 activities with SVG art for every activity and animal', () => {
    expect(COUNTING_ACTIVITIES.map((a) => a.mode)).toEqual(['count', 'choose', 'next', 'countdown', 'more', 'add']);
    for (const a of COUNTING_ACTIVITIES) expect(hasSvgIllustration(a.svgIcon)).toBe(true);
    for (const a of COUNTING_ANIMALS) expect(hasSvgIllustration(a.kind)).toBe(true);
  });

  it('makes 3 distinct, in-range, shuffled number choices including the answer', () => {
    const rand = seeded(7);
    for (let answer = 1; answer <= 10; answer += 1) {
      for (let k = 0; k < 20; k += 1) {
        const choices = makeNumberChoices(answer, 1, 10, rand);
        expect(choices.length).toBe(3);
        expect(new Set(choices).size).toBe(3);
        expect(choices).toContain(answer);
        for (const c of choices) {
          expect(c).toBeGreaterThanOrEqual(1);
          expect(c).toBeLessThanOrEqual(10);
        }
      }
    }
  });

  it('does not always put the right answer in the same position', () => {
    const rand = seeded(42);
    const positions = new Set();
    for (let i = 0; i < 40; i += 1) {
      positions.add(makeNumberChoices(5, 1, 10, rand).indexOf(5));
    }
    expect(positions.size).toBe(3);
  });

  it('starts Count & Choose easy (1–5) and never repeats the previous count', () => {
    const rand = seeded(3);
    let prev = null;
    for (let i = 0; i < 60; i += 1) {
      const r = makeChooseRound(i, rand, prev);
      if (i < 4) expect(r.count).toBeLessThanOrEqual(5);
      expect(r.count).toBeGreaterThanOrEqual(1);
      expect(r.count).toBeLessThanOrEqual(10);
      expect(r.choices).toContain(r.count);
      if (prev) expect(r.count).not.toBe(prev.count);
      prev = r;
    }
  });

  it('builds valid missing-number runs within 1–10', () => {
    const rand = seeded(11);
    for (let i = 0; i < 60; i += 1) {
      const r = makeMissingRound(i, rand);
      expect(r.sequence.length).toBe(4);
      for (let k = 1; k < 4; k += 1) expect(r.sequence[k]).toBe(r.sequence[k - 1] + 1);
      expect(r.sequence[0]).toBeGreaterThanOrEqual(1);
      expect(r.sequence[3]).toBeLessThanOrEqual(10);
      expect(r.answer).toBe(r.sequence[r.missingIdx]);
      expect(r.missingIdx).toBeGreaterThanOrEqual(1);
      expect(r.choices).toContain(r.answer);
    }
  });

  it('builds "which has more/fewer" groups that clearly differ and a correct answer side', () => {
    const rand = seeded(5);
    for (let i = 0; i < 80; i += 1) {
      const r = makeMoreRound(i, rand);
      const a = r.left.count;
      const b = r.right.count;
      expect(Math.abs(a - b)).toBeGreaterThanOrEqual(2);
      expect(Math.min(a, b)).toBeGreaterThanOrEqual(1);
      expect(Math.max(a, b)).toBeLessThanOrEqual(8);
      const moreSide = a > b ? 'left' : 'right';
      const fewerSide = moreSide === 'left' ? 'right' : 'left';
      expect(r.answer).toBe(r.ask === 'more' ? moreSide : fewerSide);
      expect(r.left.animal).not.toBe(r.right.animal);
    }
  });

  it('builds add-together rounds with sums up to 6 that have bundled equation audio', () => {
    const rand = seeded(9);
    let prev = null;
    for (let i = 0; i < 60; i += 1) {
      const r = makeAddRound(i, rand, prev);
      expect(r.a).toBeGreaterThanOrEqual(1);
      expect(r.b).toBeGreaterThanOrEqual(1);
      expect(r.sum).toBe(r.a + r.b);
      expect(r.sum).toBeLessThanOrEqual(i < 3 ? 4 : 6);
      expect(r.choices).toContain(r.sum);
      expect(fs.existsSync(path.join(PUBLIC_DIR, 'audio', 'kids', 'cs_add_' + r.a + '_' + r.b + '.mp3'))).toBe(true);
      prev = r;
    }
  });

  it('counts 1→10 in Count With Me and alternates 5/10 countdowns', () => {
    expect([0, 1, 2, 9, 10].map(countWithMeTarget)).toEqual([1, 2, 3, 10, 1]);
    expect([0, 1, 2, 3].map(countdownStart)).toEqual([5, 10, 5, 10]);
  });

  it('praises the selected child and lays animals out in ten-frame rows of 5', () => {
    const rand = seeded(1);
    for (let i = 0; i < 30; i += 1) {
      const c = praiseClip('asser', rand);
      expect(c).not.toMatch(/eyad|both/);
      expect(fs.existsSync(publicPath(c))).toBe(true);
    }
    expect(tenFrameRows(7)).toEqual([[0, 1, 2, 3, 4], [5, 6]]);
    expect(tenFrameRows(10).length).toBe(2);
    expect(shuffle([1, 2, 3], seeded(2)).sort()).toEqual([1, 2, 3]);
  });
});
