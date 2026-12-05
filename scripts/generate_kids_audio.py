#!/usr/bin/env python3
"""
Generate bundled offline voice clips for the Asyad TV Kids Counting Studio.

LG webOS 4.0 (Chromium 53) cannot rely on window.speechSynthesis, so every
spoken phrase is pre-rendered to a small MP3 in public/audio/kids/ and played
via HTML5 <audio>.

Usage (from repo root):
    pip install edge-tts
    python3 scripts/generate_kids_audio.py            # only missing clips
    python3 scripts/generate_kids_audio.py --force    # regenerate all

Requires: edge-tts (network access) and ffmpeg (silence trimming).
"""
import asyncio
import os
import subprocess
import sys
import tempfile

import edge_tts

OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'audio', 'kids')

EN_VOICE = 'en-US-AnaNeural'      # warm child-friendly English voice
AR_VOICE = 'ar-EG-SalmaNeural'    # Egyptian Arabic voice for praise

NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']

# Keep in sync with COUNTING_ANIMALS in src/data/kidsCounting.js
ANIMALS = [
    ('duck', 'duck', 'ducks'),
    ('lion', 'lion', 'lions'),
    ('fish', 'fish', 'fish'),
    ('cat', 'cat', 'cats'),
    ('dog', 'dog', 'dogs'),
    ('sheep', 'sheep', 'sheep'),
    ('frog', 'frog', 'frogs'),
    ('penguin', 'penguin', 'penguins'),
]


def build_clips():
    clips = []

    def en(name, text, rate='-8%'):
        clips.append((name, EN_VOICE, text, rate))

    def ar(name, text, rate='-5%'):
        clips.append((name, AR_VOICE, text, rate))

    for kind, singular, plural in ANIMALS:
        en('cs_q_' + kind, 'How many ' + plural + '?')
        for n in range(1, 11):
            noun = singular if n == 1 else plural
            en('cs_n_%s_%d' % (kind, n), NUMBER_WORDS[n].capitalize() + ' ' + noun + '!')

    for a in range(1, 6):
        for b in range(1, 6):
            if a + b <= 6:
                en('cs_add_%d_%d' % (a, b),
                   '%s plus %s equals %s!' % (NUMBER_WORDS[a].capitalize(), NUMBER_WORDS[b], NUMBER_WORDS[a + b]))

    en('cs_intro_count', "Let's count together! Press OK to count each one.")
    en('cs_count_together', "Let's count them together!")
    en('cs_q_next', 'Which number is missing?')
    en('cs_countdown_intro', 'Ready for blast off? Press OK to count down!')
    en('cs_blastoff', 'Blast off! Whoosh!')
    en('cs_q_more', 'Which group has more?')
    en('cs_q_fewer', 'Which group has fewer?')
    en('cs_q_add', 'How many altogether?')

    en('cs_praise_en_1', 'Great job!')
    en('cs_praise_en_2', 'You did it!')
    en('cs_praise_en_3', 'Super counting!')
    en('cs_praise_en_4', 'Wow, amazing!')
    en('cs_praise_en_5', "That's right!")
    en('cs_praise_asser', 'Great job, Asser!')
    en('cs_praise_eyad', 'Great job, Eyad!')
    en('cs_praise_both', 'Great job, Asser and Eyad!')
    en('cs_try_en', "Oops! Let's try again.")
    en('cs_celebrate_en', 'Hooray! You earned five stars!')

    ar('cs_praise_ar_1', 'برافو عليك!')
    ar('cs_praise_ar_2', 'شاطر أوي!')
    ar('cs_praise_ar_3', 'الله! هايل!')
    ar('cs_praise_ar_asser', 'برافو يا آسر!')
    ar('cs_praise_ar_eyad', 'برافو يا إياد!')
    ar('cs_praise_ar_both', 'برافو يا آسر ويا إياد!')
    ar('cs_try_ar', 'معلش، حاول تاني!')
    ar('cs_celebrate_ar', 'ما شاء الله! خمس نجوم حلوين!')
    return clips


def trim_silence(src, dst):
    # Trim leading/trailing silence so sequences (count -> praise) feel snappy on TV.
    # Keep ~120ms of lead-in: soft vowel onsets ("Eight ducks") were being clipped, and
    # some TV audio outputs swallow the first few ms of a clip while waking up.
    af = ('silenceremove=start_periods=1:start_threshold=-55dB:start_silence=0.12,'
          'areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.12,areverse')
    subprocess.run(
        ['ffmpeg', '-y', '-loglevel', 'error', '-i', src, '-af', af,
         '-ac', '1', '-ar', '24000', '-b:a', '48k', dst],
        check=True,
    )


async def render(name, voice, text, rate, force):
    dst = os.path.join(OUT_DIR, name + '.mp3')
    if os.path.exists(dst) and not force:
        return False
    with tempfile.NamedTemporaryFile(suffix='.mp3', delete=False) as tmp:
        tmp_path = tmp.name
    try:
        for attempt in range(3):
            try:
                await edge_tts.Communicate(text, voice, rate=rate).save(tmp_path)
                break
            except Exception:  # transient network errors
                if attempt == 2:
                    raise
                await asyncio.sleep(1.5)
        trim_silence(tmp_path, dst)
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
    return True


async def main():
    force = '--force' in sys.argv
    os.makedirs(OUT_DIR, exist_ok=True)
    clips = build_clips()
    made = 0
    for name, voice, text, rate in clips:
        if await render(name, voice, text, rate, force):
            made += 1
            print('generated', name, '-', text)
    print('done: %d generated, %d total clips' % (made, len(clips)))


if __name__ == '__main__':
    asyncio.run(main())
