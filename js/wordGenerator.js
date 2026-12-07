import {
  ALPHABET,
  SPEEDRUN_MAIN_MAX_LETTERS,
  SPEEDRUN_MAIN_MIN_LETTERS,
  SPEEDRUN_PHRASE_COUNT,
  SPEEDRUN_TOTAL_LETTERS,
  encodeA1Z26,
  getAlphabetCoverage,
  normalizePhraseText,
  validateSpeedrunPhrases,
} from './a1z26.js';
import {
  ALL_DICTIONARY_WORDS,
  DICTIONARY_SET,
  getWordsForDifficulty,
} from './dictionary.js';
import { encodeMorse } from './morse.js';

const MAIN_PHRASE_COUNT = SPEEDRUN_PHRASE_COUNT - 1;
const MAX_FIRST_FOUR_LETTERS = SPEEDRUN_TOTAL_LETTERS - 6;

const WORDS_BY_LENGTH = new Map();
for (const word of ALL_DICTIONARY_WORDS) {
  const len = word.length;
  if (!WORDS_BY_LENGTH.has(len)) WORDS_BY_LENGTH.set(len, []);
  WORDS_BY_LENGTH.get(len).push(word);
}

function makeId(prefix = 'phrase') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function encodeByMode(plain, cipherMode = 'a1z26') {
  return cipherMode === 'morse' ? encodeMorse(plain) : encodeA1Z26(plain);
}

export function buildPhraseItem(rawPlain, prefix = 'phrase', cipherMode = 'a1z26') {
  const plain = normalizePhraseText(rawPlain);
  if (!plain) return null;
  const words = plain.split(' ').filter(Boolean);
  const letterCount = plain.replace(/\s+/g, '').length;
  if (words.length === 0 || letterCount === 0) return null;
  return {
    id: makeId(prefix),
    plain,
    cipher: encodeByMode(plain, cipherMode),
    wordCount: words.length,
    letterCount,
  };
}

function isDictionaryVerifiedPhrase(plain) {
  const words = plain.split(' ').filter(Boolean);
  if (words.length === 0) return false;
  return words.every((w) => DICTIONARY_SET.has(w));
}

function pickRandom(items, rng) {
  const idx = Math.floor(rng() * items.length);
  return items[Math.min(items.length - 1, Math.max(0, idx))];
}

function shuffleArray(items, rng) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function pickDictionaryWord({
  pool,
  targetLetters = [],
  excludedWords = new Set(),
  rng = Math.random,
}) {
  const available = pool.filter((w) => !excludedWords.has(w));
  const candidates = available.length > 0 ? available : pool;

  if (targetLetters.length > 0) {
    const scored = [];
    let bestHits = 0;
    for (const word of candidates) {
      let hits = 0;
      for (const ch of targetLetters) {
        if (word.includes(ch)) hits++;
      }
      if (hits > 0) {
        scored.push({ word, hits });
        if (hits > bestHits) bestHits = hits;
      }
    }
    if (scored.length > 0) {
      const minThreshold = Math.max(1, bestHits - 1);
      const top = scored.filter((entry) => entry.hits >= minThreshold);
      return pickRandom(top, rng).word;
    }
  }

  return pickRandom(candidates, rng);
}

function buildUnrelatedPhrase(wordCount, difficulty, focusLetters, rng) {
  const pool = getWordsForDifficulty(difficulty);
  const usedInPhrase = new Set();
  const remainingFocus = [...focusLetters];
  const words = [];

  for (let i = 0; i < wordCount; i++) {
    const targets = remainingFocus.length > 0 ? remainingFocus.slice(0, 3) : [];
    const word = pickDictionaryWord({
      pool,
      targetLetters: targets,
      excludedWords: usedInPhrase,
      rng,
    });
    usedInPhrase.add(word);
    words.push(word);

    for (let j = remainingFocus.length - 1; j >= 0; j--) {
      if (word.includes(remainingFocus[j])) {
        remainingFocus.splice(j, 1);
      }
    }
  }

  return words.join(' ');
}

export function synthesizeTrainPhrases({
  count = 5,
  wordCount = 2,
  difficulty = 'beginner',
  focusLetters = [],
  rng = Math.random,
  cipherMode = 'a1z26',
} = {}) {
  const safeCount = Math.min(10, Math.max(1, Number(count) || 5));
  const safeWordCount = Math.min(6, Math.max(1, Number(wordCount) || 2));
  const cleanFocus = (focusLetters ?? [])
    .map((l) => String(l).toUpperCase().replace(/[^A-Z]/g, ''))
    .filter((l) => l.length === 1);

  const items = [];
  const seen = new Set();
  let guard = 0;

  while (items.length < safeCount && guard < 180) {
    guard++;
    const plain = buildUnrelatedPhrase(safeWordCount, difficulty, cleanFocus, rng);
    if (seen.has(plain)) continue;
    const item = buildPhraseItem(plain, 'train', cipherMode);
    if (!item || item.wordCount !== safeWordCount) continue;
    seen.add(item.plain);
    items.push(item);
  }

  return items;
}

