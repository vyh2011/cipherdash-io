import {
  ALPHABET,
  evaluateArcadeKeystroke,
  letterToNumber,
  parseCipherWords,
  pickNextTrainingLetter,
} from './a1z26.js';
import { createUnderlineBoard, renderAlphabetReferenceBar } from './board.js';
import { ICONS } from './icons.js';
import { letterToMorse, parseMorseWords, pickNextMorseTrainingLetter } from './morse.js';
import { playFeedbackTone } from './sound.js';
import { loadLetterStats, saveLetterStats } from './storage.js';
import { generateTrainBatch } from './wordGenerator.js';

function isEditableTextTarget(target) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = target.type.toLowerCase();
    return !['checkbox', 'radio', 'range', 'button', 'submit', 'reset'].includes(type);
  }
  return false;
}

function formatDrillTimer(ms) {
  const tenthsTotal = Math.max(0, Math.floor(ms / 100));
  const tenths = tenthsTotal % 10;
  const totalSec = Math.floor(tenthsTotal / 10);
  const sec = totalSec % 60;
  const min = Math.floor(totalSec / 60);
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${tenths}`;
}

function buildSettingItems(isMorse) {
  return [
    {
      key: 'autoAdvance',
      label: 'Auto-advance on exact match',
      description: 'Jump right into the next puzzle when solved.',
    },
    {
      key: 'showActiveCursor',
      label: 'Active slot cursor',
      description: 'Highlight the current underline slot waiting for a key.',
    },
    {
      key: 'showLandmarks',
      label: 'Landmark anchors',
      description: isMorse
        ? 'Show anchor cues (E, T, A, N, M, S, O) on drills and key.'
        : 'Show anchor cues (A, E, J, M, O, T, Z) on drills and key.',
    },
    {
      key: 'highlightKeyTarget',
      label: 'Highlight target in key',
      description: isMorse
        ? 'Light up the current target letter in the Morse key below.'
        : 'Light up the current target letter in the A1Z26 key below.',
    },
    {
      key: 'showVowelCues',
      label: 'Vowel spotter cues',
      description: 'Mark blank vowel slots with a subtle dot.',
    },
    {
      key: 'autoSkipSpace',
      label: 'Auto-skip word spaces',
      description: 'Let letters jump across word gaps without pressing Space.',
    },
    {
      key: 'showDrillTimer',
      label: 'Live drill timer',
      description: 'Show a live stopwatch counter for the current drill.',
    },
    {
      key: 'strictMistakeReset',
      label: 'Strict reset on mistake',
      description: 'Reset current phrase progress back to zero on any wrong key.',
    },
  ];
}

export function mountTrainMode(container, { cipherMode = 'a1z26', onResetUserData } = {}) {
  const isMorse = cipherMode === 'morse';
  const TRAIN_SETTING_ITEMS = buildSettingItems(isMorse);
  const parseWordsForMode = (text) => (isMorse ? parseMorseWords(text) : parseCipherWords(text));
  const getCodeForLetter = (letter) =>
    isMorse ? (letterToMorse(letter) ?? '·') : (letterToNumber(letter) ?? 1);
  const pickLetterForMode = (opts) =>
    isMorse ? pickNextMorseTrainingLetter(opts) : pickNextTrainingLetter(opts);

  const state = {
    difficulty: 'letters',
    letterRange: 'all',
    wordCount: 2,
    focusWeakLetters: false,
    settings: {
      autoAdvance: true,
      showActiveCursor: false,
      showLandmarks: false,
      highlightKeyTarget: false,
      showVowelCues: false,
      autoSkipSpace: false,
      showDrillTimer: false,
      strictMistakeReset: false,
    },
    mobileSettingsOpen: false,
    isMuted: false,
    currentLetter: pickLetterForMode({ range: 'all' }),
    singleLetterMatched: false,
    singleLetterHinted: false,
    lastWrongTyped: null,
    phraseQueue: [],
    phraseIndex: 0,
    phraseMatchedInput: '',
    isLoadingBatch: false,
    batchError: null,
    revealedCount: 0,
    phraseSolvedBanner: false,
    rejection: null,
    rejectionSeq: 0,
    drillElapsedMs: 0,
    drillStartMs: Date.now(),
    solvedCount: 0,
    streak: 0,
    bestStreak: 0,
    totalAttempts: 0,
    correctAttempts: 0,
    letterStats: loadLetterStats(cipherMode),
  };

  let rejectionTimer = null;
  let advanceTimer = null;
  let drillTimerInterval = null;
  let fetchAbort = null;
  let destroyed = false;

  let singleBoardCtrl = null;
  let phraseBoardCtrl = null;
  let lastHudSolved = 0;
  let lastHudStreak = 0;

  container.innerHTML = `
    <div class="train-root">
      <div class="train-grid">
        <aside aria-label="Training Difficulty and Settings" class="game-card train-aside">
          <div class="train-aside-top">
            <div style="flex-shrink:0;">
              <div class="section-heading-row">
                <h2 class="section-kicker">Difficulty</h2>
                <div class="aside-header-actions">
                  <button type="button" class="mobile-settings-btn" data-mobile-settings-open>
                    ${ICONS.sliders()}
                    <span data-mobile-settings-count>Settings (1)</span>
                  </button>
                </div>
              </div>
              <div class="difficulty-grid" data-difficulty-grid>
                ${[
                  { id: 'letters', label: 'Single Letters', shortLabel: 'Letters' },
                  { id: 'beginner', label: 'Beginner', shortLabel: 'Beginner' },
                  { id: 'intermediate', label: 'Intermediate', shortLabel: 'Interm.' },
                  { id: 'advanced', label: 'Advanced', shortLabel: 'Advanced' },
                ]
                  .map(
                    (item) => `
                  <button
                    type="button"
                    data-diff="${item.id}"
                    aria-pressed="${item.id === 'letters' ? 'true' : 'false'}"
                    class="difficulty-btn ${item.id === 'letters' ? 'is-active' : ''}"
                  >
                    <span class="mobile-only">${item.shortLabel}</span>
                    <span class="desktop-only">${item.label}</span>
                  </button>
                `
                  )
                  .join('')}
              </div>
            </div>

            <div class="aside-divider-block" data-pool-controls></div>

            <div class="desktop-settings-section">
              <div class="settings-header">
                <h3 class="section-kicker">Settings</h3>
                <span class="settings-count tabular-nums" data-desktop-settings-count>1 / 8 active</span>
              </div>
              <div class="settings-scroll">
                <div class="settings-list" data-desktop-settings-list></div>
              </div>
            </div>
          </div>

          <div class="weak-review-bar hidden" data-weak-review-bar>
            <span class="weak-review-label">Needs review: </span>
            <span class="weak-review-letters" data-weak-review-letters></span>
          </div>
        </aside>

        <section aria-label="Training Stage" class="game-card train-stage">
          <div class="stage-hud">
            <div class="stage-hud-metrics" data-hud-metrics></div>
            <div class="stage-hud-actions">
              <button type="button" class="soft-btn" data-mute-btn aria-label="Mute sound effects"></button>
              <button type="button" class="soft-btn" data-reset-stats-btn>
                ${ICONS.rotateCcw()}
                <span>Reset Stats</span>
              </button>
            </div>
          </div>

          <div class="single-drill-body" data-single-stage>
            <p class="drill-prompt-copy">
              Press the matching letter key or tap a tile below to drop it onto the line
            </p>
            <div class="single-board-wrap" data-single-board-mount></div>
            <p class="landmark-readout hidden" data-landmark-readout></p>
            <div class="status-readout-box" data-single-status></div>
            <div class="single-actions-row">
              <button type="button" class="soft-btn" data-single-hint-btn>
                ${ICONS.lightbulb()}
                <span>Highlight in Key</span>
              </button>
              <button type="button" class="soft-btn" data-single-skip-btn>
                ${ICONS.skipForward()}
                <span>Skip Letter</span>
              </button>
            </div>
          </div>

          <div class="phrase-drill-body hidden" data-phrase-stage></div>

          <div data-ref-bar-mount></div>
        </section>
      </div>
    </div>
  `;

  const el = {
    mobileSettingsOpenBtn: container.querySelector('[data-mobile-settings-open]'),
    mobileSettingsCount: container.querySelector('[data-mobile-settings-count]'),
    desktopSettingsCount: container.querySelector('[data-desktop-settings-count]'),
    desktopSettingsList: container.querySelector('[data-desktop-settings-list]'),
    poolControls: container.querySelector('[data-pool-controls]'),
    weakReviewBar: container.querySelector('[data-weak-review-bar]'),
    weakReviewLetters: container.querySelector('[data-weak-review-letters]'),
    hudMetrics: container.querySelector('[data-hud-metrics]'),
    muteBtn: container.querySelector('[data-mute-btn]'),
    resetStatsBtn: container.querySelector('[data-reset-stats-btn]'),
    singleStage: container.querySelector('[data-single-stage]'),
    singleBoardMount: container.querySelector('[data-single-board-mount]'),
    landmarkReadout: container.querySelector('[data-landmark-readout]'),
    singleStatus: container.querySelector('[data-single-status]'),
    singleHintBtn: container.querySelector('[data-single-hint-btn]'),
    singleSkipBtn: container.querySelector('[data-single-skip-btn]'),
    phraseStage: container.querySelector('[data-phrase-stage]'),
    refBarMount: container.querySelector('[data-ref-bar-mount]'),
  };

  function getWeakLetters() {
    return ALPHABET.filter((ch) => {
      const st = state.letterStats[ch];
      return st && st.attempts >= 2 && st.mistakes / st.attempts >= 0.25;
    });
  }

  function clearRejection() {
    if (rejectionTimer !== null) {
      window.clearTimeout(rejectionTimer);
      rejectionTimer = null;
    }
    state.rejection = null;
  }

  function triggerRejection(charIndex, letter, reason = 'wrong_letter') {
    if (rejectionTimer !== null) {
      window.clearTimeout(rejectionTimer);
    }
    state.rejectionSeq += 1;
    state.rejection = {
      charIndex,
      letter,
      id: state.rejectionSeq,
      reason,
    };
    renderStage();
    rejectionTimer = window.setTimeout(() => {
      state.rejection = null;
      rejectionTimer = null;
      if (!destroyed) renderStage();
    }, 380);
  }

  function clearAdvanceTimer() {
    if (advanceTimer !== null) {
      window.clearTimeout(advanceTimer);
      advanceTimer = null;
    }
  }

  function resetDrillClock() {
    state.drillStartMs = Date.now();
    state.drillElapsedMs = 0;
  }

  function syncDrillTimerLoop() {
    if (drillTimerInterval !== null) {
      window.clearInterval(drillTimerInterval);
      drillTimerInterval = null;
    }
    const paused =
      (state.difficulty === 'letters' && state.singleLetterMatched) ||
      (state.difficulty !== 'letters' && state.phraseSolvedBanner);
    if (!state.settings.showDrillTimer || paused) return;

    drillTimerInterval = window.setInterval(() => {
      if (destroyed) return;
      state.drillElapsedMs = Date.now() - state.drillStartMs;
      const timerNode = el.hudMetrics.querySelector('[data-hud-drill-timer]');
      if (timerNode) {
        timerNode.textContent = formatDrillTimer(state.drillElapsedMs);
      }
    }, 100);
  }

  function recordLetterOutcome(letter, isCorrect) {
    const upper = String(letter).toUpperCase();
    if (upper < 'A' || upper > 'Z') return;
    const current = state.letterStats[upper] ?? { attempts: 0, mistakes: 0 };
    state.letterStats = {
      ...state.letterStats,
      [upper]: {
        attempts: current.attempts + 1,
        mistakes: current.mistakes + (isCorrect ? 0 : 1),
      },
    };
    saveLetterStats(state.letterStats, cipherMode);
  }

  function getCurrentPhrase() {
    return state.phraseQueue[state.phraseIndex] ?? null;
  }

  function getNextExpectedChar() {
    const phrase = getCurrentPhrase();
    if (!phrase) return null;
    if (state.phraseMatchedInput.length >= phrase.plain.length) return null;
    return phrase.plain[state.phraseMatchedInput.length] ?? null;
  }

  function getActiveTargetLetter() {
    if (state.difficulty === 'letters') return state.currentLetter;
    const phrase = getCurrentPhrase();
    const nextChar = getNextExpectedChar();
    if (!nextChar) return null;
    if (nextChar === ' ' && phrase) {
      const afterSpace = phrase.plain[state.phraseMatchedInput.length + 1];
      return afterSpace && afterSpace >= 'A' && afterSpace <= 'Z' ? afterSpace : null;
    }
    return nextChar >= 'A' && nextChar <= 'Z' ? nextChar : null;
  }

  function getNearestLandmark(letter) {
    if (isMorse) {
      const targetCode = getCodeForLetter(letter);
      const firstSig = targetCode[0] || '·';
      const anchors = [
        { letter: 'E', code: '·' },
        { letter: 'T', code: '−' },
        { letter: 'A', code: '·−' },
        { letter: 'N', code: '−·' },
        { letter: 'M', code: '−−' },
        { letter: 'S', code: '···' },
        { letter: 'O', code: '−−−' },
      ].filter((item) => item.letter !== letter);
      const samePrefix = anchors.filter((item) => item.code[0] === firstSig);
      const candidates = samePrefix.length > 0 ? samePrefix : anchors;
      return candidates.reduce((best, item) =>
        Math.abs(item.code.length - targetCode.length) <
        Math.abs(best.code.length - targetCode.length)
          ? item
          : best
      );
    }
    const letterNum = letterToNumber(letter) ?? 1;
    const landmarks = [
      { letter: 'A', code: 1 },
      { letter: 'E', code: 5 },
      { letter: 'J', code: 10 },
      { letter: 'M', code: 13 },
      { letter: 'O', code: 15 },
      { letter: 'T', code: 20 },
      { letter: 'Z', code: 26 },
    ].filter((item) => item.code !== letterNum);
    return landmarks.reduce((best, item) =>
      Math.abs(item.code - letterNum) < Math.abs(best.code - letterNum) ? item : best
    );
  }

  function renderSettingsControls(targetEl, compact = false) {
    targetEl.innerHTML = TRAIN_SETTING_ITEMS.map((item) => {
      const checked = state.settings[item.key];
      return `
        <label
          title="${item.description}"
          class="setting-item ${checked ? 'is-checked' : ''}"
        >
          <div class="setting-text">
            <span class="setting-title">${item.label}</span>
            ${compact ? `<span class="setting-desc">${item.description}</span>` : ''}
          </div>
          <input
            type="checkbox"
            class="checkbox-input"
            data-setting-key="${item.key}"
            aria-label="${item.label}"
            ${checked ? 'checked' : ''}
          />
        </label>
      `;
    }).join('');

    targetEl.querySelectorAll('[data-setting-key]').forEach((input) => {
      input.addEventListener('change', () => {
        const key = input.dataset.settingKey;
        state.settings[key] = !state.settings[key];
        renderSidebarControls();
        renderMobileSettingsModal();
        renderStage();
        syncDrillTimerLoop();
      });
      input.addEventListener('click', (e) => {
        if (e.detail > 0) input.blur();
      });
    });
  }

  function renderPoolControls() {
    const weakLetters = getWeakLetters();
    if (state.difficulty === 'letters') {
      el.poolControls.innerHTML = `
        <div class="pool-row">
          <label for="letter-pool-select" class="control-label">Letter Focus Pool</label>
          <select id="letter-pool-select" class="pool-select">
            <option value="all" ${state.letterRange === 'all' ? 'selected' : ''}>${
              isMorse ? 'All 26 Letters (A–Z)' : 'All 26 Letters (1–26)'
            }</option>
            <option value="1-13" ${state.letterRange === '1-13' ? 'selected' : ''}>${
              isMorse ? 'First Half: A–M' : 'First Half: A–M (1–13)'
            }</option>
            <option value="14-26" ${state.letterRange === '14-26' ? 'selected' : ''}>${
              isMorse ? 'Second Half: N–Z' : 'Second Half: N–Z (14–26)'
            }</option>
            <option value="landmarks" ${state.letterRange === 'landmarks' ? 'selected' : ''}>${
              isMorse ? 'Landmarks (E, T, A, N, M, S, O)' : 'Landmarks (A, E, J, M, O, T, Z)'
            }</option>
            <option value="weakest" ${state.letterRange === 'weakest' ? 'selected' : ''}>
              Weakest Letters (${weakLetters.length > 0 ? weakLetters.join(', ') : 'All'})
            </option>
          </select>
        </div>
      `;
      const select = el.poolControls.querySelector('#letter-pool-select');
      select.addEventListener('change', (e) => {
        state.letterRange = e.target.value;
        advanceLetter(state.letterRange, state.currentLetter);
        select.blur();
      });
    } else {
      el.poolControls.innerHTML = `
        <div class="phrase-controls-col">
          <div>
            <div class="slider-header">
              <label for="phrase-length-slider" class="control-label">Phrase Length</label>
              <span class="slider-value tabular-nums" data-word-count-label>
                ${state.wordCount} ${state.wordCount === 1 ? 'word' : 'words'}
              </span>
            </div>
            <input
              id="phrase-length-slider"
              type="range"
              min="1"
              max="6"
              step="1"
              value="${state.wordCount}"
              class="range-input"
            />
          </div>
          <label class="weak-focus-label">
            <span class="weak-focus-text">Prioritize weak letters (${weakLetters.length})</span>
            <input
              type="checkbox"
              class="checkbox-input"
              data-focus-weak-checkbox
              ${state.focusWeakLetters ? 'checked' : ''}
            />
          </label>
        </div>
      `;
      const slider = el.poolControls.querySelector('#phrase-length-slider');
      slider.addEventListener('input', (e) => {
        const val = Number(e.target.value);
        const lbl = el.poolControls.querySelector('[data-word-count-label]');
        if (lbl) lbl.textContent = `${val} ${val === 1 ? 'word' : 'words'}`;
      });
      slider.addEventListener('change', (e) => {
        state.wordCount = Number(e.target.value);
        void fetchPhraseBatch(state.difficulty, state.wordCount, state.focusWeakLetters);
      });
      slider.addEventListener('pointerup', () => slider.blur());

      const weakCb = el.poolControls.querySelector('[data-focus-weak-checkbox]');
      weakCb.addEventListener('change', (e) => {
        state.focusWeakLetters = e.target.checked;
        void fetchPhraseBatch(state.difficulty, state.wordCount, state.focusWeakLetters);
      });
      weakCb.addEventListener('click', (e) => {
        if (e.detail > 0) weakCb.blur();
      });
    }
  }

  function renderSidebarControls() {
    container.querySelectorAll('[data-diff]').forEach((btn) => {
      const active = btn.dataset.diff === state.difficulty;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    const activeCount = TRAIN_SETTING_ITEMS.filter((item) => state.settings[item.key]).length;
    el.mobileSettingsCount.textContent = `Settings (${activeCount})`;
    el.desktopSettingsCount.textContent = `${activeCount} / ${TRAIN_SETTING_ITEMS.length} active`;

    renderSettingsControls(el.desktopSettingsList, false);
    renderPoolControls();

    const weakLetters = getWeakLetters();
    el.weakReviewBar.classList.toggle('hidden', weakLetters.length === 0);
    el.weakReviewLetters.textContent = weakLetters.join(', ');
  }

  function renderMobileSettingsModal() {
    const modalRoot = document.getElementById('modal-root');
    if (!modalRoot) return;
    if (!state.mobileSettingsOpen) {
      if (modalRoot.querySelector('[data-train-settings-backdrop]')) {
        modalRoot.innerHTML = '';
      }
      return;
    }

    const activeCount = TRAIN_SETTING_ITEMS.filter((item) => state.settings[item.key]).length;
    modalRoot.innerHTML = `
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Train Mode Settings"
        class="modal-backdrop"
        data-train-settings-backdrop
      >
        <div class="modal-panel" data-train-settings-panel>
          <div class="modal-header">
            <div>
              <h2 class="modal-title">Settings</h2>
              <p class="modal-subtitle">${activeCount} of ${TRAIN_SETTING_ITEMS.length} enabled</p>
            </div>
            <button type="button" aria-label="Close settings" class="soft-btn" data-train-settings-close>
              ${ICONS.x()}
            </button>
          </div>
          <div class="modal-body-scroll">
            <div class="settings-list" data-mobile-settings-list></div>
          </div>
        </div>
      </div>
    `;

    const backdrop = modalRoot.querySelector('[data-train-settings-backdrop]');
    const panel = modalRoot.querySelector('[data-train-settings-panel]');
    const closeBtn = modalRoot.querySelector('[data-train-settings-close]');
    const listEl = modalRoot.querySelector('[data-mobile-settings-list]');

    backdrop.addEventListener('click', () => {
      state.mobileSettingsOpen = false;
      renderMobileSettingsModal();
    });
    panel.addEventListener('click', (e) => e.stopPropagation());
    closeBtn.addEventListener('click', () => {
      state.mobileSettingsOpen = false;
      renderMobileSettingsModal();
    });

    renderSettingsControls(listEl, true);
  }

  function renderHud() {
    const accuracyPct =
      state.totalAttempts > 0
        ? Math.round((state.correctAttempts / state.totalAttempts) * 100)
        : 100;
    const modeTitle =
      state.difficulty === 'letters'
        ? 'Single Letter'
        : `${state.difficulty.charAt(0).toUpperCase() + state.difficulty.slice(1)} · ${state.wordCount}w`;
    const solvedBumped = state.solvedCount > lastHudSolved;
    const streakBumped = state.streak > lastHudStreak;
    lastHudSolved = state.solvedCount;
    lastHudStreak = state.streak;

    el.hudMetrics.innerHTML = `
      <span class="hud-mode-label">${modeTitle}</span>
      <span aria-hidden="true">·</span>
      <span class="hud-metric tabular-nums ${solvedBumped ? 'animate-metric-bump' : ''}">Solved ${state.solvedCount}</span>
      <span aria-hidden="true" class="desktop-only">·</span>
      <span class="hud-metric tabular-nums desktop-only">Acc ${accuracyPct}%</span>
      <span aria-hidden="true">·</span>
      <span class="hud-metric tabular-nums ${streakBumped ? 'animate-metric-bump' : ''}">Streak ${state.streak}</span>
      ${
        state.settings.showDrillTimer
          ? `<span aria-hidden="true">·</span><span class="hud-timer tabular-nums" data-hud-drill-timer>${formatDrillTimer(state.drillElapsedMs)}</span>`
          : ''
      }
    `;

    el.muteBtn.setAttribute(
      'aria-label',
      state.isMuted ? 'Enable sound effects' : 'Mute sound effects'
    );
    el.muteBtn.innerHTML = `
      ${state.isMuted ? ICONS.volumeX() : ICONS.volume2()}
      <span class="desktop-only">${state.isMuted ? 'Muted' : 'Sound On'}</span>
    `;
  }

  function renderSingleStage() {
    el.singleStage.classList.remove('hidden');
    el.phraseStage.classList.add('hidden');

    if (!singleBoardCtrl) {
      singleBoardCtrl = createUnderlineBoard(el.singleBoardMount, {
        size: 'single',
        testId: 'train-single-board',
        numberTestId: 'train-letter-number',
        cipherMode,
      });
    }

    const parsedWords = parseWordsForMode(state.currentLetter);
    singleBoardCtrl.setWords(parsedWords, {
      matchedCount: state.singleLetterMatched ? 1 : 0,
      rejection: state.rejection,
      showActiveCursor: state.settings.showActiveCursor,
      showVowelCues: state.settings.showVowelCues,
      isSolved: state.singleLetterMatched,
    });

    const codeLabel = getCodeForLetter(state.currentLetter);
    if (state.settings.showLandmarks) {
      const lm = getNearestLandmark(state.currentLetter);
      el.landmarkReadout.classList.remove('hidden');
      el.landmarkReadout.innerHTML = `Landmark anchor: <span class="landmark-value">${lm.letter} = ${lm.code}</span>`;
    } else {
      el.landmarkReadout.classList.add('hidden');
    }

    if (state.singleLetterMatched) {
      el.singleStatus.innerHTML = `
        <div class="status-text is-success animate-status-pop">
          <span>Correct! ${codeLabel} = ${state.currentLetter}</span>
          ${
            !state.settings.autoAdvance
              ? '<button type="button" class="next-step-btn" data-next-letter-btn>Next Letter</button>'
              : ''
          }
        </div>
      `;
      el.singleStatus.querySelector('[data-next-letter-btn]')?.addEventListener('click', (e) => {
        if (e.detail > 0) e.currentTarget.blur();
        advanceLetter();
      });
    } else if (state.rejection) {
      el.singleStatus.innerHTML = `<p class="status-text is-error animate-status-shake">Rejected ${state.rejection.letter} — try another letter!</p>`;
    } else if (state.lastWrongTyped) {
      el.singleStatus.innerHTML = `<p class="status-text is-error-soft">Not ${state.lastWrongTyped} — try matching ${codeLabel}</p>`;
    } else {
      el.singleStatus.innerHTML = `<p class="status-text">Awaiting keystroke…</p>`;
    }
  }

  function renderPhraseStage() {
    el.singleStage.classList.add('hidden');
    el.phraseStage.classList.remove('hidden');

    if (state.isLoadingBatch) {
      phraseBoardCtrl = null;
      el.phraseStage.innerHTML = `
        <div class="loading-box">
          ${ICONS.refreshCw('icon icon-spin')}
          <p class="loading-title">Generating ${state.wordCount}-word ${state.difficulty} drills…</p>
          <p class="loading-sub">Setting up letter underlines with ${isMorse ? 'Morse signals' : 'A1Z26 numbers'} below</p>
        </div>
      `;
      return;
    }

    if (state.batchError) {
      phraseBoardCtrl = null;
      el.phraseStage.innerHTML = `
        <div class="error-box">
          <p class="error-box-title">Phrase generation unavailable</p>
          <p class="error-box-desc">${state.batchError}</p>
          <button type="button" class="primary-btn" style="margin-top:0.75rem;" data-retry-batch>
            ${ICONS.refreshCw('icon')}
            <span>Retry Generation</span>
          </button>
        </div>
      `;
      el.phraseStage.querySelector('[data-retry-batch]')?.addEventListener('click', () => {
        void fetchPhraseBatch(state.difficulty, state.wordCount, state.focusWeakLetters);
      });
      return;
    }

    const currentPhrase = getCurrentPhrase();
    if (!currentPhrase) {
      el.phraseStage.innerHTML = '';
      return;
    }

    if (!el.phraseStage.querySelector('[data-phrase-stack]')) {
      el.phraseStage.innerHTML = `
        <div class="phrase-drill-stack" data-phrase-stack>
          <div class="phrase-meta-bar">
            <span class="phrase-meta-left tabular-nums" data-phrase-counter></span>
            <button type="button" class="text-link-btn" data-new-batch-btn>
              ${ICONS.refreshCw('icon-sm')}
              <span>New Batch</span>
            </button>
          </div>

          <div data-phrase-board-mount></div>

          <div class="phrase-controls-footer">
            <div class="phrase-status-wrap" data-phrase-status></div>
            <div class="phrase-buttons-wrap">
              <button type="button" class="soft-btn" data-phrase-space aria-label="Insert space between words">
                ${ICONS.space()}
                <span>Space</span>
              </button>
              <button type="button" class="soft-btn" data-phrase-hint>
                ${ICONS.lightbulb()}
                <span class="desktop-only">Reveal Next</span>
                <span class="mobile-only">Hint</span>
              </button>
              <button type="button" class="soft-btn" data-phrase-skip>
                ${ICONS.skipForward()}
                <span>Skip</span>
              </button>
            </div>
          </div>
        </div>
      `;

      el.phraseStage.querySelector('[data-new-batch-btn]').addEventListener('click', (e) => {
        if (e.detail > 0) e.currentTarget.blur();
        void fetchPhraseBatch(state.difficulty, state.wordCount, state.focusWeakLetters);
      });
      el.phraseStage.querySelector('[data-phrase-space]').addEventListener('click', (e) => {
        if (e.detail > 0) e.currentTarget.blur();
        handlePhraseKeyPress(' ');
      });
      el.phraseStage.querySelector('[data-phrase-hint]').addEventListener('click', (e) => {
        if (e.detail > 0) e.currentTarget.blur();
        handleRevealHint();
      });
      el.phraseStage.querySelector('[data-phrase-skip]').addEventListener('click', (e) => {
        if (e.detail > 0) e.currentTarget.blur();
        advancePhrase();
      });

      phraseBoardCtrl = createUnderlineBoard(
        el.phraseStage.querySelector('[data-phrase-board-mount]'),
        { size: 'medium', testId: 'train-cipher-display', cipherMode }
      );
    }

    const counterEl = el.phraseStage.querySelector('[data-phrase-counter]');
    counterEl.textContent = `Drill ${state.phraseIndex + 1} of ${state.phraseQueue.length}`;

    const nextChar = getNextExpectedChar();
    const parsedWords = parseWordsForMode(currentPhrase.plain);
    phraseBoardCtrl.setWords(parsedWords, {
      matchedCount: state.phraseMatchedInput.length,
      rejection: state.rejection,
      showActiveCursor: state.settings.showActiveCursor,
      showVowelCues: state.settings.showVowelCues,
      nextIsSpace: nextChar === ' ',
      isSolved: state.phraseSolvedBanner,
    });

    const statusEl = el.phraseStage.querySelector('[data-phrase-status]');
    if (state.phraseSolvedBanner) {
      statusEl.innerHTML = `
        <div class="status-text is-success animate-status-pop" style="font-size:inherit;">
          <span>Solved: ${currentPhrase.plain}</span>
          ${
            !state.settings.autoAdvance
              ? '<button type="button" class="next-step-btn is-emerald" data-next-phrase-btn>Next Phrase</button>'
              : ''
          }
        </div>
      `;
      statusEl.querySelector('[data-next-phrase-btn]')?.addEventListener('click', (e) => {
        if (e.detail > 0) e.currentTarget.blur();
        advancePhrase();
      });
    } else if (state.rejection?.reason === 'need_space') {
      statusEl.innerHTML =
        '<span class="status-text is-error animate-status-shake" style="font-size:inherit;">Word finished — press Spacebar before the next word!</span>';
    } else if (state.rejection) {
      statusEl.innerHTML = `<span class="status-text is-error animate-status-shake" style="font-size:inherit;">Rejected ${state.rejection.letter} — try another letter!</span>`;
    } else if (nextChar === ' ') {
      statusEl.innerHTML =
        '<span class="status-text is-info animate-status-pop" style="font-size:inherit;">Word complete · Press Spacebar for next word</span>';
    } else {
      const hintSuffix = state.revealedCount > 0 ? ` · Hints ${state.revealedCount}` : '';
      statusEl.innerHTML = `<span class="tabular-nums" style="color:var(--text-secondary);">Matched ${state.phraseMatchedInput.length} / ${currentPhrase.plain.length}${hintSuffix}</span>`;
    }
  }

  function renderReferenceBar() {
    renderAlphabetReferenceBar(el.refBarMount, {
      activeLetter: getActiveTargetLetter(),
      highlightEnabled:
        state.settings.highlightKeyTarget ||
        (state.difficulty === 'letters' && state.singleLetterHinted),
      showLandmarks: state.settings.showLandmarks,
      letterStats: state.letterStats,
      cipherMode,
      onSelectLetter: (letter) => {
        if (state.difficulty === 'letters') {
          handleSingleLetterGuess(letter);
        } else if (getCurrentPhrase() && !state.phraseSolvedBanner) {
          handlePhraseKeyPress(letter);
        }
      },
    });
  }

  function renderStage() {
    renderHud();
    if (state.difficulty === 'letters') {
      renderSingleStage();
    } else {
      renderPhraseStage();
    }
    renderReferenceBar();
  }

  async function fetchPhraseBatch(targetDifficulty, targetWordCount, useWeakFocus) {
    clearAdvanceTimer();
    clearRejection();
    fetchAbort?.abort();
    const controller = new AbortController();
    fetchAbort = controller;

    state.isLoadingBatch = true;
    state.batchError = null;
    renderStage();

    try {
      const data = await generateTrainBatch({
        count: 5,
        wordCount: targetWordCount,
        difficulty: targetDifficulty,
        focusLetters: useWeakFocus ? getWeakLetters() : [],
        cipherMode,
      });

      if (destroyed || fetchAbort !== controller) return;
      if (!data.phrases || data.phrases.length === 0) {
        throw new Error('Could not generate training phrases.');
      }

      state.phraseQueue = data.phrases;
      state.phraseIndex = 0;
      state.phraseMatchedInput = '';
      state.revealedCount = 0;
      state.phraseSolvedBanner = false;
      state.isLoadingBatch = false;
      resetDrillClock();
      renderStage();
      syncDrillTimerLoop();
    } catch (err) {
      if (err?.name === 'AbortError' || destroyed) return;
      state.batchError = err instanceof Error ? err.message : 'Failed to load training phrases.';
      state.isLoadingBatch = false;
      renderStage();
    }
  }

  function advanceLetter(nextRange = state.letterRange, prev = state.currentLetter) {
    clearAdvanceTimer();
    clearRejection();
    state.currentLetter = pickLetterForMode({
      range: nextRange,
      weakLetters: getWeakLetters(),
      previousLetter: prev,
    });
    state.singleLetterMatched = false;
    state.singleLetterHinted = false;
    state.lastWrongTyped = null;
    resetDrillClock();
    renderStage();
    syncDrillTimerLoop();
  }

  function handleSingleLetterGuess(guessRaw) {
    if (state.singleLetterMatched) return;
    const guess = String(guessRaw).toUpperCase();
    if (guess < 'A' || guess > 'Z') return;

    state.totalAttempts += 1;
    if (guess === state.currentLetter) {
      clearRejection();
      state.lastWrongTyped = null;
      state.correctAttempts += 1;
      state.solvedCount += 1;
      state.streak += 1;
      state.bestStreak = Math.max(state.bestStreak, state.streak);
      recordLetterOutcome(state.currentLetter, true);
      playFeedbackTone('correct', !state.isMuted);
      state.singleLetterMatched = true;
      renderSidebarControls();
      renderStage();
      syncDrillTimerLoop();
      if (state.settings.autoAdvance) {
        clearAdvanceTimer();
        advanceTimer = window.setTimeout(() => {
          if (!destroyed) advanceLetter(state.letterRange, state.currentLetter);
        }, 320);
      }
    } else {
      state.streak = 0;
      state.lastWrongTyped = guess;
      recordLetterOutcome(state.currentLetter, false);
      playFeedbackTone('error', !state.isMuted);
      renderSidebarControls();
      triggerRejection(0, guess, 'wrong_letter');
    }
  }

  function advancePhrase() {
    clearAdvanceTimer();
    clearRejection();
    state.phraseSolvedBanner = false;
    state.phraseMatchedInput = '';
    state.revealedCount = 0;
    state.lastWrongTyped = null;
    resetDrillClock();

    if (state.phraseIndex + 1 < state.phraseQueue.length) {
      state.phraseIndex += 1;
      renderStage();
      syncDrillTimerLoop();
    } else if (state.difficulty !== 'letters') {
      void fetchPhraseBatch(state.difficulty, state.wordCount, state.focusWeakLetters);
    }
  }

  function handlePhraseKeyPress(key) {
    const currentPhrase = getCurrentPhrase();
    if (!currentPhrase || state.phraseSolvedBanner) return;

    const outcome = evaluateArcadeKeystroke(currentPhrase.plain, state.phraseMatchedInput, key, {
      autoSkipSpace: state.settings.autoSkipSpace,
    });
    if (outcome.reason === 'ignored') return;

    if (outcome.accepted) {
      clearRejection();
      state.lastWrongTyped = null;
      state.phraseMatchedInput = outcome.nextMatchedInput;

      if (key !== 'Backspace') {
        if (outcome.expectedChar && outcome.expectedChar >= 'A' && outcome.expectedChar <= 'Z') {
          recordLetterOutcome(outcome.expectedChar, true);
          state.totalAttempts += 1;
          state.correctAttempts += 1;
        }

        if (outcome.isExactMatch) {
          state.solvedCount += 1;
          state.streak += 1;
          state.bestStreak = Math.max(state.bestStreak, state.streak);
          playFeedbackTone('phrase', !state.isMuted);
          state.phraseSolvedBanner = true;
          renderSidebarControls();
          renderStage();
          syncDrillTimerLoop();
          if (state.settings.autoAdvance) {
            clearAdvanceTimer();
            advanceTimer = window.setTimeout(() => {
              if (!destroyed) advancePhrase();
            }, 430);
          }
        } else {
          playFeedbackTone('correct', !state.isMuted);
          renderSidebarControls();
          renderStage();
        }
      } else {
        renderStage();
      }
    } else {
      if (outcome.expectedChar && outcome.expectedChar >= 'A' && outcome.expectedChar <= 'Z') {
        recordLetterOutcome(outcome.expectedChar, false);
      }
      state.totalAttempts += 1;
      state.streak = 0;
      state.lastWrongTyped = outcome.reason === 'need_space' ? 'SPACE' : outcome.attemptedKey;
      playFeedbackTone('error', !state.isMuted);

      const slotIdx = outcome.rejectedAtCharIndex ?? state.phraseMatchedInput.length;
      const rejectChar = outcome.attemptedKey === ' ' ? '⎵' : outcome.attemptedKey;

      if (state.settings.strictMistakeReset) {
        state.phraseMatchedInput = '';
      }
      renderSidebarControls();
      triggerRejection(slotIdx, rejectChar, outcome.reason);
    }
  }

  function handleRevealHint() {
    if (state.difficulty === 'letters') {
      state.singleLetterHinted = true;
      renderReferenceBar();
      return;
    }
    const currentPhrase = getCurrentPhrase();
    if (!currentPhrase || state.phraseSolvedBanner) return;
    const nextChar = currentPhrase.plain[state.phraseMatchedInput.length];
    if (!nextChar) return;
    state.revealedCount += 1;
    handlePhraseKeyPress(nextChar);
  }

  function handleResetStats() {
    clearAdvanceTimer();
    clearRejection();
    state.solvedCount = 0;
    state.streak = 0;
    state.bestStreak = 0;
    state.totalAttempts = 0;
    state.correctAttempts = 0;
    state.letterStats = {};
    state.focusWeakLetters = false;
    state.letterRange = 'all';
    state.revealedCount = 0;
    state.singleLetterHinted = false;
    state.singleLetterMatched = false;
    state.lastWrongTyped = null;
    state.phraseMatchedInput = '';
    state.phraseSolvedBanner = false;
    resetDrillClock();
    saveLetterStats({}, cipherMode);
    onResetUserData?.();
    if (state.difficulty === 'letters') {
      state.currentLetter = pickLetterForMode({ range: 'all' });
    }
    renderSidebarControls();
    renderStage();
    syncDrillTimerLoop();
  }

  // Event wiring
  container.querySelectorAll('[data-diff]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      if (e.detail > 0) btn.blur();
      const nextDiff = btn.dataset.diff;
      if (nextDiff === state.difficulty) return;
      state.difficulty = nextDiff;
      clearAdvanceTimer();
      clearRejection();
      renderSidebarControls();

      if (nextDiff === 'letters') {
        fetchAbort?.abort();
        state.isLoadingBatch = false;
        resetDrillClock();
        renderStage();
        syncDrillTimerLoop();
      } else {
        void fetchPhraseBatch(nextDiff, state.wordCount, state.focusWeakLetters);
      }
    });
  });

  el.mobileSettingsOpenBtn.addEventListener('click', () => {
    state.mobileSettingsOpen = true;
    renderMobileSettingsModal();
  });

  el.muteBtn.addEventListener('click', (e) => {
    if (e.detail > 0) el.muteBtn.blur();
    state.isMuted = !state.isMuted;
    renderHud();
  });

  el.resetStatsBtn.addEventListener('click', (e) => {
    if (e.detail > 0) el.resetStatsBtn.blur();
    handleResetStats();
  });

  el.singleHintBtn.addEventListener('click', (e) => {
    if (e.detail > 0) el.singleHintBtn.blur();
    handleRevealHint();
  });

  el.singleSkipBtn.addEventListener('click', (e) => {
    if (e.detail > 0) el.singleSkipBtn.blur();
    advanceLetter();
  });

  function onKeyDown(e) {
    if (state.mobileSettingsOpen) {
      if (e.key === 'Escape') {
        state.mobileSettingsOpen = false;
        renderMobileSettingsModal();
      }
      return;
    }
    if (isEditableTextTarget(e.target)) return;

    if (e.metaKey || e.ctrlKey || e.altKey) {
      const lower = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && (lower === 'a' || lower === 'c' || lower === 'v' || lower === 'x')) {
        e.preventDefault();
      }
      return;
    }

    if (state.difficulty === 'letters') {
      if (e.repeat) return;
      if (/^[a-zA-Z]$/.test(e.key)) {
        e.preventDefault();
        handleSingleLetterGuess(e.key);
      } else if (e.key === 'Enter' && state.singleLetterMatched && !state.settings.autoAdvance) {
        e.preventDefault();
        advanceLetter();
      }
      return;
    }

    if (e.key === 'Backspace') {
      e.preventDefault();
      return;
    }

    if (e.repeat) return;

    if (e.key === 'Enter' && state.phraseSolvedBanner && !state.settings.autoAdvance) {
      e.preventDefault();
      advancePhrase();
      return;
    }

    const currentPhrase = getCurrentPhrase();
    if (!currentPhrase || state.phraseSolvedBanner) return;

    if (
      e.key === ' ' &&
      (e.target instanceof HTMLButtonElement ||
        (e.target instanceof HTMLInputElement && e.target.type === 'checkbox'))
    ) {
      return;
    }

    if (e.key === ' ' || /^[a-zA-Z]$/.test(e.key)) {
      e.preventDefault();
      handlePhraseKeyPress(e.key);
    }
  }

  window.addEventListener('keydown', onKeyDown);

  renderSidebarControls();
  renderStage();

  return () => {
    destroyed = true;
    window.removeEventListener('keydown', onKeyDown);
    clearAdvanceTimer();
    clearRejection();
    if (drillTimerInterval !== null) window.clearInterval(drillTimerInterval);
    fetchAbort?.abort();
    if (state.mobileSettingsOpen) {
      const modalRoot = document.getElementById('modal-root');
      if (modalRoot?.querySelector('[data-train-settings-backdrop]')) {
        modalRoot.innerHTML = '';
      }
    }
  };
}
