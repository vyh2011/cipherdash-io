import { formatStopwatch } from './a1z26.js';
import { ICONS } from './icons.js';

export const LEVEL_MIN = 1;
export const LEVEL_MAX = 100;
export const LEVEL_CURVE_MAX_SECONDS = 300;
export const LEVEL_CURVE_EXPONENT = 3.1518;

function isValidBestMs(ms) {
  if (ms === null || ms === undefined || ms === '') return false;
  const num = Number(ms);
  return Number.isFinite(num) && num >= 100 && num <= 3600000;
}

/**
 * Computes player level from an 80-letter completion time in milliseconds
 * using y = 1 + 99 * (1 - x / 300)^3.1518, where x is seconds to the nearest ms.
 */
export function calculateLevelFromMs(elapsedMs) {
  if (!isValidBestMs(elapsedMs)) {
    return LEVEL_MIN;
  }
  const nearestMs = Math.round(Number(elapsedMs));
  const seconds = nearestMs / 1000;
  if (seconds >= LEVEL_CURVE_MAX_SECONDS) {
    return LEVEL_MIN;
  }
  const base = Math.max(0, 1 - seconds / LEVEL_CURVE_MAX_SECONDS);
  const raw = 1 + 99 * Math.pow(base, LEVEL_CURVE_EXPONENT);
  return Math.max(LEVEL_MIN, Math.min(LEVEL_MAX, raw));
}

export function computePlayerLevelSummary({ bestIoMs = null, bestMorseMs = null } = {}) {
  const cleanIoMs = isValidBestMs(bestIoMs) ? Math.round(Number(bestIoMs)) : null;
  const cleanMorseMs = isValidBestMs(bestMorseMs) ? Math.round(Number(bestMorseMs)) : null;

  const ioLevel = calculateLevelFromMs(cleanIoMs);
  const morseLevel = calculateLevelFromMs(cleanMorseMs);
  const highestLevel = Math.max(ioLevel, morseLevel);
  const flooredLevel = Math.max(LEVEL_MIN, Math.min(LEVEL_MAX, Math.floor(highestLevel)));
  const nextLevel = flooredLevel >= LEVEL_MAX ? LEVEL_MAX : flooredLevel + 1;
  const rawFraction = flooredLevel >= LEVEL_MAX ? 1 : highestLevel - flooredLevel;
  const progressFraction = Math.max(0, Math.min(1, rawFraction));

  let dominantMode = null;
  if (cleanIoMs !== null || cleanMorseMs !== null) {
    dominantMode = ioLevel >= morseLevel && cleanIoMs !== null ? 'a1z26' : 'morse';
  }

  return {
    bestIoMs: cleanIoMs,
    bestMorseMs: cleanMorseMs,
    ioLevel,
    morseLevel,
    highestLevel,
    flooredLevel,
    nextLevel,
    progressFraction,
    dominantMode,
  };
}

export function evaluateProfileRecordUpdate(profile, { cipherMode = 'a1z26', elapsedMs } = {}) {
  const prevSummary = computePlayerLevelSummary(profile || {});
  const cleanMs = Math.round(Number(elapsedMs));
  if (!isValidBestMs(cleanMs)) {
    return {
      changed: false,
      isNewVersionBest: false,
      leveledUp: false,
      prevFlooredLevel: prevSummary.flooredLevel,
      newFlooredLevel: prevSummary.flooredLevel,
      prevLevel: prevSummary.highestLevel,
      newLevel: prevSummary.highestLevel,
      summary: prevSummary,
    };
  }

  const isMorse = cipherMode === 'morse';
  const prevVersionBest = isMorse ? prevSummary.bestMorseMs : prevSummary.bestIoMs;
  const isNewVersionBest = prevVersionBest === null || cleanMs < prevVersionBest;

  const nextBestIoMs = !isMorse && isNewVersionBest ? cleanMs : prevSummary.bestIoMs;
  const nextBestMorseMs = isMorse && isNewVersionBest ? cleanMs : prevSummary.bestMorseMs;

  const nextSummary = computePlayerLevelSummary({
    bestIoMs: nextBestIoMs,
    bestMorseMs: nextBestMorseMs,
  });

  return {
    changed: isNewVersionBest,
    isNewVersionBest,
    leveledUp: nextSummary.flooredLevel > prevSummary.flooredLevel,
    prevFlooredLevel: prevSummary.flooredLevel,
    newFlooredLevel: nextSummary.flooredLevel,
    prevLevel: prevSummary.highestLevel,
    newLevel: nextSummary.highestLevel,
    summary: nextSummary,
  };
}

