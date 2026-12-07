import { ALPHABET } from './a1z26.js';
import { ICONS } from './icons.js';
import { MORSE_LANDMARKS, letterToMorse } from './morse.js';

const VOWELS = new Set(['A', 'E', 'I', 'O', 'U']);
const LANDMARK_LETTERS = new Set(['A', 'E', 'J', 'M', 'O', 'T', 'Z']);
const MORSE_LANDMARK_SET = new Set(MORSE_LANDMARKS);
const SPARK_COLORS = ['is-emerald', 'is-sky', 'is-blue', 'is-amber'];

export function spawnSparkBurst(hostEl, count = 10) {
  if (!hostEl || typeof document === 'undefined') return;
  hostEl.classList.add('burst-anchor');
  const layer = document.createElement('div');
  layer.className = 'board-burst-layer';
  layer.setAttribute('aria-hidden', 'true');

  const safeCount = Math.max(1, Math.min(10, count));
  for (let i = 0; i < safeCount; i++) {
    const spark = document.createElement('span');
    const colorClass = SPARK_COLORS[i % SPARK_COLORS.length];
    spark.className = `board-spark spark-${i} ${colorClass}`;
    layer.appendChild(spark);
  }

  hostEl.appendChild(layer);
  window.setTimeout(() => {
    layer.remove();
  }, 540);
}

function attachAntiCopyGuards(el) {
  el.setAttribute('draggable', 'false');
  const prevent = (e) => e.preventDefault();
  el.addEventListener('copy', prevent);
  el.addEventListener('cut', prevent);
  el.addEventListener('dragstart', prevent);
  el.addEventListener('contextmenu', prevent);
}

/**
 * Surgical DOM controller for CipherUnderlineBoard so matched letters animate once
 * and never re-trigger drop animations on subsequent keystrokes.
 */
