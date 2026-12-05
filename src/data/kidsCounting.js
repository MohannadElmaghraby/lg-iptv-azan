/**
 * Counting Studio data & pure round generators for Asser & Eyad (آسر وإياد, ages 3–4).
 * Animal-themed, English counting voice + Egyptian Arabic praise, 100% offline MP3s.
 * All visuals are inline SVG kinds rendered by KidsIllustration (no system emojis — LG webOS 4.0 safe).
 */

export const AUDIO_BASE = './audio/kids/';

// Keep in sync with ANIMALS in scripts/generate_kids_audio.py
export const COUNTING_ANIMALS = [
  { kind: 'duck', singular: 'duck', plural: 'ducks', color: '#facc15' },
  { kind: 'lion', singular: 'lion', plural: 'lions', color: '#f59e0b' },
  { kind: 'fish', singular: 'fish', plural: 'fish', color: '#06b6d4' },
  { kind: 'cat', singular: 'cat', plural: 'cats', color: '#f472b6' },
  { kind: 'dog', singular: 'dog', plural: 'dogs', color: '#fb923c' },
  { kind: 'sheep', singular: 'sheep', plural: 'sheep', color: '#cbd5e1' },
  { kind: 'frog', singular: 'frog', plural: 'frogs', color: '#22c55e' },
  { kind: 'penguin', singular: 'penguin', plural: 'penguins', color: '#38bdf8' },
];

export const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

export const STARS_PER_CELEBRATION = 5;

export const COUNTING_ACTIVITIES = [
  {
    id: 'cs_count_with_me',
    mode: 'count',
    title: 'Count With Me',
    arTitle: 'يلا نعد سوا',
    description: 'Press OK to count each animal, one by one, from 1 to 10!',
    badge: '1 – 10',
    svgIcon: 'duck',
    accent: '#facc15',
  },
  {
    id: 'cs_count_choose',
    mode: 'choose',
    title: 'Count & Choose',
    arTitle: 'عد واختار الرقم',
    description: 'How many animals? Count them and pick the right number!',
    badge: 'HOW MANY?',
    svgIcon: 'lion',
    accent: '#f59e0b',
  },
  {
    id: 'cs_missing_number',
    mode: 'next',
    title: 'Missing Number',
    arTitle: 'الرقم الناقص',
    description: 'Which number is hiding? 1, 2, ?, 4',
    badge: 'NUMBER ORDER',
    svgIcon: 'numbers',
    accent: '#a78bfa',
  },
  {
    id: 'cs_countdown_rocket',
    mode: 'countdown',
    title: 'Countdown Rocket',
    arTitle: 'العد التنازلي للصاروخ',
    description: 'Count down 5, 4, 3, 2, 1 — and Blast Off!',
    badge: 'BLAST OFF',
    svgIcon: 'rocket',
    accent: '#6366f1',
  },
  {
    id: 'cs_which_more',
    mode: 'more',
    title: 'Which Has More?',
    arTitle: 'مين أكتر؟',
    description: 'Look at two groups of animals — which one has more?',
    badge: 'MORE / FEWER',
    svgIcon: 'fish',
    accent: '#06b6d4',
  },
  {
    id: 'cs_add_together',
    mode: 'add',
    title: 'Add Together',
    arTitle: 'نجمع سوا',
    description: '2 frogs + 1 frog = 3 frogs! Put the groups together.',
    badge: 'MINI MATH',
    svgIcon: 'frog',
    accent: '#22c55e',
  },
];

export function countClip(n) {
  return AUDIO_BASE + 'cnt_' + n + '.mp3';
}

export function animalCountClip(kind, n) {
  return AUDIO_BASE + 'cs_n_' + kind + '_' + n + '.mp3';
}

export function howManyClip(kind) {
  return AUDIO_BASE + 'cs_q_' + kind + '.mp3';
}

export function addClip(a, b) {
  return AUDIO_BASE + 'cs_add_' + a + '_' + b + '.mp3';
}

export function clip(name) {
  return AUDIO_BASE + name + '.mp3';
}

