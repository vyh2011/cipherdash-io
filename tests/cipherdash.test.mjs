import assert from 'node:assert/strict';
import test from 'node:test';
import { buildLobbySpaceSymbols, getModeSlideDirection } from '../js/app.js';
import {
  ALPHABET,
  SPEEDRUN_MAIN_MAX_LETTERS,
  SPEEDRUN_MAIN_MIN_LETTERS,
  SPEEDRUN_PHRASE_COUNT,
  SPEEDRUN_TOTAL_LETTERS,
  applyDecodedKeyPress,
  computeLetterAvgMs,
  computeLetterHeatmapColors,
  countPhraseLetters,
  countSessionLetters,
  decodeA1Z26,
  encodeA1Z26,
  evaluateAnswerProgress,
  evaluateArcadeKeystroke,
  formatStopwatch,
  getAlphabetCoverage,
  letterToNumber,
  numberToLetter,
  parseCipherWords,
  pickNextTrainingLetter,
  resolveRaceOutcome,
  validateSpeedrunPhrases,
} from '../js/a1z26.js';
import {
  ALL_DICTIONARY_WORDS,
  CLEAN_ADVANCED_WORDS,
  CLEAN_BEGINNER_WORDS,
  CLEAN_INTERMEDIATE_WORDS,
  DICTIONARY_SET,
} from '../js/dictionary.js';
import {
  MAX_LEADERBOARD_ENTRIES,
  MIN_LEADERBOARD_ACCURACY,
  extractGoogleFirstName,
  getLeaderboardCollection,
  sanitizeLeaderboardPayload,
  sanitizeLetterAvgMs,
  sortLeaderboardEntries,
} from '../js/globalLeaderboard.js';
import { selectLeaderboardDisplayRows } from '../js/leaderboardView.js';
import {
  MORSE_ALPHABET_MAP,
  decodeMorse,
  encodeMorse,
  letterToMorse,
  morseToLetter,
  parseMorseWords,
  pickNextMorseTrainingLetter,
} from '../js/morse.js';
import {
  generateRoomCode,
  getRoomTopicPrefix,
  isLeaderboardRunEligible,
  isRoomLeaderboardEligible,
  normalizeRoomCode,
  sanitizePlayerHandle,
  shouldShowRoomBeginnerKey,
  validateRemoteRacePhrases,
} from '../js/raceClient.js';
import {
  calculateLevelFromMs,
  computePlayerLevelSummary,
  evaluateProfileRecordUpdate,
  findUserLeaderboardRank,
  formatLeaderboardRankText,
  renderLevelCircleMarkup,
} from '../js/levelSystem.js';
import {
  repairOrSynthesizeSpeedrunPhrases,
  synthesizeSpeedrunPhrases,
  synthesizeTrainPhrases,
} from '../js/wordGenerator.js';

test('letterToNumber and numberToLetter round-trip across A-Z', () => {
  for (let i = 0; i < ALPHABET.length; i++) {
    const ch = ALPHABET[i];
    assert.equal(letterToNumber(ch), i + 1);
    assert.equal(letterToNumber(ch.toLowerCase()), i + 1);
    assert.equal(numberToLetter(i + 1), ch);
  }
  assert.equal(letterToNumber('1'), null);
  assert.equal(numberToLetter(0), null);
  assert.equal(numberToLetter(27), null);
});

test('encodeA1Z26 and decodeA1Z26 round-trip phrases', () => {
  const encoded = encodeA1Z26('CAT DOG');
  assert.equal(encoded, '3 - 1 - 20  /  4 - 15 - 7');
  assert.equal(decodeA1Z26(encoded), 'CAT DOG');
});

test('parseCipherWords produces accurate character indices', () => {
  const words = parseCipherWords('CAT DOG');
  assert.equal(words.length, 2);
  assert.deepEqual(
    words[0].letters.map((l) => [l.letter, l.num, l.charIndex]),
    [
      ['C', 3, 0],
      ['A', 1, 1],
      ['T', 20, 2],
    ]
  );
  assert.deepEqual(
    words[1].letters.map((l) => [l.letter, l.num, l.charIndex]),
    [
      ['D', 4, 4],
      ['O', 15, 5],
      ['G', 7, 6],
    ]
  );
});

test('evaluateAnswerProgress and applyDecodedKeyPress work accurately', () => {
  assert.equal(evaluateAnswerProgress('CAT DOG', 'CAT DOG').isExactMatch, true);
  assert.equal(evaluateAnswerProgress('CAT DOG', 'CAX').mismatchIndex, 2);
  let input = '';
  for (const k of ['c', 'a', 't', ' ', 'd']) {
    input = applyDecodedKeyPress(input, k, 'CAT DOG');
  }
  assert.equal(input, 'CAT D');
  input = applyDecodedKeyPress(input, 'Backspace', 'CAT DOG');
  assert.equal(input, 'CAT ');
});