export function findUserLeaderboardRank(entries = [], uid) {
  if (!uid || !Array.isArray(entries) || entries.length === 0) {
    return null;
  }
  const idx = entries.findIndex((entry) => entry && entry.uid === uid);
  return idx >= 0 ? idx + 1 : null;
}

export function formatLeaderboardRankText(rank, bestMs) {
  if (typeof rank === 'number' && rank >= 1) {
    return `#${rank} Global`;
  }
  if (isValidBestMs(bestMs)) {
    return 'Not in Top 20';
  }
  return '—';
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Renders the circular level emblem.
 * When showRing is true, draws a glowy yellow outer arc starting at 6 o'clock (bottom)
 * and sweeping clockwise so e.g. 0.56 covers the entire left half + a tiny bit past top.
 */
export function renderLevelCircleMarkup({
  flooredLevel = 1,
  progressFraction = 0,
  showRing = true,
  size = 'sm', // 'sm' | 'md' | 'lg' | 'xl'
  numAttr = '',
} = {}) {
  const levelInt = Math.max(LEVEL_MIN, Math.min(LEVEL_MAX, Math.floor(Number(flooredLevel) || 1)));
  const pct = Math.max(0, Math.min(1, Number(progressFraction) || 0));
  const r = 20;
  const circumference = 2 * Math.PI * r;
  const dashOffset = circumference * (1 - pct);

  const ringSvg = showRing
    ? `
      <svg class="level-ring-svg" viewBox="0 0 46 46" aria-hidden="true">
        <circle
          class="level-ring-track"
          cx="23"
          cy="23"
          r="${r}"
          fill="none"
          stroke-width="3.25"
        />
        <circle
          class="level-ring-fill ${pct > 0 ? 'has-progress' : ''}"
          cx="23"
          cy="23"
          r="${r}"
          fill="none"
          stroke-width="3.25"
          stroke-linecap="round"
          stroke-dasharray="${circumference.toFixed(3)}"
          stroke-dashoffset="${dashOffset.toFixed(3)}"
          transform="rotate(90 23 23)"
        />
      </svg>
    `
    : '';

  return `
    <span class="level-circle-emblem size-${size} ${showRing ? 'with-ring' : 'no-ring'}">
      ${ringSvg}
      <span class="level-circle-core" ${numAttr}>${levelInt}</span>
    </span>
  `;
}

export function renderLevelDetailsPanelHtml({
  summary,
  ioEntries = [],
  morseEntries = [],
  uid = null,
  playerName = '',
  isLeaderboardLoading = false,
} = {}) {
  const safeSummary = summary || computePlayerLevelSummary();
  const pctWidth = Math.max(0, Math.min(100, safeSummary.progressFraction * 100));
  const pctDisplay = Math.round(pctWidth);

  const ioRank = findUserLeaderboardRank(ioEntries, uid);
  const morseRank = findUserLeaderboardRank(morseEntries, uid);

  const ioTimeText = safeSummary.bestIoMs !== null ? formatStopwatch(safeSummary.bestIoMs) : 'No run yet';
  const morseTimeText =
    safeSummary.bestMorseMs !== null ? formatStopwatch(safeSummary.bestMorseMs) : 'No run yet';

  const ioRankText =
    isLeaderboardLoading && ioRank === null
      ? 'Checking…'
      : formatLeaderboardRankText(ioRank, safeSummary.bestIoMs);
  const morseRankText =
    isLeaderboardLoading && morseRank === null
      ? 'Checking…'
      : formatLeaderboardRankText(morseRank, safeSummary.bestMorseMs);

  const nextLeftLabel = `Level ${safeSummary.flooredLevel}`;
  const nextRightLabel =
    safeSummary.flooredLevel >= LEVEL_MAX ? 'Max Level' : `Level ${safeSummary.nextLevel}`;

  return `
    <div class="level-details-split">
      <div class="level-details-left">
        <div class="level-details-emblem-wrap">
          ${renderLevelCircleMarkup({
            flooredLevel: safeSummary.flooredLevel,
            progressFraction: safeSummary.progressFraction,
            showRing: false,
            size: 'lg',
          })}
          ${
            playerName
              ? `<span class="level-details-player">${escapeHtml(playerName)}</span>`
              : ''
          }
        </div>

        <div class="level-progress-block">
          <div
            class="level-progress-track"
            role="progressbar"
            aria-label="Progress toward ${nextRightLabel}"
            aria-valuemin="0"
            aria-valuemax="100"
            aria-valuenow="${pctDisplay}"
          >
            <div class="level-progress-fill" style="width:${pctWidth.toFixed(2)}%;"></div>
          </div>
          <div class="level-progress-labels tabular-nums">
            <span class="level-progress-cur">${nextLeftLabel}</span>
            <span class="level-progress-pct">${pctDisplay}%</span>
            <span class="level-progress-next">${nextRightLabel}</span>
          </div>
        </div>
      </div>

      <div class="level-details-right">
        <div class="level-version-card is-io" data-level-version="io">
          <div class="level-version-head">
            <span class="level-version-badge is-io">A1Z26</span>
            <span class="level-version-name">CipherDash.IO</span>
          </div>
          <div class="level-version-metrics">
            <div class="level-version-metric">
              <span class="level-metric-label">Best Time</span>
              <span class="level-metric-value font-mono tabular-nums ${safeSummary.bestIoMs === null ? 'is-empty' : ''}">${ioTimeText}</span>
            </div>
            <div class="level-version-metric">
              <span class="level-metric-label">Global Leaderboard</span>
              <span class="level-metric-value tabular-nums ${ioRank !== null ? 'is-ranked' : ''}">${escapeHtml(ioRankText)}</span>
            </div>
          </div>
        </div>

        <div class="level-version-card is-morse" data-level-version="morse">
          <div class="level-version-head">
            <span class="level-version-badge is-morse">MORSE</span>
            <span class="level-version-name"><strong>CipherDash</strong> <span class="font-mono" style="font-weight:400;">Morse</span></span>
          </div>
          <div class="level-version-metrics">
            <div class="level-version-metric">
              <span class="level-metric-label">Best Time</span>
              <span class="level-metric-value font-mono tabular-nums ${safeSummary.bestMorseMs === null ? 'is-empty' : ''}">${morseTimeText}</span>
            </div>
            <div class="level-version-metric">
              <span class="level-metric-label">Global Leaderboard</span>
              <span class="level-metric-value tabular-nums ${morseRank !== null ? 'is-ranked' : ''}">${escapeHtml(morseRankText)}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function closeLevelDetailsModal() {
  const modalRoot = document.getElementById('modal-root');
  const existing = modalRoot?.querySelector('[data-level-modal-backdrop]');
  if (existing) {
    existing.remove();
  }
}

export function openLevelDetailsModal({
  summary,
  ioEntries = [],
  morseEntries = [],
  uid = null,
  playerName = '',
  isLeaderboardLoading = false,
} = {}) {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return null;

  closeLevelDetailsModal();

  const dialog = document.createElement('div');
  dialog.id = 'level-details-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'level-details-title');
  dialog.className = 'modal-backdrop level-modal-backdrop';
  dialog.dataset.levelModalBackdrop = '1';

  const updateContent = (nextProps = {}) => {
    const bodyEl = dialog.querySelector('[data-level-modal-body]');
    if (!bodyEl) return;
    bodyEl.innerHTML = renderLevelDetailsPanelHtml({
      summary,
      ioEntries,
      morseEntries,
      uid,
      playerName,
      isLeaderboardLoading,
      ...nextProps,
    });
  };

  dialog.innerHTML = `
    <div class="modal-panel level-details-modal-panel" data-level-modal-panel>
      <div class="modal-header level-modal-header">
        <div>
          <h2 id="level-details-title" class="modal-title">Player Level &amp; Personal Bests</h2>
          <p class="modal-subtitle">Shared across CipherDash.IO and CipherDash Morse using your fastest time</p>
        </div>
        <button type="button" class="soft-btn" aria-label="Close level details" data-level-modal-close>
          ${ICONS.x()}
          <span>Close</span>
        </button>
      </div>
      <div data-level-modal-body>
        ${renderLevelDetailsPanelHtml({
          summary,
          ioEntries,
          morseEntries,
          uid,
          playerName,
          isLeaderboardLoading,
        })}
      </div>
    </div>
  `;

  const onEsc = (e) => {
    if (e.key === 'Escape') {
      closeWithCleanup();
    }
  };
  const closeWithCleanup = () => {
    window.removeEventListener('keydown', onEsc);
    dialog.remove();
  };

  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) closeWithCleanup();
  });
  dialog.querySelector('[data-level-modal-close]')?.addEventListener('click', closeWithCleanup);
  window.addEventListener('keydown', onEsc);

  modalRoot.appendChild(dialog);
  dialog.querySelector('[data-level-modal-close]')?.focus();

  return {
    update: updateContent,
    close: closeWithCleanup,
    isOpen: () => dialog.isConnected,
  };
}

let activeCelebrationCleanup = null;

export function stopLevelUpCelebration() {
  if (typeof activeCelebrationCleanup === 'function') {
    activeCelebrationCleanup();
    activeCelebrationCleanup = null;
  }
}

export function playLevelUpCelebration({
  prevFlooredLevel = 1,
  newFlooredLevel = 2,
  progressFraction = 0,
} = {}) {
  if (typeof document === 'undefined') return () => {};
  stopLevelUpCelebration();

  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const overlay = document.createElement('div');
  overlay.id = 'level-up-overlay';
  overlay.setAttribute('data-testid', 'level-up-overlay');
  overlay.setAttribute('role', 'status');
  overlay.setAttribute('aria-live', 'polite');
  overlay.className = 'level-up-overlay';

  const startNum = Math.max(LEVEL_MIN, Math.floor(Number(prevFlooredLevel) || 1));
  const targetNum = Math.max(startNum, Math.floor(Number(newFlooredLevel) || startNum));

  overlay.innerHTML = `
    <div class="level-up-backdrop-glow" aria-hidden="true"></div>
    <div class="level-up-stage">
      <div class="level-up-heading" data-level-up-heading>Level Up!</div>
      <div class="level-up-icon-spinner" data-level-up-spinner>
        ${renderLevelCircleMarkup({
          flooredLevel: reducedMotion ? targetNum : startNum,
          progressFraction: reducedMotion ? progressFraction : 0,
          showRing: true,
          size: 'xl',
          numAttr: 'data-level-up-num="1"',
        })}
      </div>
      <div class="level-up-sub" data-level-up-sub>Level ${targetNum}</div>
    </div>
  `;

  document.body.appendChild(overlay);

  const numEl = overlay.querySelector('[data-level-up-num]');
  const ringFillEl = overlay.querySelector('.level-ring-fill');
  const timers = [];
  let finished = false;

  const cleanup = () => {
    if (finished) return;
    finished = true;
    for (const id of timers) window.clearTimeout(id);
    window.removeEventListener('keydown', onKey);
    overlay.remove();
    if (activeCelebrationCleanup === cleanup) {
      activeCelebrationCleanup = null;
    }
  };

  const onKey = (e) => {
    if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
      cleanup();
    }
  };

  overlay.addEventListener('click', cleanup);
  window.addEventListener('keydown', onKey);

  if (reducedMotion) {
    overlay.classList.add('is-revealed');
    timers.push(window.setTimeout(() => {
      overlay.classList.add('is-fading-out');
      timers.push(window.setTimeout(cleanup, 260));
    }, 1500));
  } else {
    // Mid-spin flip to the new leveled-up number and fractional ring
    timers.push(window.setTimeout(() => {
      if (numEl) numEl.textContent = String(targetNum);
      if (ringFillEl) {
        const r = 20;
        const c = 2 * Math.PI * r;
        const pct = Math.max(0, Math.min(1, Number(progressFraction) || 0));
        ringFillEl.setAttribute('stroke-dashoffset', (c * (1 - pct)).toFixed(3));
        ringFillEl.classList.toggle('has-progress', pct > 0);
      }
    }, 780));

    // Spin stops around 1400ms -> reveal "Level Up!" above and "Level #" below
    timers.push(window.setTimeout(() => {
      overlay.classList.add('is-revealed');
    }, 1360));

    // Fade out cleanly after displaying the revealed leveled-up icon
    timers.push(window.setTimeout(() => {
      overlay.classList.add('is-fading-out');
      timers.push(window.setTimeout(cleanup, 360));
    }, 2850));
  }

  activeCelebrationCleanup = cleanup;
  return cleanup;
}
