export const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

export const SPEEDRUN_PHRASE_COUNT = 5;
export const SPEEDRUN_TOTAL_LETTERS = 80;
export const SPEEDRUN_MAIN_MIN_LETTERS = 15;
export const SPEEDRUN_MAIN_MAX_LETTERS = 20;

export function letterToNumber(char) {
  if (typeof char !== 'string') return null;
  const upper = char.toUpperCase();
  if (upper.length !== 1) return null;
  const code = upper.charCodeAt(0);
  if (code < 65 || code > 90) return null;
  return code - 64;
}

export function numberToLetter(num) {
  if (!Number.isInteger(num) || num < 1 || num > 26) return null;
  return String.fromCharCode(64 + num);
}

export function normalizePhraseText(raw) {
  return String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function encodeA1Z26(phrase) {
  const normalized = normalizePhraseText(phrase);
  if (!normalized) return '';
  return normalized
    .split(' ')
    .map((word) =>
      word
        .split('')
        .map((ch) => String(letterToNumber(ch)))
        .join(' - ')
    )
    .join('  /  ');
}

export function decodeA1Z26(cipher) {
  const trimmed = String(cipher ?? '').trim();
  if (!trimmed) return '';
  return trimmed
    .split('/')
    .map((wordChunk) =>
      wordChunk
        .split('-')
        .map((part) => {
          const parsed = Number.parseInt(part.trim(), 10);
          return numberToLetter(parsed) ?? '';
        })
        .join('')
    )
    .filter(Boolean)
    .join(' ');
}

export function parseCipherWords(phraseOrCipher, isCipher = false) {
  const plain = isCipher ? decodeA1Z26(phraseOrCipher) : normalizePhraseText(phraseOrCipher);
  if (!plain) return [];
  let charIndex = 0;
  return plain.split(' ').map((word, wordIndex) => {
    const letters = word.split('').map((letter) => {
      const token = {
        type: 'letter',
        num: letterToNumber(letter) ?? 1,
        letter,
        wordIndex,
        charIndex,
      };
      charIndex += 1;
      return token;
    });
    charIndex += 1;
    return {
      wordIndex,
      letters,
      cipherText: letters.map((l) => l.num).join(' - '),
      plainText: word,
    };
  });
}

export function sanitizeAnswerInput(raw) {
  return String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z ]/g, '')
    .replace(/ {2,}/g, ' ')
    .replace(/^ /, '');
}

export function evaluateAnswerProgress(targetPlain, rawInput) {
  const target = normalizePhraseText(targetPlain);
  const normalizedInput = sanitizeAnswerInput(rawInput);

  let mismatchIndex = null;
  const compareLen = Math.min(normalizedInput.length, target.length);
  for (let i = 0; i < compareLen; i++) {
    if (normalizedInput[i] !== target[i]) {
      mismatchIndex = i;
      break;
    }
  }
  if (mismatchIndex === null && normalizedInput.length > target.length) {
    mismatchIndex = target.length;
  }

  const matchedChars = mismatchIndex === null ? normalizedInput.length : mismatchIndex;
  const isExactMatch = normalizedInput === target && target.length > 0;
  const nextExpectedChar =
    mismatchIndex === null && matchedChars < target.length ? target[matchedChars] : null;

  return {
    normalizedInput,
    target,
    isExactMatch,
    hasMismatch: mismatchIndex !== null,
    mismatchIndex,
    matchedChars,
    nextExpectedChar,
  };
}

export function applyDecodedKeyPress(currentInput, key, targetPlain) {
  if (key === 'Backspace') {
    return currentInput.slice(0, -1);
  }

  const target = normalizePhraseText(targetPlain);
  if (!target) return currentInput;

  if (key === ' ') {
    if (currentInput.length === 0) return currentInput;
    if (currentInput.endsWith(' ')) return currentInput;
    if (currentInput.length >= target.length) return currentInput;
    return currentInput + ' ';
  }

  if (/^[a-zA-Z]$/.test(key)) {
    if (currentInput.length >= target.length) return currentInput;
    return currentInput + key.toUpperCase();
  }

  return currentInput;
}