test('evaluateArcadeKeystroke handles drops, rejections, and autoSkipSpace', () => {
  const ok1 = evaluateArcadeKeystroke('CAT DOG', 'CA', 't');
  assert.equal(ok1.accepted, true);
  assert.equal(ok1.nextMatchedInput, 'CAT');

  const needSpace = evaluateArcadeKeystroke('CAT DOG', 'CAT', 'd');
  assert.equal(needSpace.accepted, false);
  assert.equal(needSpace.reason, 'need_space');
  assert.equal(needSpace.rejectedAtCharIndex, 4);

  const autoSpace = evaluateArcadeKeystroke('CAT DOG', 'CAT', 'd', { autoSkipSpace: true });
  assert.equal(autoSpace.accepted, true);
  assert.equal(autoSpace.nextMatchedInput, 'CAT D');

  const done = evaluateArcadeKeystroke('CAT', 'CA', 't');
  assert.equal(done.isExactMatch, true);

  const backspaceBlocked = evaluateArcadeKeystroke('CAT DOG', 'CA', 'Backspace');
  assert.equal(backspaceBlocked.accepted, false);
  assert.equal(backspaceBlocked.reason, 'ignored');
  assert.equal(backspaceBlocked.nextMatchedInput, 'CA');
});

test('formatStopwatch and pickNextTrainingLetter behave deterministically', () => {
  assert.equal(formatStopwatch(0), '00:00.00');
  assert.equal(formatStopwatch(65432), '01:05.43');
  const next = pickNextTrainingLetter({ range: 'landmarks', previousLetter: 'A', rng: () => 0 });
  assert.equal(next, 'E');
});

test('curated English dictionary contains valid A-Z words and full alphabet coverage', () => {
  assert.ok(ALL_DICTIONARY_WORDS.length >= 1000);
  for (const word of ALL_DICTIONARY_WORDS) {
    assert.ok(/^[A-Z]{2,14}$/.test(word), `Invalid dictionary entry: ${word}`);
  }
  for (const tier of [CLEAN_BEGINNER_WORDS, CLEAN_INTERMEDIATE_WORDS, CLEAN_ADVANCED_WORDS]) {
    const coverage = getAlphabetCoverage(tier);
    assert.equal(coverage.isComplete, true, `Missing letters in tier: ${coverage.missing.join(',')}`);
  }
});

test('synthesizeTrainPhrases generates unrelated verified dictionary words across all difficulties', () => {
  for (const difficulty of ['beginner', 'intermediate', 'advanced']) {
    for (let wordCount = 1; wordCount <= 6; wordCount++) {
      const batch = synthesizeTrainPhrases({ count: 5, wordCount, difficulty });
      assert.equal(batch.length, 5);
      for (const item of batch) {
        assert.equal(item.wordCount, wordCount);
        assert.equal(decodeA1Z26(item.cipher), item.plain);
        const words = item.plain.split(' ');
        assert.equal(new Set(words).size, words.length);
        for (const word of words) {
          assert.ok(DICTIONARY_SET.has(word), `Expected "${word}" to be in DICTIONARY_SET`);
        }
      }
    }
  }
});

test('synthesizeSpeedrunPhrases produces 80-letter runs with first 4 phrases 15-20 letters (3-4 words) covering A-Z across 300 trials', () => {
  for (let i = 0; i < 300; i++) {
    const phrases = synthesizeSpeedrunPhrases();
    assert.equal(phrases.length, SPEEDRUN_PHRASE_COUNT);

    const check = validateSpeedrunPhrases(phrases.map((p) => p.plain));
    assert.equal(check.valid, true, check.reason);

    let firstFourLetters = 0;
    for (let idx = 0; idx < 4; idx++) {
      const phrase = phrases[idx];
      const words = phrase.plain.split(' ');
      assert.ok(
        words.length >= 3 && words.length <= 4,
        `Phrase ${idx + 1} expected 3-4 words, got ${words.length} ("${phrase.plain}")`
      );
      assert.ok(
        phrase.letterCount >= SPEEDRUN_MAIN_MIN_LETTERS &&
          phrase.letterCount <= SPEEDRUN_MAIN_MAX_LETTERS,
        `Phrase ${idx + 1} expected ${SPEEDRUN_MAIN_MIN_LETTERS}-${SPEEDRUN_MAIN_MAX_LETTERS} letters, got ${phrase.letterCount} ("${phrase.plain}")`
      );
      firstFourLetters += phrase.letterCount;
    }

    assert.equal(
      getAlphabetCoverage(phrases.slice(0, 4).map((p) => p.plain)).isComplete,
      true,
      'First 4 phrases must cover all 26 letters A-Z'
    );

    const finalPhrase = phrases[4];
    assert.equal(finalPhrase.letterCount, SPEEDRUN_TOTAL_LETTERS - firstFourLetters);
    const totalLetters = phrases.reduce((sum, p) => sum + p.letterCount, 0);
    assert.equal(totalLetters, SPEEDRUN_TOTAL_LETTERS);

    for (const phrase of phrases) {
      const words = phrase.plain.split(' ');
      assert.equal(new Set(words).size, words.length);
      for (const word of words) {
        assert.ok(DICTIONARY_SET.has(word), `Expected "${word}" to be in DICTIONARY_SET`);
      }
    }
  }
});