export function createUnderlineBoard(container, config = {}) {
  const {
    size = 'compact',
    testId = '',
    numberTestId = '',
    cipherMode = 'a1z26',
  } = config;

  const isSingle = size === 'single';
  const isArena = size === 'arena';
  const isLarge = size === 'large' || isArena;
  const isMorse = cipherMode === 'morse';
  const sizeClass = `size-${size}`;
  const modeClass = isMorse ? ' is-morse' : '';

  const frame = document.createElement('div');
  frame.className = `cipher-unselectable cipher-board-frame ${sizeClass}${modeClass}`;
  attachAntiCopyGuards(frame);

  const wordsRoot = document.createElement('div');
  wordsRoot.className = `cipher-unselectable cipher-board-words ${sizeClass}${modeClass}`;
  if (testId) wordsRoot.dataset.testid = testId;
  frame.appendChild(wordsRoot);

  container.innerHTML = '';
  container.appendChild(frame);

  let slotRecords = [];
  let spaceRecords = [];
  let currentWordsKey = '';
  let lastCelebratedKey = '';

  function setWords(parsedWords, state) {
    const wordsKey = parsedWords.map((w) => w.plainText).join(' ');
    if (wordsKey === currentWordsKey && slotRecords.length > 0) {
      update(state);
      return;
    }

    currentWordsKey = wordsKey;
    lastCelebratedKey = '';
    wordsRoot.innerHTML = '';
    slotRecords = [];
    spaceRecords = [];
    frame.classList.remove('is-board-solved');

    wordsRoot.classList.remove('animate-board-enter');
    void wordsRoot.offsetWidth;
    wordsRoot.classList.add('animate-board-enter');

    parsedWords.forEach((word, wIdx) => {
      const wordGroup = document.createElement('div');
      wordGroup.className = 'cipher-word-group';

      if (wIdx > 0) {
        const prevWord = parsedWords[wIdx - 1];
        const prevLast = prevWord.letters[prevWord.letters.length - 1]?.charIndex ?? -1;
        const spaceCharIndex = prevLast + 1;

        const spaceGap = document.createElement('div');
        spaceGap.setAttribute('aria-hidden', 'true');
        spaceGap.className = `cipher-space-gap ${isLarge ? 'is-large' : ''}`;

        const markerBox = document.createElement('div');
        markerBox.className = `cipher-space-marker-box cipher-letter-box ${sizeClass}`;
        const symbolSpan = document.createElement('span');
        symbolSpan.className = 'cipher-space-symbol hidden';
        symbolSpan.textContent = '⎵';
        markerBox.appendChild(symbolSpan);

        const spaceBar = document.createElement('div');
        spaceBar.className = 'cipher-space-bar hidden';

        spaceGap.appendChild(markerBox);
        spaceGap.appendChild(spaceBar);
        wordGroup.appendChild(spaceGap);

        spaceRecords.push({ spaceCharIndex, symbolSpan, spaceBar });
      }

      const lettersWrap = document.createElement('div');
      lettersWrap.className = `cipher-word-letters ${isArena ? 'is-arena' : isLarge ? 'is-large' : ''}`;

      word.letters.forEach((tok) => {
        const slotEl = document.createElement('div');
        slotEl.dataset.slotIndex = String(tok.charIndex);
        slotEl.className = `cipher-slot ${sizeClass}${modeClass}`;

        const letterBoxEl = document.createElement('div');
        letterBoxEl.className = `cipher-letter-box ${sizeClass}`;

        const underlineEl = document.createElement('div');
        underlineEl.className = `cipher-underline ${isSingle || isArena ? 'is-thick' : ''}`;

        const numEl = document.createElement('span');
        if (numberTestId) numEl.dataset.testid = numberTestId;
        numEl.className = `cipher-number ${sizeClass}${modeClass}`;
        numEl.textContent = String(tok.num);

        slotEl.appendChild(letterBoxEl);
        slotEl.appendChild(underlineEl);
        slotEl.appendChild(numEl);
        lettersWrap.appendChild(slotEl);

        slotRecords.push({
          tok,
          slotEl,
          letterBoxEl,
          underlineEl,
          numEl,
          renderedMode: null, // 'matched' | 'rejected' | 'vowel' | 'empty'
          renderedRejectId: null,
        });
      });

      wordGroup.appendChild(lettersWrap);
      wordsRoot.appendChild(wordGroup);
    });

    update(state);
  }

  function update({
    matchedCount = 0,
    rejection = null,
    showActiveCursor = true,
    showVowelCues = false,
    nextIsSpace = false,
    isSolved = false,
  } = {}) {
    frame.classList.toggle('is-board-solved', Boolean(isSolved));

    spaceRecords.forEach(({ spaceCharIndex, symbolSpan, spaceBar }) => {
      const isSpaceNextHere = nextIsSpace && matchedCount === spaceCharIndex;
      const isSpaceErrorHere = isSpaceNextHere && rejection?.reason === 'need_space';
      const showMarker = (isSpaceNextHere && showActiveCursor) || isSpaceErrorHere;

      symbolSpan.classList.toggle('hidden', !showMarker);
      symbolSpan.classList.toggle('is-error', isSpaceErrorHere);
      spaceBar.classList.toggle('hidden', !showMarker);
      spaceBar.classList.toggle('is-error', isSpaceErrorHere);
    });

    slotRecords.forEach((rec) => {
      const { tok, slotEl, letterBoxEl, underlineEl, numEl } = rec;
      const isMatched = tok.charIndex < matchedCount;
      const isRejectedHere = rejection !== null && rejection.charIndex === tok.charIndex;
      const isCurrentTarget = showActiveCursor && !nextIsSpace && tok.charIndex === matchedCount;

      if (isRejectedHere) {
        if (rec.renderedRejectId !== rejection.id) {
          slotEl.classList.remove('animate-underline-reject');
          void slotEl.offsetWidth;
          slotEl.classList.add('animate-underline-reject');

          letterBoxEl.innerHTML = '';
          const span = document.createElement('span');
          span.className = `cipher-slot-letter is-rejected animate-cipher-reject ${sizeClass}`;
          span.textContent = rejection.letter;
          letterBoxEl.appendChild(span);

          rec.renderedMode = 'rejected';
          rec.renderedRejectId = rejection.id;
        }
      } else {
        slotEl.classList.remove('animate-underline-reject');
        rec.renderedRejectId = null;

        if (isMatched) {
          if (rec.renderedMode !== 'matched') {
            letterBoxEl.innerHTML = '';
            const span = document.createElement('span');
            span.className = `cipher-slot-letter is-matched animate-cipher-fall ${sizeClass}`;
            span.textContent = tok.letter;
            letterBoxEl.appendChild(span);
            underlineEl.classList.remove('animate-underline-pop');
            void underlineEl.offsetWidth;
            underlineEl.classList.add('animate-underline-pop');
            rec.renderedMode = 'matched';
          }
        } else if (showVowelCues && VOWELS.has(tok.letter)) {
          if (rec.renderedMode !== 'vowel') {
            letterBoxEl.innerHTML = '';
            const dot = document.createElement('span');
            dot.setAttribute('aria-hidden', 'true');
            dot.title = 'Vowel slot';
            dot.className = 'vowel-cue-dot';
            letterBoxEl.appendChild(dot);
            rec.renderedMode = 'vowel';
          }
        } else if (rec.renderedMode !== 'empty') {
          letterBoxEl.innerHTML = '';
          rec.renderedMode = 'empty';
        }
      }

      underlineEl.classList.toggle('is-rejected', isRejectedHere);
      underlineEl.classList.toggle('is-matched', !isRejectedHere && isMatched);
      underlineEl.classList.toggle('is-current', !isRejectedHere && !isMatched && isCurrentTarget);
      if (!isMatched) underlineEl.classList.remove('animate-underline-pop');

      numEl.classList.toggle('is-rejected', isRejectedHere);
      numEl.classList.toggle('is-matched', !isRejectedHere && isMatched);
      numEl.classList.toggle('is-current', !isRejectedHere && !isMatched && isCurrentTarget);
    });

    if (isSolved && currentWordsKey && lastCelebratedKey !== currentWordsKey) {
      lastCelebratedKey = currentWordsKey;
      slotRecords.forEach((rec, idx) => {
        const waveClass = `wave-d${idx % 8}`;
        rec.slotEl.classList.add('is-solved-wave', waveClass);
        window.setTimeout(() => {
          rec.slotEl.classList.remove('is-solved-wave', waveClass);
        }, 520);
      });
      spawnSparkBurst(frame, isSingle ? 8 : 10);
    }
  }

  return { setWords, update };
}