export function evaluateArcadeKeystroke(targetPlain, matchedInput, key, options = {}) {
  const target = normalizePhraseText(targetPlain);
  if (!target) {
    return {
      accepted: false,
      nextMatchedInput: matchedInput,
      expectedChar: null,
      attemptedKey: key,
      rejectedAtCharIndex: null,
      isExactMatch: false,
      reason: 'ignored',
    };
  }

  if (key === 'Backspace') {
    return {
      accepted: false,
      nextMatchedInput: matchedInput,
      expectedChar: target[matchedInput.length] ?? null,
      attemptedKey: key,
      rejectedAtCharIndex: null,
      isExactMatch: false,
      reason: 'ignored',
    };
  }

  const pos = matchedInput.length;
  if (pos >= target.length) {
    return {
      accepted: false,
      nextMatchedInput: matchedInput,
      expectedChar: null,
      attemptedKey: key,
      rejectedAtCharIndex: null,
      isExactMatch: matchedInput === target,
      reason: 'ignored',
    };
  }

  const isLetter = /^[a-zA-Z]$/.test(key);
  const isSpace = key === ' ';
  if (!isLetter && !isSpace) {
    return {
      accepted: false,
      nextMatchedInput: matchedInput,
      expectedChar: target[pos] ?? null,
      attemptedKey: key,
      rejectedAtCharIndex: null,
      isExactMatch: false,
      reason: 'ignored',
    };
  }

  const pressed = isSpace ? ' ' : key.toUpperCase();
  const expected = target[pos];

  if (expected === ' ') {
    if (pressed === ' ') {
      const next = matchedInput + ' ';
      return {
        accepted: true,
        nextMatchedInput: next,
        expectedChar: expected,
        attemptedKey: pressed,
        rejectedAtCharIndex: null,
        isExactMatch: next === target,
      };
    }

    if (options.autoSkipSpace && pos + 1 < target.length) {
      const nextWordChar = target[pos + 1];
      if (pressed === nextWordChar) {
        const next = matchedInput + ' ' + pressed;
        return {
          accepted: true,
          nextMatchedInput: next,
          expectedChar: nextWordChar,
          attemptedKey: pressed,
          rejectedAtCharIndex: null,
          isExactMatch: next === target,
        };
      }
      return {
        accepted: false,
        nextMatchedInput: matchedInput,
        expectedChar: nextWordChar,
        attemptedKey: pressed,
        rejectedAtCharIndex: pos + 1,
        isExactMatch: false,
        reason: 'wrong_letter',
      };
    }

    return {
      accepted: false,
      nextMatchedInput: matchedInput,
      expectedChar: ' ',
      attemptedKey: pressed,
      rejectedAtCharIndex: pos + 1,
      isExactMatch: false,
      reason: 'need_space',
    };
  }

  if (pressed === expected) {
    const next = matchedInput + pressed;
    return {
      accepted: true,
      nextMatchedInput: next,
      expectedChar: expected,
      attemptedKey: pressed,
      rejectedAtCharIndex: null,
      isExactMatch: next === target,
    };
  }

  return {
    accepted: false,
    nextMatchedInput: matchedInput,
    expectedChar: expected,
    attemptedKey: pressed,
    rejectedAtCharIndex: pos,
    isExactMatch: false,
    reason: 'wrong_letter',
  };
}

export function getAlphabetCoverage(phrases) {
  const seen = new Set();
  for (const phrase of phrases) {
    const normalized = normalizePhraseText(phrase);
    for (const ch of normalized) {
      if (ch >= 'A' && ch <= 'Z') {
        seen.add(ch);
      }
    }
  }
  const covered = ALPHABET.filter((ch) => seen.has(ch));
  const missing = ALPHABET.filter((ch) => !seen.has(ch));
  return {
    coveredCount: covered.length,
    covered,
    missing,
    isComplete: missing.length === 0,
  };
}

export function countPhraseLetters(phrase) {
  const normalized = normalizePhraseText(phrase);
  return normalized ? normalized.replace(/\s+/g, '').length : 0;
}

export function countSessionLetters(phrases) {
  if (!Array.isArray(phrases)) return 0;
  return phrases.reduce(
    (sum, item) =>
      sum +
      (typeof item === 'string'
        ? countPhraseLetters(item)
        : Number.isFinite(item?.letterCount)
          ? item.letterCount
          : countPhraseLetters(item?.plain)),
    0
  );
}

