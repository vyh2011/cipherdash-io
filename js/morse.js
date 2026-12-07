import { ALPHABET, normalizePhraseText } from './a1z26.js';

export const MORSE_ALPHABET_MAP = Object.freeze({
  A: '·−',
  B: '−···',
  C: '−·−·',
  D: '−··',
  E: '·',
  F: '··−·',
  G: '−−·',
  H: '····',
  I: '··',
  J: '·−−−',
  K: '−·−',
  L: '·−··',
  M: '−−',
  N: '−·',
  O: '−−−',
  P: '·−−·',
  Q: '−−·−',
  R: '·−·',
  S: '···',
  T: '−',
  U: '··−',
  V: '···−',
  W: '·−−',
  X: '−··−',
  Y: '−·−−',
  Z: '−−··',
});

export const MORSE_REVERSE_MAP = Object.freeze(
  Object.fromEntries(Object.entries(MORSE_ALPHABET_MAP).map(([letter, code]) => [code, letter]))
);

export const MORSE_LANDMARKS = Object.freeze(['E', 'T', 'A', 'N', 'M', 'S', 'O']);

export function normalizeMorseToken(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/\./g, '·')
    .replace(/[-–—]/g, '−')
    .replace(/[^·−]/g, '');
}

export function letterToMorse(char) {
  if (typeof char !== 'string') return null;
  const upper = char.toUpperCase();
  if (upper.length !== 1) return null;
  return MORSE_ALPHABET_MAP[upper] ?? null;
}

export function morseToLetter(code) {
  const normalized = normalizeMorseToken(code);
  if (!normalized) return null;
  return MORSE_REVERSE_MAP[normalized] ?? null;
}

export function encodeMorse(phrase) {
  const normalized = normalizePhraseText(phrase);
  if (!normalized) return '';
  return normalized
    .split(' ')
    .map((word) =>
      word
        .split('')
        .map((ch) => letterToMorse(ch) ?? '')
        .filter(Boolean)
        .join(' ')
    )
    .join('  /  ');
}

export function decodeMorse(cipher) {
  const trimmed = String(cipher ?? '').trim();
  if (!trimmed) return '';
  return trimmed
    .split('/')
    .map((wordChunk) =>
      wordChunk
        .trim()
        .split(/\s+/)
        .map((part) => morseToLetter(part) ?? '')
        .join('')
    )
    .filter(Boolean)
    .join(' ');
}

export function parseMorseWords(phraseOrCipher, isCipher = false) {
  const plain = isCipher ? decodeMorse(phraseOrCipher) : normalizePhraseText(phraseOrCipher);
  if (!plain) return [];
  let charIndex = 0;
  return plain.split(' ').map((word, wordIndex) => {
    const letters = word.split('').map((letter) => {
      const code = letterToMorse(letter) ?? '·';
      const token = {
        type: 'letter',
        num: code,
        code,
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
      cipherText: letters.map((l) => l.code).join(' '),
      plainText: word,
    };
  });
}

export function pickNextMorseTrainingLetter(options = {}) {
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
      pool = [...MORSE_LANDMARKS];
      break;
    case 'weakest':
      pool =
        options.weakLetters && options.weakLetters.length > 0
          ? options.weakLetters.filter((l) => letterToMorse(l) !== null)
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
  return pool[index] ?? 'E';
}