test('repairOrSynthesizeSpeedrunPhrases filters non-dictionary seeds and repairs into valid 80-letter A-Z runs', () => {
  const repaired = repairOrSynthesizeSpeedrunPhrases([
    { id: 'fake', plain: 'PLALKELT QUOTTU ZZZZ', cipher: encodeA1Z26('PLALKELT QUOTTU ZZZZ'), wordCount: 3, letterCount: 18 },
    { id: 'short', plain: 'BLUE SUN', cipher: encodeA1Z26('BLUE SUN'), wordCount: 2, letterCount: 7 },
    { id: 'valid-seed', plain: 'BRIGHT FALCON JUMP', cipher: encodeA1Z26('BRIGHT FALCON JUMP'), wordCount: 3, letterCount: 16 },
  ]);
  assert.equal(repaired.some((p) => p.plain.includes('PLALKELT')), false);
  const check = validateSpeedrunPhrases(repaired.map((p) => p.plain));
  assert.equal(check.valid, true, check.reason);
  const totalLetters = repaired.reduce((sum, p) => sum + p.letterCount, 0);
  assert.equal(totalLetters, SPEEDRUN_TOTAL_LETTERS);
  for (const phrase of repaired) {
    for (const word of phrase.plain.split(' ')) {
      assert.ok(DICTIONARY_SET.has(word), `Expected "${word}" to be in DICTIONARY_SET`);
    }
  }
});