function buildExactLengthPhrase({
  targetLen,
  wordCount,
  targetLetters = [],
  excludedWords = new Set(),
  strictBestHits = false,
  rng = Math.random,
  cipherMode = 'a1z26',
}) {
  const minSingle = 3;
  const maxSingle = wordCount === 1 ? 13 : wordCount === 2 && targetLen > 18 ? 10 : 9;
  if (targetLen < wordCount * minSingle || targetLen > wordCount * maxSingle) {
    return null;
  }

  const remaining = [...targetLetters];
  const usedInPhrase = new Set();
  const words = [];
  let currentLen = 0;

  for (let i = 0; i < wordCount; i++) {
    const slotsLeft = wordCount - 1 - i;
    const remLen = targetLen - currentLen;
    const minW = Math.max(minSingle, remLen - slotsLeft * maxSingle);
    const maxW = Math.min(maxSingle, remLen - slotsLeft * minSingle);

    let pool = [];
    for (let len = minW; len <= maxW; len++) {
      const bucket = WORDS_BY_LENGTH.get(len);
      if (!bucket) continue;
      for (const w of bucket) {
        if (!usedInPhrase.has(w) && !excludedWords.has(w)) {
          pool.push(w);
        }
      }
    }

    if (pool.length === 0) {
      for (let len = minW; len <= maxW; len++) {
        const bucket = WORDS_BY_LENGTH.get(len);
        if (!bucket) continue;
        for (const w of bucket) {
          if (!usedInPhrase.has(w)) {
            pool.push(w);
          }
        }
      }
    }

    if (pool.length === 0) return null;

    let chosen;
    if (remaining.length > 0) {
      const scored = [];
      let bestHits = 0;
      for (const word of pool) {
        let hits = 0;
        for (const ch of remaining) {
          if (word.includes(ch)) hits++;
        }
        if (hits > 0) {
          scored.push({ word, hits });
          if (hits > bestHits) bestHits = hits;
        }
      }
      if (scored.length > 0) {
        const threshold = strictBestHits ? bestHits : Math.max(1, bestHits - 1);
        const top = scored.filter((entry) => entry.hits >= threshold);
        chosen = pickRandom(top, rng).word;
      }
    }

    if (!chosen) {
      chosen = pickRandom(pool, rng);
    }

    usedInPhrase.add(chosen);
    words.push(chosen);
    currentLen += chosen.length;

    for (let j = remaining.length - 1; j >= 0; j--) {
      if (chosen.includes(remaining[j])) {
        remaining.splice(j, 1);
      }
    }
  }

  return buildPhraseItem(words.join(' '), 'sr', cipherMode);
}

function getPhraseSum(phrases) {
  return phrases.reduce((sum, p) => sum + p.letterCount, 0);
}

function getAllWordsSet(phrases, ignoreIdx = -1) {
  const words = new Set();
  for (let i = 0; i < phrases.length; i++) {
    if (i === ignoreIdx) continue;
    for (const w of phrases[i].plain.split(' ')) {
      words.add(w);
    }
  }
  return words;
}