export function renderAlphabetReferenceBar(
  container,
  {
    activeLetter = null,
    highlightEnabled = false,
    showLandmarks = false,
    letterStats = {},
    cipherMode = 'a1z26',
    onSelectLetter,
  }
) {
  const isMorse = cipherMode === 'morse';
  let section = container.querySelector('[data-testid="train-reference-bar"]');
  if (!section) {
    container.innerHTML = `
      <section aria-label="${isMorse ? 'Morse Code Reference Key' : 'A1Z26 Alphabet Reference Key'}" data-testid="train-reference-bar" class="ref-bar ${isMorse ? 'is-morse' : ''}">
        <div class="ref-bar-header">
          <div class="ref-bar-title-row">
            <span class="ref-bar-title">${isMorse ? 'Morse Key' : 'A1Z26 Key'}</span>
            <span aria-hidden="true">·</span>
            <span>Click a tile or press key</span>
          </div>
          <div class="ref-bar-landmarks-note hidden">${
            isMorse
              ? 'Rings mark anchors (E, T, A, N, M, S, O)'
              : 'Sky rings mark anchors (A, E, J, M, O, T, Z)'
          }</div>
        </div>
        <div class="ref-grid ${isMorse ? 'is-morse' : ''}"></div>
      </section>
    `;
    section = container.querySelector('[data-testid="train-reference-bar"]');
    const grid = section.querySelector('.ref-grid');
    ALPHABET.forEach((letter, idx) => {
      const codeLabel = isMorse ? letterToMorse(letter) : idx + 1;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.letter = letter;
      btn.className = `ref-tile${isMorse ? ' is-morse' : ''}`;
      btn.innerHTML = `
        <span class="ref-tile-num${isMorse ? ' is-morse' : ''}">${codeLabel}</span>
        <span class="ref-tile-letter">${letter}</span>
        <span aria-label="Needs practice" class="ref-tile-miss hidden">miss</span>
      `;
      btn.addEventListener('click', (e) => {
        if (e.detail > 0) btn.blur();
        btn.classList.remove('is-tapped');
        void btn.offsetWidth;
        btn.classList.add('is-tapped');
        window.setTimeout(() => btn.classList.remove('is-tapped'), 190);
        onSelectLetter?.(letter);
      });
      grid.appendChild(btn);
    });
  }

  const landmarksNote = section.querySelector('.ref-bar-landmarks-note');
  landmarksNote.classList.toggle('hidden', !showLandmarks);

  const landmarkSet = isMorse ? MORSE_LANDMARK_SET : LANDMARK_LETTERS;
  const buttons = section.querySelectorAll('.ref-tile');
  buttons.forEach((btn) => {
    const letter = btn.dataset.letter;
    const codeLabel = isMorse ? letterToMorse(letter) : ALPHABET.indexOf(letter) + 1;
    const isHighlighted = highlightEnabled && activeLetter === letter;
    const isLandmark = showLandmarks && landmarkSet.has(letter);
    const stats = letterStats[letter];
    const errorRate = stats && stats.attempts >= 2 ? stats.mistakes / stats.attempts : 0;
    const needsPractice = errorRate >= 0.35;

    btn.setAttribute(
      'aria-label',
      `Letter ${letter} equals ${codeLabel}${isHighlighted ? ', current target' : ''}`
    );
    btn.classList.toggle('is-highlighted', isHighlighted);
    btn.classList.toggle('is-weak', !isHighlighted && needsPractice);
    btn.classList.toggle('is-landmark', !isHighlighted && !needsPractice && isLandmark);

    const missSpan = btn.querySelector('.ref-tile-miss');
    missSpan.classList.toggle('hidden', !(needsPractice && !isHighlighted));
  });
}

const TOUCH_ROWS = [
  ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
  ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'],
  ['Z', 'X', 'C', 'V', 'B', 'N', 'M'],
];

export function renderMobileTouchKeypad(container, onKeyPress) {
  container.innerHTML = `
    <div aria-label="Touch Keyboard" class="touch-keypad cipher-unselectable">
      <div class="keypad-row-10">
        ${TOUCH_ROWS[0].map((k) => `<button type="button" class="keypad-key" data-key="${k}">${k}</button>`).join('')}
      </div>
      <div class="keypad-row-9">
        ${TOUCH_ROWS[1].map((k) => `<button type="button" class="keypad-key" data-key="${k}">${k}</button>`).join('')}
      </div>
      <div class="keypad-row-bottom">
        <div class="keypad-row-7 is-centered">
          ${TOUCH_ROWS[2].map((k) => `<button type="button" class="keypad-key" data-key="${k}">${k}</button>`).join('')}
        </div>
      </div>
      <button type="button" class="keypad-space" data-key=" ">Space</button>
    </div>
  `;

  container.querySelectorAll('[data-key]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      if (e.detail > 0) btn.blur();
      onKeyPress(btn.dataset.key);
    });
  });
}