test('validateSpeedrunPhrases and 1v1 raceClient helpers enforce 80-letter and first-4 A-Z rules', () => {
  assert.equal(normalizeRoomCode(' ab-9*2k! '), 'AB92K');
  assert.equal(normalizeRoomCode('abcdefghij'), 'ABCDEF');
  assert.equal(sanitizePlayerHandle('   ', 'Host'), 'Host');
  assert.equal(sanitizePlayerHandle('  <Alex>  ', 'Host'), '<Alex>');

  for (let i = 0; i < 20; i++) {
    const code = generateRoomCode();
    assert.match(code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
  }

  const phrases = synthesizeSpeedrunPhrases();
  const validated = validateRemoteRacePhrases(phrases);
  assert.ok(validated);
  assert.equal(validated.length, SPEEDRUN_PHRASE_COUNT);
  assert.equal(validated[0].plain, phrases[0].plain);

  // Reject missing Z in first 4 phrases even when total letters == 80 and phrase 5 has Z
  const missingZCheck = validateSpeedrunPhrases([
    'APPLE BAKER CABIN',
    'DELTA EAGLE FUDGE',
    'HYDRO JOKER MIXER',
    'QUACK SIGHT VOWEL',
    'ZEBRA FANCY PLUME WORD',
  ]);
  assert.equal(missingZCheck.valid, false);
  assert.match(missingZCheck.reason, /First 4 phrases missing letters: Z/);

  // Reject total letters != 80 even when first 4 cover A-Z and are 15-20 letters (3-4 words)
  const wrongTotalCheck = validateSpeedrunPhrases([
    'JUMPY VEXED WALTZ',
    'QUICK BROWN FOXES',
    'GHOSTLY FANCY DRIP',
    'BRAVE STONE CLOCK',
    'DELTA WORD',
  ]);
  assert.equal(wrongTotalCheck.valid, false);
  assert.match(wrongTotalCheck.reason, /Expected 80 total letters/);

  assert.equal(validateRemoteRacePhrases([]), null);
  assert.equal(validateRemoteRacePhrases(phrases.slice(0, 4)), null);
  assert.equal(
    validateRemoteRacePhrases([
      { plain: 'CAT DOG' },
      { plain: 'BLUE SUN' },
      { plain: 'RED HAT' },
      { plain: 'GREEN FOX' },
      { plain: 'BIG OWL' },
    ]),
    null
  );
});

test('countSessionLetters counts only decoded A-Z letters (80) excluding spaces', () => {
  const sample = [
    'PINKY SIZE JOVIAL',
    'LANDSCAPE BORE VOW SIX',
    'SUNLIGHT MARQUEE OFF',
    'MAKE MOUSE SEDIMENT',
    'THOU ZERO ROB',
  ];
  assert.equal(countPhraseLetters(sample[0]), 15);
  assert.equal(sample.reduce((sum, p) => sum + p.length, 0), 91);
  assert.equal(countSessionLetters(sample), SPEEDRUN_TOTAL_LETTERS);
  assert.equal(validateSpeedrunPhrases(sample).valid, true);

  const generated = synthesizeSpeedrunPhrases();
  assert.equal(countSessionLetters(generated), SPEEDRUN_TOTAL_LETTERS);
  assert.equal(
    countSessionLetters(generated.map((item) => ({ plain: item.plain }))),
    SPEEDRUN_TOTAL_LETTERS
  );
});

test('sanitizeLeaderboardPayload enforces uid, trimmed name, time bounds, and 80-letter rule', () => {
  const valid = sanitizeLeaderboardPayload({
    uid: 'user-abc',
    playerName: '  Cipher   King  ',
    elapsedMs: 40000,
    accuracy: 98.44,
    totalLetters: SPEEDRUN_TOTAL_LETTERS,
    mode: 'room',
  });
  assert.equal(valid.uid, 'user-abc');
  assert.equal(valid.playerName, 'Cipher King');
  assert.equal(valid.elapsedMs, 40000);
  assert.equal(valid.accuracy, 98.4);
  assert.equal(valid.charsPerSec, 2);
  assert.equal(valid.totalLetters, SPEEDRUN_TOTAL_LETTERS);
  assert.equal(valid.mode, 'room');
  assert.equal(valid.isPublic, true);

  assert.throws(() => sanitizeLeaderboardPayload({ uid: '', playerName: 'Ace', elapsedMs: 10000, accuracy: 100 }));
  assert.throws(() => sanitizeLeaderboardPayload({ uid: 'u1', playerName: '   ', elapsedMs: 10000, accuracy: 100 }));
  assert.throws(() => sanitizeLeaderboardPayload({ uid: 'u1', playerName: 'Ace', elapsedMs: 50, accuracy: 100 }));
  assert.throws(() =>
    sanitizeLeaderboardPayload({ uid: 'u1', playerName: 'Ace', elapsedMs: 25000, accuracy: 100, totalLetters: 91 })
  );
  assert.throws(() =>
    sanitizeLeaderboardPayload({ uid: 'u1', playerName: 'Ace', elapsedMs: 25000, accuracy: 49.9 })
  );
  const exact50 = sanitizeLeaderboardPayload({ uid: 'u1', playerName: 'Ace', elapsedMs: 25000, accuracy: 50 });
  assert.equal(exact50.accuracy, 50);
});

test('extractGoogleFirstName extracts non-editable first name with email fallback', () => {
  assert.equal(extractGoogleFirstName({ displayName: 'Vincent Hu', email: 'vhu@example.com' }), 'Vincent');
  assert.equal(extractGoogleFirstName({ displayName: '  Alice  Marie  Smith ', email: '' }), 'Alice');
  assert.equal(extractGoogleFirstName({ displayName: '', email: 'jordan.lee@example.com' }), 'Jordan');
  assert.equal(extractGoogleFirstName({ displayName: '', email: '' }), 'Player');
});

test('computeLetterAvgMs and computeLetterHeatmapColors shade slower letters yellow -> orange -> red', () => {
  const avgMs = computeLetterAvgMs({
    A: { totalMs: 600, count: 2 },
    B: { totalMs: 320, count: 1 },
    C: { totalMs: 420, count: 1 }, // mildly slow
    D: { totalMs: 620, count: 1 }, // moderately slow
    E: { totalMs: 1200, count: 1 }, // slowest
    Z: { totalMs: -10, count: 0 }, // ignored
  });
  assert.deepEqual(avgMs, { A: 300, B: 320, C: 420, D: 620, E: 1200 });

  const heatmap = computeLetterHeatmapColors({
    A: 300,
    B: 310,
    C: 320,
    D: 305,
    E: 315,
    F: 430, // yellow range
    G: 650, // orange range
    H: 1350, // red range
  });
  assert.equal(heatmap.A.level, 'normal');
  assert.equal(heatmap.F.level, 'yellow');
  assert.equal(heatmap.G.level, 'orange');
  assert.equal(heatmap.H.level, 'red');
  assert.equal(heatmap.Z.level, 'none');
  assert.equal(heatmap.Z.avgMs, null);
});

test('sanitizeLetterAvgMs and sanitizeLeaderboardPayload validate letter timings and space-excluded speed', () => {
  assert.equal(sanitizeLetterAvgMs(null), null);
  assert.deepEqual(sanitizeLetterAvgMs({ A: 245.4, Z: 900, bad: 100, B: 0 }), { A: 245, Z: 900 });

  const withTimings = sanitizeLeaderboardPayload({
    uid: 'user-xyz',
    playerName: 'Taylor',
    elapsedMs: 10000, // 80 / 10 = 8.00 ch/s
    accuracy: 96.5,
    totalLetters: SPEEDRUN_TOTAL_LETTERS,
    mode: 'solo',
    letterAvgMs: { A: 250, Q: 880 },
  });
  assert.equal(withTimings.charsPerSec, 8);
  assert.deepEqual(withTimings.letterAvgMs, { A: 250, Q: 880 });
});

test('resolveRaceOutcome always produces a winner and loser without ties', () => {
  assert.equal(resolveRaceOutcome({ selfMs: 12000, oppMs: 12001 }), 'win');
  assert.equal(resolveRaceOutcome({ selfMs: 12002, oppMs: 12001 }), 'loss');
  assert.equal(
    resolveRaceOutcome({ selfMs: 12000, oppMs: 12000, oppFinishedFirst: true }),
    'loss'
  );
  assert.equal(
    resolveRaceOutcome({ selfMs: 12000, oppMs: 12000, selfId: 'a', oppId: 'b', oppFinishedFirst: false }),
    'win'
  );
  assert.equal(
    resolveRaceOutcome({ selfMs: 12000, oppMs: 12000, selfId: 'b', oppId: 'a', oppFinishedFirst: false }),
    'loss'
  );
});

test('Morse alphabet mapping, encoding, decoding, and word parsing work across A-Z', () => {
  assert.equal(Object.keys(MORSE_ALPHABET_MAP).length, 26);
  for (const ch of ALPHABET) {
    const code = letterToMorse(ch);
    assert.ok(code && /^[·−]{1,4}$/.test(code), `Invalid Morse code for ${ch}: ${code}`);
    assert.equal(morseToLetter(code), ch);
    assert.equal(morseToLetter(code.replace(/·/g, '.').replace(/−/g, '-')), ch);
  }
  assert.equal(letterToMorse('1'), null);
  assert.equal(morseToLetter('........'), null);

  const encoded = encodeMorse('SOS CAB');
  assert.equal(encoded, '··· −−− ···  /  −·−· ·− −···');
  assert.equal(decodeMorse(encoded), 'SOS CAB');
  assert.equal(decodeMorse('... --- ... / -.-. .- -...'), 'SOS CAB');

  const words = parseMorseWords('SOS CAB');
  assert.equal(words.length, 2);
  assert.deepEqual(
    words[0].letters.map((l) => [l.letter, l.code, l.num, l.charIndex]),
    [
      ['S', '···', '···', 0],
      ['O', '−−−', '−−−', 1],
      ['S', '···', '···', 2],
    ]
  );
  assert.deepEqual(
    words[1].letters.map((l) => [l.letter, l.code, l.charIndex]),
    [
      ['C', '−·−·', 4],
      ['A', '·−', 5],
      ['B', '−···', 6],
    ]
  );

  const next = pickNextMorseTrainingLetter({ range: 'landmarks', previousLetter: 'E', rng: () => 0 });
  assert.equal(next, 'T');
});

test('Morse training, 80-letter speedrun generation, room topic, and leaderboard collection are properly isolated', () => {
  const trainBatch = synthesizeTrainPhrases({ count: 4, wordCount: 3, difficulty: 'beginner', cipherMode: 'morse' });
  assert.equal(trainBatch.length, 4);
  for (const item of trainBatch) {
    assert.equal(decodeMorse(item.cipher), item.plain);
    assert.equal(decodeA1Z26(item.cipher), '');
  }

  const speedrunBatch = synthesizeSpeedrunPhrases(Math.random, 'morse');
  assert.equal(speedrunBatch.length, SPEEDRUN_PHRASE_COUNT);
  assert.equal(countSessionLetters(speedrunBatch), SPEEDRUN_TOTAL_LETTERS);
  assert.equal(validateSpeedrunPhrases(speedrunBatch.map((p) => p.plain)).valid, true);
  for (const phrase of speedrunBatch) {
    assert.equal(decodeMorse(phrase.cipher), phrase.plain);
  }

  const remoteValidated = validateRemoteRacePhrases(
    speedrunBatch.map((p) => ({ plain: p.plain })),
    'morse'
  );
  assert.ok(remoteValidated);
  assert.equal(remoteValidated[0].cipher, encodeMorse(speedrunBatch[0].plain));

  assert.equal(getLeaderboardCollection('a1z26'), 'leaderboard_entries');
  assert.equal(getLeaderboardCollection('morse'), 'morse_leaderboard_entries');
  assert.notEqual(getRoomTopicPrefix('a1z26'), getRoomTopicPrefix('morse'));
  assert.match(getRoomTopicPrefix('morse'), /morse/);
});

test('1v1 Expert Mode defaults off (shows beginner key, excludes leaderboard) while Solo Speedrun stays unchanged', () => {
  // 1v1 Live Race with Expert Mode disabled (new default)
  assert.equal(shouldShowRoomBeginnerKey({ raceMode: 'room', selfExpertMode: false }), true);
  assert.equal(isRoomLeaderboardEligible({ raceMode: 'room', selfExpertMode: false }), false);

  // 1v1 Live Race with Expert Mode enabled
  assert.equal(shouldShowRoomBeginnerKey({ raceMode: 'room', selfExpertMode: true }), false);
  assert.equal(isRoomLeaderboardEligible({ raceMode: 'room', selfExpertMode: true }), true);

  // Solo Speedrun is completely unaffected (never shows beginner key bar, always eligible for leaderboard)
  assert.equal(shouldShowRoomBeginnerKey({ raceMode: 'solo', selfExpertMode: false }), false);
  assert.equal(shouldShowRoomBeginnerKey({ raceMode: 'solo', selfExpertMode: true }), false);
  assert.equal(isRoomLeaderboardEligible({ raceMode: 'solo', selfExpertMode: false }), true);
  assert.equal(isRoomLeaderboardEligible({ raceMode: 'solo', selfExpertMode: true }), true);
});

test('leaderboard keeps all runs, enforces 50% accuracy, shows Top 50 by default, and renders 5-entry context window post-run', () => {
  assert.equal(MAX_LEADERBOARD_ENTRIES, 50);
  assert.equal(MIN_LEADERBOARD_ACCURACY, 50);

  // Eligibility: Solo or Expert 1v1 with >= 50% accuracy
  assert.deepEqual(
    isLeaderboardRunEligible({ raceMode: 'solo', selfExpertMode: false, accuracy: 50 }),
    { eligible: true, roomEligible: true, accuracyEligible: true }
  );
  assert.deepEqual(
    isLeaderboardRunEligible({ raceMode: 'solo', selfExpertMode: false, accuracy: 49.9 }),
    { eligible: false, roomEligible: true, accuracyEligible: false }
  );
  assert.deepEqual(
    isLeaderboardRunEligible({ raceMode: 'room', selfExpertMode: true, accuracy: 78.2 }),
    { eligible: true, roomEligible: true, accuracyEligible: true }
  );
  assert.deepEqual(
    isLeaderboardRunEligible({ raceMode: 'room', selfExpertMode: true, accuracy: 42.0 }),
    { eligible: false, roomEligible: true, accuracyEligible: false }
  );
  assert.deepEqual(
    isLeaderboardRunEligible({ raceMode: 'room', selfExpertMode: false, accuracy: 99.0 }),
    { eligible: false, roomEligible: false, accuracyEligible: true }
  );

  const entries75 = sortLeaderboardEntries(
    Array.from({ length: 75 }, (_, i) => ({
      id: `run-${75 - i}`,
      elapsedMs: 20000 + (74 - i) * 400,
      createdAt: `2026-12-07T10:00:00.000Z`,
    }))
  );

  // Default / pre-run view caps display at Top 50 while retaining full array in memory/Firestore
  const top50 = selectLeaderboardDisplayRows(entries75, { maxEntries: MAX_LEADERBOARD_ENTRIES });
  assert.equal(top50.isContextWindow, false);
  assert.equal(top50.rows.length, 50);
  assert.equal(top50.rows[0].rank, 1);
  assert.equal(top50.rows[49].rank, 50);

  // Post-run centered 5-entry window in the middle (#35 -> #33..#37)
  const midWin = selectLeaderboardDisplayRows(entries75, {
    maxEntries: MAX_LEADERBOARD_ENTRIES,
    focusEntryId: 'run-35',
  });
  assert.equal(midWin.isContextWindow, true);
  assert.equal(midWin.focusRank, 35);
  assert.deepEqual(
    midWin.rows.map((r) => [r.rank, r.entry.id]),
    [
      [33, 'run-33'],
      [34, 'run-34'],
      [35, 'run-35'],
      [36, 'run-36'],
      [37, 'run-37'],
    ]
  );

  // Post-run beyond #50 still centers with 2 above and 2 below (#58 -> #56..#60)
  const deepWin = selectLeaderboardDisplayRows(entries75, {
    maxEntries: MAX_LEADERBOARD_ENTRIES,
    focusEntryId: 'run-58',
  });
  assert.equal(deepWin.isContextWindow, true);
  assert.equal(deepWin.focusRank, 58);
  assert.deepEqual(
    deepWin.rows.map((r) => r.rank),
    [56, 57, 58, 59, 60]
  );

  // Edge clamping near top (#1, #2 -> #1..#5) and bottom (#74, #75 -> #71..#75)
  assert.deepEqual(
    selectLeaderboardDisplayRows(entries75, { focusEntryId: 'run-1' }).rows.map((r) => r.rank),
    [1, 2, 3, 4, 5]
  );
  assert.deepEqual(
    selectLeaderboardDisplayRows(entries75, { focusEntryId: 'run-2' }).rows.map((r) => r.rank),
    [1, 2, 3, 4, 5]
  );
  assert.deepEqual(
    selectLeaderboardDisplayRows(entries75, { focusEntryId: 'run-75' }).rows.map((r) => r.rank),
    [71, 72, 73, 74, 75]
  );

  // Fewer than 5 entries shows all available rows cleanly
  const smallWin = selectLeaderboardDisplayRows(entries75.slice(0, 3), { focusEntryId: 'run-2' });
  assert.equal(smallWin.isContextWindow, true);
  assert.deepEqual(
    smallWin.rows.map((r) => r.rank),
    [1, 2, 3]
  );
});

test('getModeSlideDirection computes rapid directional slide left/right between Train, Speedrun, and Leaderboard', () => {
  assert.equal(getModeSlideDirection('train', 'speedrun'), 'left');
  assert.equal(getModeSlideDirection('speedrun', 'leaderboard'), 'left');
  assert.equal(getModeSlideDirection('train', 'leaderboard'), 'left');

  assert.equal(getModeSlideDirection('leaderboard', 'speedrun'), 'right');
  assert.equal(getModeSlideDirection('speedrun', 'train'), 'right');
  assert.equal(getModeSlideDirection('leaderboard', 'train'), 'right');

  assert.equal(getModeSlideDirection('train', 'train'), null);
  assert.equal(getModeSlideDirection(undefined, 'train'), null);
});

test('buildLobbySpaceSymbols emits 1-26 for CipherDash.IO and Morse codes for CipherDash Morse drifting outward to edges', () => {
  const ioSymbols = buildLobbySpaceSymbols('a1z26', 36);
  assert.equal(ioSymbols.length, 36);
  const ioTexts = new Set(ioSymbols.map((s) => s.text));
  for (let n = 1; n <= 26; n++) {
    assert.ok(ioTexts.has(String(n)), `Expected 1v1 lobby space symbols to include ${n}`);
  }
  for (const item of ioSymbols) {
    const radial = Math.hypot(item.txVw, item.tyVh);
    assert.ok(radial >= 55 && radial <= 70, `Expected radial distance to reach edges, got ${radial}`);
    assert.ok(item.endScale > 1 && item.peakOpacity > 0.1 && item.peakOpacity <= 0.22);
  }

  const morseSymbols = buildLobbySpaceSymbols('morse', 36);
  assert.equal(morseSymbols.length, 36);
  const morseSet = new Set(Object.values(MORSE_ALPHABET_MAP));
  for (const item of morseSymbols) {
    assert.ok(morseSet.has(item.text), `Unexpected Morse space symbol: ${item.text}`);
  }
  assert.equal(new Set(morseSymbols.map((s) => s.text)).size, 26);
});

test('calculateLevelFromMs and computePlayerLevelSummary implement y = 1 + 99*(1 - x/300)^3.1518 and take highest level across .IO & Morse', () => {
  // Fresh account with no best times -> minimum level 1
  assert.equal(calculateLevelFromMs(null), 1);
  assert.equal(calculateLevelFromMs(300000), 1);
  assert.equal(calculateLevelFromMs(420000), 1);

  const emptySummary = computePlayerLevelSummary({ bestIoMs: null, bestMorseMs: null });
  assert.equal(emptySummary.highestLevel, 1);
  assert.equal(emptySummary.flooredLevel, 1);
  assert.equal(emptySummary.nextLevel, 2);
  assert.equal(emptySummary.progressFraction, 0);

  // Millisecond precision: 102.345s
  const ms = 102345;
  const expected = 1 + 99 * Math.pow(1 - 102.345 / 300, 3.1518);
  assert.ok(Math.abs(calculateLevelFromMs(ms) - expected) < 1e-12);
  assert.ok(calculateLevelFromMs(100) < 100);

  // Shared highest level across .IO and Morse
  const crossSummary = computePlayerLevelSummary({
    bestIoMs: 120000, // slower
    bestMorseMs: 65432, // faster -> higher level
  });
  assert.ok(crossSummary.morseLevel > crossSummary.ioLevel);
  assert.equal(crossSummary.highestLevel, crossSummary.morseLevel);
  assert.equal(crossSummary.flooredLevel, Math.floor(crossSummary.morseLevel));
  assert.equal(crossSummary.dominantMode, 'morse');
});

test('evaluateProfileRecordUpdate only updates fastest per-version time and detects integer level ups', () => {
  // First .IO run beats nothing -> updates bestIoMs and levels up from 1
  const firstRun = evaluateProfileRecordUpdate(
    { bestIoMs: null, bestMorseMs: null },
    { cipherMode: 'a1z26', elapsedMs: 120000 }
  );
  assert.equal(firstRun.changed, true);
  assert.equal(firstRun.isNewVersionBest, true);
  assert.equal(firstRun.prevFlooredLevel, 1);
  assert.ok(firstRun.newFlooredLevel > 1);
  assert.equal(firstRun.leveledUp, true);
  assert.equal(firstRun.summary.bestIoMs, 120000);
  assert.equal(firstRun.summary.bestMorseMs, null);

  // Slower .IO run does not change record or trigger level up
  const slowerRun = evaluateProfileRecordUpdate(
    { bestIoMs: 120000, bestMorseMs: null },
    { cipherMode: 'a1z26', elapsedMs: 140000 }
  );
  assert.equal(slowerRun.changed, false);
  assert.equal(slowerRun.isNewVersionBest, false);
  assert.equal(slowerRun.leveledUp, false);
  assert.equal(slowerRun.summary.bestIoMs, 120000);

  // Morse run faster than null updates bestMorseMs, but if slower than .IO level, overall level stays .IO's highest
  const slowerMorse = evaluateProfileRecordUpdate(
    { bestIoMs: 60000, bestMorseMs: null },
    { cipherMode: 'morse', elapsedMs: 180000 }
  );
  assert.equal(slowerMorse.changed, true);
  assert.equal(slowerMorse.isNewVersionBest, true);
  assert.equal(slowerMorse.summary.bestMorseMs, 180000);
  assert.equal(slowerMorse.summary.bestIoMs, 60000);
  assert.equal(slowerMorse.leveledUp, false);
  assert.equal(slowerMorse.newFlooredLevel, Math.floor(calculateLevelFromMs(60000)));
});

test('findUserLeaderboardRank and renderLevelCircleMarkup render fractional outer ring cleanly', () => {
  const entries = [
    { id: '1', uid: 'u1', elapsedMs: 25000 },
    { id: '2', uid: 'u2', elapsedMs: 32000 },
  ];
  assert.equal(findUserLeaderboardRank(entries, 'u2'), 2);
  assert.equal(findUserLeaderboardRank(entries, 'u99'), null);
  assert.equal(formatLeaderboardRankText(2, 32000), '#2 Global');
  assert.equal(formatLeaderboardRankText(58, 50000), '#58 Global');
  assert.equal(formatLeaderboardRankText(null, 50000), 'Unranked');
  assert.equal(formatLeaderboardRankText(null, null), '—');

  const withRing = renderLevelCircleMarkup({
    flooredLevel: 9,
    progressFraction: 0.56,
    showRing: true,
    size: 'sm',
  });
  assert.match(withRing, /class="level-ring-svg"/);
  assert.match(withRing, /rotate\(90 23 23\)/);
  assert.match(withRing, />9</);

  const withoutRing = renderLevelCircleMarkup({
    flooredLevel: 9,
    progressFraction: 0.56,
    showRing: false,
    size: 'lg',
  });
  assert.equal(/level-ring-svg/.test(withoutRing), false);
  assert.match(withoutRing, /no-ring/);
});