export function validateSpeedrunPhrases(phrases) {
  if (!Array.isArray(phrases) || phrases.length !== SPEEDRUN_PHRASE_COUNT) {
    return {
      valid: false,
      reason: `Expected ${SPEEDRUN_PHRASE_COUNT} phrases, received ${Array.isArray(phrases) ? phrases.length : 0}.`,
      missingLetters: getAlphabetCoverage(Array.isArray(phrases) ? phrases : []).missing,
    };
  }

  let totalLetters = 0;
  for (let i = 0; i < phrases.length; i++) {
    const normalized = normalizePhraseText(phrases[i]);
    const words = normalized ? normalized.split(' ') : [];
    const letterCount = normalized.replace(/\s+/g, '').length;
    totalLetters += letterCount;

    if (i < SPEEDRUN_PHRASE_COUNT - 1) {
      if (words.length < 3 || words.length > 4) {
        return {
          valid: false,
          reason: `Phrase ${i + 1} must be 3–4 words long (got ${words.length}).`,
          missingLetters: getAlphabetCoverage(phrases.slice(0, 4)).missing,
        };
      }
      if (letterCount < SPEEDRUN_MAIN_MIN_LETTERS || letterCount > SPEEDRUN_MAIN_MAX_LETTERS) {
        return {
          valid: false,
          reason: `Phrase ${i + 1} must be ${SPEEDRUN_MAIN_MIN_LETTERS}–${SPEEDRUN_MAIN_MAX_LETTERS} letters long (got ${letterCount}).`,
          missingLetters: getAlphabetCoverage(phrases.slice(0, 4)).missing,
        };
      }
    } else if (words.length < 1 || words.length > 4 || letterCount === 0) {
      return {
        valid: false,
        reason: `Final phrase must contain 1–4 words (got ${words.length}).`,
        missingLetters: getAlphabetCoverage(phrases.slice(0, 4)).missing,
      };
    }
  }

  const firstFourCoverage = getAlphabetCoverage(phrases.slice(0, SPEEDRUN_PHRASE_COUNT - 1));
  if (!firstFourCoverage.isComplete) {
    return {
      valid: false,
      reason: `First 4 phrases missing letters: ${firstFourCoverage.missing.join(', ')}`,
      missingLetters: firstFourCoverage.missing,
    };
  }

  if (totalLetters !== SPEEDRUN_TOTAL_LETTERS) {
    return {
      valid: false,
      reason: `Expected ${SPEEDRUN_TOTAL_LETTERS} total letters across all 5 phrases (got ${totalLetters}).`,
      missingLetters: [],
    };
  }

  return { valid: true, missingLetters: [] };
}

export function formatStopwatch(elapsedMs) {
  const clamped = Math.max(0, Math.floor(elapsedMs));
  const totalCentiseconds = Math.floor(clamped / 10);
  const centiseconds = totalCentiseconds % 100;
  const totalSeconds = Math.floor(totalCentiseconds / 100);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60);

  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  const cc = String(centiseconds).padStart(2, '0');
  return `${mm}:${ss}.${cc}`;
}

export function pickNextTrainingLetter(options = {}) {
  const rng = options.rng ?? Math.random;
  let pool;

  switch (options.range) {
    case '1-13':
      pool = ALPHABET.slice(0, 13);
      break;
    case '14-26':
      pool = ALPHABET.slice(13, 26);
      break;
    case 'landmarks':
      pool = ['A', 'E', 'J', 'M', 'O', 'T', 'Z'];
      break;
    case 'weakest':
      pool =
        options.weakLetters && options.weakLetters.length > 0
          ? options.weakLetters.filter((l) => letterToNumber(l) !== null)
          : [...ALPHABET];
      break;
    case 'all':
    default:
      pool = [...ALPHABET];
      break;
  }

  if (pool.length > 1 && options.previousLetter) {
    const filtered = pool.filter((ch) => ch !== options.previousLetter);
    if (filtered.length > 0) pool = filtered;
  }

  const index = Math.floor(rng() * pool.length);
  return pool[index] ?? 'A';
}

export function computeLetterAvgMs(letterTimings) {
  if (!letterTimings || typeof letterTimings !== 'object') return {};
  const averages = {};
  for (const letter of ALPHABET) {
    const entry = letterTimings[letter];
    const count = Number(entry?.count);
    const totalMs = Number(entry?.totalMs);
    if (Number.isFinite(count) && count > 0 && Number.isFinite(totalMs) && totalMs > 0) {
      averages[letter] = Math.max(1, Math.min(60000, Math.round(totalMs / count)));
    }
  }
  return averages;
}

function lerpChannel(a, b, t) {
  return Math.round(a + (b - a) * t);
}

function mixRgb(c1, c2, t) {
  const clamped = Math.max(0, Math.min(1, t));
  const r = lerpChannel(c1[0], c2[0], clamped);
  const g = lerpChannel(c1[1], c2[1], clamped);
  const b = lerpChannel(c1[2], c2[2], clamped);
  return `rgb(${r}, ${g}, ${b})`;
}