export function repairOrSynthesizeSpeedrunPhrases(seedPhrases = [], rng = Math.random, cipherMode = 'a1z26') {
  const firstFour = [];
  const seen = new Set();

  for (const item of seedPhrases) {
    const plain = normalizePhraseText(item?.plain);
    const words = plain ? plain.split(' ') : [];
    const letterCount = plain.replace(/\s+/g, '').length;
    if (words.length < 3 || words.length > 4) continue;
    if (letterCount < SPEEDRUN_MAIN_MIN_LETTERS || letterCount > SPEEDRUN_MAIN_MAX_LETTERS) continue;
    if (!isDictionaryVerifiedPhrase(plain)) continue;
    if (new Set(words).size !== words.length) continue;
    if (seen.has(plain)) continue;

    const slotsAfter = MAIN_PHRASE_COUNT - 1 - firstFour.length;
    const sumAfter = getPhraseSum(firstFour) + letterCount;
    if (sumAfter + slotsAfter * SPEEDRUN_MAIN_MIN_LETTERS > MAX_FIRST_FOUR_LETTERS) continue;

    seen.add(plain);
    firstFour.push({
      id: item.id ?? makeId('sr'),
      plain,
      cipher: encodeByMode(plain, cipherMode),
      wordCount: words.length,
      letterCount,
    });
    if (firstFour.length === MAIN_PHRASE_COUNT) break;
  }
  const seedCount = firstFour.length;

  let guard = 0;
  while (firstFour.length < MAIN_PHRASE_COUNT && guard < 180) {
    guard++;
    const slotsAfter = MAIN_PHRASE_COUNT - 1 - firstFour.length;
    const sumSoFar = getPhraseSum(firstFour);
    const minLen = SPEEDRUN_MAIN_MIN_LETTERS;
    const maxLen = Math.min(
      SPEEDRUN_MAIN_MAX_LETTERS,
      MAX_FIRST_FOUR_LETTERS - sumSoFar - slotsAfter * SPEEDRUN_MAIN_MIN_LETTERS
    );
    const targetLen = minLen + Math.floor(rng() * (maxLen - minLen + 1));
    const coverage = getAlphabetCoverage(firstFour.map((p) => p.plain));
    const wordCount = coverage.missing.length >= 6 && rng() < 0.7 ? 4 : rng() < 0.55 ? 4 : 3;

    const candidate = buildExactLengthPhrase({
      targetLen,
      wordCount,
      targetLetters: coverage.missing,
      excludedWords: getAllWordsSet(firstFour),
      rng,
      cipherMode,
    });
    if (!candidate || seen.has(candidate.plain)) continue;
    seen.add(candidate.plain);
    firstFour.push(candidate);
  }

  let coverage = getAlphabetCoverage(firstFour.map((p) => p.plain));
  let swapGuard = 0;
  while (!coverage.isComplete && swapGuard < 160) {
    swapGuard++;

    const slotOrder = firstFour
      .map((_, idx) => {
        const without = firstFour.filter((__, j) => j !== idx).map((p) => p.plain);
        const needed = getAlphabetCoverage(without).missing;
        return { idx, needed };
      })
      .sort(
        (a, b) =>
          (a.idx < seedCount ? 1 : 0) - (b.idx < seedCount ? 1 : 0) ||
          a.needed.length - b.needed.length
      );

    let improved = false;
    for (const slot of slotOrder) {
      const otherSum = getPhraseSum(firstFour) - firstFour[slot.idx].letterCount;
      const maxLen = Math.min(SPEEDRUN_MAIN_MAX_LETTERS, MAX_FIRST_FOUR_LETTERS - otherSum);
      if (maxLen < SPEEDRUN_MAIN_MIN_LETTERS) continue;
      const targetLen =
        SPEEDRUN_MAIN_MIN_LETTERS +
        Math.floor(rng() * (maxLen - SPEEDRUN_MAIN_MIN_LETTERS + 1));

      const candidate = buildExactLengthPhrase({
        targetLen,
        wordCount: 4,
        targetLetters: slot.needed,
        excludedWords: getAllWordsSet(firstFour, slot.idx),
        strictBestHits: true,
        rng,
        cipherMode,
      });
      if (!candidate || seen.has(candidate.plain)) continue;

      const nextList = firstFour.map((p, idx) => (idx === slot.idx ? candidate.plain : p.plain));
      if (getAlphabetCoverage(nextList).coveredCount > coverage.coveredCount) {
        seen.delete(firstFour[slot.idx].plain);
        seen.add(candidate.plain);
        firstFour[slot.idx] = candidate;
        coverage = getAlphabetCoverage(firstFour.map((p) => p.plain));
        improved = true;
        break;
      }
    }

    if (!improved) {
      const missingNow = coverage.missing;
      let fixed = false;
      for (const ch of missingNow) {
        for (const slot of slotOrder) {
          const otherSum = getPhraseSum(firstFour) - firstFour[slot.idx].letterCount;
          const maxLen = Math.min(SPEEDRUN_MAIN_MAX_LETTERS, MAX_FIRST_FOUR_LETTERS - otherSum);
          if (maxLen < SPEEDRUN_MAIN_MIN_LETTERS) continue;

          const wordsWithCh = ALL_DICTIONARY_WORDS.filter((w) => w.includes(ch) && w.length <= 9);
          if (wordsWithCh.length === 0) continue;

          for (let attempt = 0; attempt < 16; attempt++) {
            const anchorWord = pickRandom(wordsWithCh, rng);
            const wc = rng() < 0.7 ? 4 : 3;
            const targetLen =
              SPEEDRUN_MAIN_MIN_LETTERS +
              Math.floor(rng() * (maxLen - SPEEDRUN_MAIN_MIN_LETTERS + 1));
            const remLen = targetLen - anchorWord.length;
            const restCount = wc - 1;
            if (remLen < restCount * 3 || remLen > restCount * 9) continue;

            const excluded = getAllWordsSet(firstFour, slot.idx);
            excluded.add(anchorWord);
            const rest = buildExactLengthPhrase({
              targetLen: remLen,
              wordCount: restCount,
              targetLetters: slot.needed.filter((l) => !anchorWord.includes(l)),
              excludedWords: excluded,
              strictBestHits: true,
              rng,
            });
            if (!rest) continue;

            const combinedWords = shuffleArray([anchorWord, ...rest.plain.split(' ')], rng);
            const combined = buildPhraseItem(combinedWords.join(' '), 'sr', cipherMode);
            if (!combined || seen.has(combined.plain)) continue;

            const nextList = firstFour.map((p, idx) =>
              idx === slot.idx ? combined.plain : p.plain
            );
            if (getAlphabetCoverage(nextList).coveredCount > coverage.coveredCount) {
              seen.delete(firstFour[slot.idx].plain);
              seen.add(combined.plain);
              firstFour[slot.idx] = combined;
              coverage = getAlphabetCoverage(firstFour.map((p) => p.plain));
              fixed = true;
              break;
            }
          }
          if (fixed) break;
        }
        if (fixed) break;
      }
      if (!fixed) break;
    }
  }

  const orderedFirstFour = shuffleArray(firstFour, rng);
  const sumFirstFour = getPhraseSum(orderedFirstFour);
  const remainingLetters = SPEEDRUN_TOTAL_LETTERS - sumFirstFour;
  const finalWordCount =
    remainingLetters >= 12 ? (rng() < 0.5 ? 3 : 4) : remainingLetters >= 9 ? 3 : remainingLetters >= 6 ? 2 : 1;

  let finalPhrase = buildExactLengthPhrase({
    targetLen: remainingLetters,
    wordCount: finalWordCount,
    excludedWords: getAllWordsSet(orderedFirstFour),
    rng,
    cipherMode,
  });

  if (!finalPhrase) {
    finalPhrase = buildExactLengthPhrase({
      targetLen: remainingLetters,
      wordCount: Math.max(1, Math.min(4, Math.floor(remainingLetters / 4))),
      excludedWords: new Set(),
      rng,
      cipherMode,
    });
  }

  return [...orderedFirstFour, finalPhrase];
}