export function getAnimal(kind) {
  for (let i = 0; i < COUNTING_ANIMALS.length; i += 1) {
    if (COUNTING_ANIMALS[i].kind === kind) return COUNTING_ANIMALS[i];
  }
  return COUNTING_ANIMALS[0];
}

export function animalLabel(kind, n) {
  const a = getAnimal(kind);
  return n === 1 ? a.singular : a.plural;
}

export function numberWord(n) {
  return NUMBER_WORDS[n] || String(n);
}

export function pickInt(min, max, rand) {
  const r = rand || Math.random;
  return min + Math.floor(r() * (max - min + 1));
}

export function shuffle(list, rand) {
  const r = rand || Math.random;
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(r() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

export function pickAnimal(rand, avoidKind) {
  let a = COUNTING_ANIMALS[pickInt(0, COUNTING_ANIMALS.length - 1, rand)];
  if (avoidKind && a.kind === avoidKind) {
    const idx = (COUNTING_ANIMALS.indexOf(a) + 1) % COUNTING_ANIMALS.length;
    a = COUNTING_ANIMALS[idx];
  }
  return a;
}

/**
 * 3 distinct numbers (answer + 2 nearby distractors) within [min, max], shuffled.
 */
export function makeNumberChoices(answer, min, max, rand) {
  const candidates = [answer - 1, answer + 1, answer - 2, answer + 2, answer + 3, answer - 3];
  const picked = [answer];
  const nearby = shuffle(candidates.slice(0, 2), rand).concat(shuffle(candidates.slice(2), rand));
  for (let i = 0; i < nearby.length && picked.length < 3; i += 1) {
    const c = nearby[i];
    if (c >= min && c <= max && picked.indexOf(c) === -1) picked.push(c);
  }
  for (let c = min; picked.length < 3 && c <= max; c += 1) {
    if (picked.indexOf(c) === -1) picked.push(c);
  }
  return shuffle(picked, rand);
}

/** Count & Choose: first rounds 1–5, then 1–10. Never repeats the previous count. */
export function makeChooseRound(roundIdx, rand, prev) {
  const maxCount = roundIdx < 4 ? 5 : 10;
  let count = pickInt(1, maxCount, rand);
  if (prev && prev.count === count) count = count === maxCount ? 1 : count + 1;
  const animal = pickAnimal(rand, prev && prev.animal);
  return {
    animal: animal.kind,
    count: count,
    choices: makeNumberChoices(count, 1, 10, rand),
  };
}

/** Missing Number: a run of 4 consecutive numbers (within 1–10) with one hidden box. */
export function makeMissingRound(roundIdx, rand) {
  const maxStart = roundIdx < 3 ? 2 : 7;
  const start = pickInt(1, maxStart, rand);
  const sequence = [start, start + 1, start + 2, start + 3];
  const missingIdx = pickInt(1, 3, rand);
  const answer = sequence[missingIdx];
  return {
    sequence: sequence,
    missingIdx: missingIdx,
    answer: answer,
    choices: makeNumberChoices(answer, 1, 10, rand),
  };
}

/** Which Has More?: two groups (1–8) that differ by at least 2 so toddlers can see it. */
export function makeMoreRound(roundIdx, rand) {
  const ask = roundIdx >= 4 && rand() < 0.4 ? 'fewer' : 'more';
  const a = pickInt(1, 8, rand);
  let b = pickInt(1, 8, rand);
  if (Math.abs(a - b) < 2) {
    b = a <= 4 ? a + pickInt(2, 4, rand) : a - pickInt(2, 4, rand);
  }
  if (b < 1) b = 1;
  if (b > 8) b = 8;
  const leftAnimal = pickAnimal(rand);
  const rightAnimal = pickAnimal(rand, leftAnimal.kind);
  const leftBigger = a > b;
  let answer;
  if (ask === 'more') answer = leftBigger ? 'left' : 'right';
  else answer = leftBigger ? 'right' : 'left';
  return {
    ask: ask,
    left: { animal: leftAnimal.kind, count: a },
    right: { animal: rightAnimal.kind, count: b },
    answer: answer,
  };
}

/** Add Together: a + b with sums up to 4 first, then up to 6. */
export function makeAddRound(roundIdx, rand, prev) {
  const maxSum = roundIdx < 3 ? 4 : 6;
  let a = pickInt(1, maxSum - 1, rand);
  let b = pickInt(1, maxSum - a, rand);
  if (prev && prev.a === a && prev.b === b) {
    const t = a;
    a = b;
    b = t;
    if (a === b && a + 1 + b <= maxSum) a += 1;
  }
  const animal = pickAnimal(rand, prev && prev.animal);
  const sum = a + b;
  return {
    animal: animal.kind,
    a: a,
    b: b,
    sum: sum,
    choices: makeNumberChoices(sum, 1, 10, rand),
  };
}

/** Countdown alternates 5 → 1 and 10 → 1. */
export function countdownStart(roundIdx) {
  return roundIdx % 2 === 0 ? 5 : 10;
}

/** Count With Me levels: 1..10, then loops back with a new animal. */
export function countWithMeTarget(roundIdx) {
  return (roundIdx % 10) + 1;
}

export function countWithMeAnimal(roundIdx) {
  return COUNTING_ANIMALS[roundIdx % COUNTING_ANIMALS.length].kind;
}

/** Praise mix: the child's name in English or Egyptian Arabic, plus generic cheers. */
export function praiseClip(playerId, rand) {
  const r = rand || Math.random;
  const who = playerId === 'asser' || playerId === 'eyad' ? playerId : 'both';
  const roll = r();
  if (roll < 0.35) return clip('cs_praise_' + who);
  if (roll < 0.6) return clip('cs_praise_ar_' + who);
  if (roll < 0.85) return clip('cs_praise_en_' + pickInt(1, 5, r));
  return clip('cs_praise_ar_' + pickInt(1, 3, r));
}

export function tryAgainClip(rand) {
  const r = rand || Math.random;
  return clip(r() < 0.6 ? 'cs_try_en' : 'cs_try_ar');
}

/** Ten-frame layout: rows of 5 so toddlers can "see" 5 and 10 at a glance. */
export function tenFrameRows(count) {
  const rows = [];
  for (let start = 0; start < count; start += 5) {
    const row = [];
    for (let i = start; i < Math.min(count, start + 5); i += 1) row.push(i);
    rows.push(row);
  }
  return rows;
}

/** Every audio clip referenced by the Counting Studio (used by the asset integrity test). */
export function allCountingClips() {
  const out = [];
  for (let i = 0; i < COUNTING_ANIMALS.length; i += 1) {
    const k = COUNTING_ANIMALS[i].kind;
    out.push(howManyClip(k));
    for (let n = 1; n <= 10; n += 1) out.push(animalCountClip(k, n));
  }
  for (let a = 1; a <= 5; a += 1) {
    for (let b = 1; b <= 5; b += 1) {
      if (a + b <= 6) out.push(addClip(a, b));
    }
  }
  for (let n = 1; n <= 10; n += 1) out.push(countClip(n));
  const names = [
    'cs_intro_count', 'cs_count_together', 'cs_q_next', 'cs_countdown_intro', 'cs_blastoff',
    'cs_q_more', 'cs_q_fewer', 'cs_q_add', 'cs_try_en', 'cs_try_ar', 'cs_celebrate_en', 'cs_celebrate_ar',
    'cs_praise_asser', 'cs_praise_eyad', 'cs_praise_both',
    'cs_praise_ar_asser', 'cs_praise_ar_eyad', 'cs_praise_ar_both',
    'cs_praise_en_1', 'cs_praise_en_2', 'cs_praise_en_3', 'cs_praise_en_4', 'cs_praise_en_5',
    'cs_praise_ar_1', 'cs_praise_ar_2', 'cs_praise_ar_3',
  ];
  for (let i = 0; i < names.length; i += 1) out.push(clip(names[i]));
  return out;
}