export function computeLetterHeatmapColors(letterAvgMs) {
  const result = {};
  const values = ALPHABET.map((l) => Number(letterAvgMs?.[l])).filter(
    (v) => Number.isFinite(v) && v > 0
  );
  if (values.length === 0) {
    for (const letter of ALPHABET) {
      result[letter] = {
        avgMs: null,
        level: 'none',
        severity: 0,
        bg: '#F8FAFC',
        border: '#DBEAFE',
        text: '#0B2545',
        subText: '#3B5978',
      };
    }
    return result;
  }

  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const maxVal = sorted[sorted.length - 1];

  // Yellow -> Orange -> Red palette stops with crisp readable dark ink contrast
  const YELLOW_BG = [254, 240, 138]; // #FEF08A
  const ORANGE_BG = [253, 186, 116]; // #FDBA74
  const RED_BG = [252, 165, 165]; // #FCA5A5

  const YELLOW_BORDER = [234, 179, 8]; // #EAB308
  const ORANGE_BORDER = [234, 88, 12]; // #EA580C
  const RED_BORDER = [220, 38, 38]; // #DC2626

  const YELLOW_TEXT = [113, 63, 18]; // #713F12
  const ORANGE_TEXT = [124, 45, 18]; // #7C2D12
  const RED_TEXT = [127, 29, 29]; // #7F1D1D

  for (const letter of ALPHABET) {
    const raw = Number(letterAvgMs?.[letter]);
    if (!Number.isFinite(raw) || raw <= 0) {
      result[letter] = {
        avgMs: null,
        level: 'none',
        severity: 0,
        bg: '#F8FAFC',
        border: '#DBEAFE',
        text: '#0B2545',
        subText: '#3B5978',
      };
      continue;
    }

    const avgMs = Math.round(raw);
    const deltaMs = avgMs - median;
    const ratio = median > 0 ? avgMs / median : 1;
    const spread = Math.max(maxVal - median, 1);

    // Only highlight letters that are genuinely slower than the player's median pace
    if (ratio <= 1.08 || deltaMs <= 45) {
      result[letter] = {
        avgMs,
        level: 'normal',
        severity: 0,
        bg: '#F0F7FF',
        border: '#BFDBFE',
        text: '#0B2545',
        subText: '#3B5978',
      };
      continue;
    }

    const ratioScore = (ratio - 1.08) / 1.1;
    const spreadScore = deltaMs / Math.max(spread, 220);
    const severity = Math.max(0.06, Math.min(1, ratioScore * 0.65 + spreadScore * 0.35));

    let bg;
    let border;
    let text;
    let level;
    if (severity < 0.45) {
      const localT = severity / 0.45;
      bg = mixRgb(YELLOW_BG, ORANGE_BG, localT * 0.45);
      border = mixRgb(YELLOW_BORDER, ORANGE_BORDER, localT * 0.45);
      text = mixRgb(YELLOW_TEXT, ORANGE_TEXT, localT * 0.45);
      level = 'yellow';
    } else if (severity < 0.75) {
      const localT = (severity - 0.45) / 0.3;
      bg = mixRgb(ORANGE_BG, RED_BG, localT * 0.35);
      border = mixRgb(ORANGE_BORDER, RED_BORDER, localT * 0.35);
      text = mixRgb(ORANGE_TEXT, RED_TEXT, localT * 0.35);
      level = 'orange';
    } else {
      const localT = (severity - 0.75) / 0.25;
      bg = mixRgb([253, 172, 140], RED_BG, localT);
      border = mixRgb(ORANGE_BORDER, RED_BORDER, 0.5 + localT * 0.5);
      text = RED_TEXT ? mixRgb(ORANGE_TEXT, RED_TEXT, 0.5 + localT * 0.5) : 'rgb(127, 29, 29)';
      level = 'red';
    }

    result[letter] = {
      avgMs,
      level,
      severity: Math.round(severity * 1000) / 1000,
      bg,
      border,
      text,
      subText: text,
    };
  }

  return result;
}

export function resolveRaceOutcome({
  selfMs,
  oppMs,
  selfId = '',
  oppId = '',
  oppFinishedFirst = false,
}) {
  const cleanSelf = Number(selfMs);
  const cleanOpp = Number(oppMs);
  if (!Number.isFinite(cleanOpp)) return 'win';
  if (!Number.isFinite(cleanSelf)) return 'loss';

  if (cleanSelf < cleanOpp) return 'win';
  if (cleanSelf > cleanOpp) return 'loss';

  // Exact same millisecond: whoever finished first wins; fallback deterministic ID check (never tie)
  if (oppFinishedFirst) return 'loss';
  if (selfId && oppId && selfId !== oppId) {
    return selfId < oppId ? 'win' : 'loss';
  }
  return 'win';
}