export function synthesizeSpeedrunPhrases(rng = Math.random, cipherMode = 'a1z26') {
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = repairOrSynthesizeSpeedrunPhrases([], rng, cipherMode);
    if (validateSpeedrunPhrases(candidate.map((p) => p.plain)).valid) {
      return candidate;
    }
  }
  return repairOrSynthesizeSpeedrunPhrases([], rng, cipherMode);
}

export async function generateTrainBatch({
  count = 5,
  wordCount = 2,
  difficulty = 'beginner',
  focusLetters = [],
  cipherMode = 'a1z26',
} = {}) {
  const safeCount = Math.min(10, Math.max(1, Number(count) || 5));
  const safeWordCount = Math.min(6, Math.max(1, Number(wordCount) || 2));
  const cleanFocus = (focusLetters ?? [])
    .map((l) => String(l).toUpperCase().replace(/[^A-Z]/g, ''))
    .filter((l) => l.length === 1)
    .slice(0, 8);

  return {
    phrases: synthesizeTrainPhrases({
      count: safeCount,
      wordCount: safeWordCount,
      difficulty,
      focusLetters: cleanFocus,
      cipherMode,
    }),
    model: 'dictionary',
  };
}

export async function generateSpeedrunSession({ cipherMode = 'a1z26' } = {}) {
  let selected = synthesizeSpeedrunPhrases(Math.random, cipherMode);

  const finalValidation = validateSpeedrunPhrases(selected.map((p) => p.plain));
  if (!finalValidation.valid) {
    selected = synthesizeSpeedrunPhrases(Math.random, cipherMode);
  }

  const finalCoverage = getAlphabetCoverage(selected.map((p) => p.plain));
  const totalLetters = selected.reduce((sum, p) => sum + p.letterCount, 0);

  return {
    runId: makeId('run'),
    phrases: selected,
    coveredLetters: finalCoverage.covered,
    totalLetters,
    model: 'dictionary',
  };
}
