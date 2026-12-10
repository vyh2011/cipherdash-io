import {
  ALPHABET,
  SPEEDRUN_PHRASE_COUNT,
  SPEEDRUN_TOTAL_LETTERS,
  computeLetterAvgMs,
  countPhraseLetters,
  countSessionLetters,
  evaluateArcadeKeystroke,
  formatStopwatch,
  letterToNumber,
  parseCipherWords,
  resolveRaceOutcome,
  validateSpeedrunPhrases,
} from './a1z26.js';
import {
  createUnderlineBoard,
  renderAlphabetReferenceBar,
  renderMobileTouchKeypad,
  spawnSparkBurst,
} from './board.js';
import {
  MAX_LEADERBOARD_ENTRIES,
  MIN_LEADERBOARD_ACCURACY,
  extractGoogleFirstName,
  getCurrentGlobalUser,
  recordUserSpeedrunTime,
  submitGlobalLeaderboardScore,
} from './globalLeaderboard.js';
import { ICONS } from './icons.js';
import { renderLeaderboardView } from './leaderboardView.js';
import { playLevelUpCelebration, renderLevelCircleMarkup } from './levelSystem.js';
import { letterToMorse, parseMorseWords } from './morse.js';
import {
  buildRoomInviteUrl,
  connectRaceRoom,
  generateRoomCode,
  isLeaderboardRunEligible,
  normalizeRoomCode,
  sanitizePlayerHandle,
  shouldShowRoomBeginnerKey,
  validateRemoteRacePhrases,
} from './raceClient.js';
import { playFeedbackTone } from './sound.js';
import { loadPlayerName, savePlayerName } from './storage.js';
import { generateSpeedrunSession } from './wordGenerator.js';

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

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function beginnerTagHtml(enabled) {
  return enabled === false
    ? ' <span class="expert-mode-tag">(Expert Mode)</span>'
    : ' <span class="beginner-mode-tag">(Using Beginner Mode)</span>';
}

function resolveRemoteBeginnerMode(expertFlag, beginnerFlag, fallback = true) {
  if (typeof expertFlag === 'boolean') return !expertFlag;
  if (typeof beginnerFlag === 'boolean') return beginnerFlag;
  return fallback;
}

function createEmptyOpponent(id, name, beginnerMode = true) {
  return {
    id,
    name: sanitizePlayerHandle(name, 'Opponent'),
    connected: true,
    beginnerMode: Boolean(beginnerMode),
    phraseIndex: 0,
    matchedChars: 0,
    matchedInput: '',
    totalChars: 0,
    completedPhrases: 0,
    elapsedMs: 0,
    elapsedSyncedAt: Date.now(),
    rejection: null,
    finishedMs: null,
    finishedFirst: false,
    accuracy: null,
    charsPerSec: null,
    lastSeenAt: Date.now(),
  };
}

export function mountSpeedrunMode(
  container,
  {
    cipherMode = 'a1z26',
    getLeaderboardState,
    getPlayerLevelSummary,
    onUserProfileUpdated,
    onRefreshLeaderboard,
    onLeaderboardUpdated,
    autoStart = false,
    initialRoomCode = '',
    openRaceModal = false,
    openRaceTab = null,
    onActiveChange,
    onFocusModeChange,
    onLobbyAmbientChange,
  }
) {
  const isMorse = cipherMode === 'morse';
  const parseWordsForMode = (text) => (isMorse ? parseMorseWords(text) : parseCipherWords(text));
  const getCodeForLetter = (letter) =>
    isMorse ? (letterToMorse(letter) ?? '·') : (letterToNumber(letter) ?? 1);
  const cleanInitialRoom = normalizeRoomCode(initialRoomCode);
  const initialTab =
    cleanInitialRoom.length >= 4
      ? 'join'
      : openRaceTab === 'join' || openRaceTab === 'create'
        ? openRaceTab
        : 'create';

  const state = {
    // 'IDLE' | 'LOADING' | 'READY' | 'SOLO_COUNTDOWN' | 'RUNNING' | 'COMPLETED' | 'ROOM_CONNECTING' | 'ROOM_LOBBY' | 'ROOM_COUNTDOWN'
    stage: 'IDLE',
    raceMode: 'solo', // 'solo' | 'room'
    genError: null,
    roomError: null,
    session: null,
    phraseIndex: 0,
    matchedInput: '',
    elapsedMs: 0,
    splits: [],
    totalKeystrokes: 0,
    correctKeystrokes: 0,
    letterTotalKeystrokes: 0,
    letterCorrectKeystrokes: 0,
    letterTimings: {},
    rejection: null,
    rejectionSeq: 0,
    playerName: loadPlayerName(),
    joinCodeInput: cleanInitialRoom,
    raceModalOpen: cleanInitialRoom.length >= 4 ? false : Boolean(openRaceModal),
    raceModalTab: initialTab,
    soloCountdownSeconds: 3,
    isSubmittingGlobal: false,
    saveError: null,
    savedRank: null,
    savedPlayerName: null,
    savedEntryId: null,
    levelUpdateResult: null,
    levelRecordedRunKey: null,
    room: null, // { code, role, status, raceId, countdownSeconds, copiedKind, selfExpertMode, opponent, hostAlert }
  };

  let timerStart = null;
  let lastPhraseStart = null;
  let lastLetterReadyAt = null;
  let rafId = null;
  let rejectionTimer = null;
  let fetchAbort = null;
  let preloadAbort = null;
  let preloadedSession = null;
  let preloadPromise = null;
  let raceConn = null;
  let raceConnectAbort = null;
  let joinRetryTimer = null;
  let presenceCheckTimer = null;
  let countdownInterval = null;
  let soloCountdownInterval = null;
  let copiedResetTimer = null;
  let progressThrottleTimer = null;
  let progressHeartbeatTimer = null;
  let spectateClockTimer = null;
  let lastProgressSentAt = 0;
  let destroyed = false;

  let activeBoardCtrl = null;
  let previewBoardCtrl = null;
  let spectateBoardCtrl = null;
  let spectateLayoutMode = '';
  let lastProgressPhraseIdx = 0;
  let lastOppCompleted = 0;
  let lastSelfCompleted = 0;
  let lastCelebratedRunKey = '';

  container.innerHTML = `
    <div class="speedrun-root">
      <section aria-label="Speedrun Challenge Arena" class="game-card speedrun-arena is-compact" data-sr-arena>
        <div class="stopwatch-header" data-sr-stopwatch-header></div>
        <div aria-label="Phrase progress" data-testid="speedrun-progress-bars" class="speedrun-progress-bars hidden" data-sr-bars></div>
        <div class="speedrun-body-host" data-sr-body></div>
      </section>
      <div class="speedrun-leaderboard-slot" data-sr-leaderboard></div>
    </div>
  `;

  const el = {
    root: container.querySelector('.speedrun-root'),
    arena: container.querySelector('[data-sr-arena]'),
    stopwatchHeader: container.querySelector('[data-sr-stopwatch-header]'),
    bars: container.querySelector('[data-sr-bars]'),
    body: container.querySelector('[data-sr-body]'),
    leaderboardSlot: container.querySelector('[data-sr-leaderboard]'),
  };

  function syncFocusAndActive() {
    const s = state.stage;
    const active =
      s === 'LOADING' ||
      s === 'READY' ||
      s === 'SOLO_COUNTDOWN' ||
      s === 'RUNNING' ||
      s === 'ROOM_COUNTDOWN';
    const focus =
      s === 'LOADING' ||
      s === 'READY' ||
      s === 'SOLO_COUNTDOWN' ||
      s === 'RUNNING' ||
      s === 'ROOM_CONNECTING' ||
      s === 'ROOM_LOBBY' ||
      s === 'ROOM_COUNTDOWN' ||
      (s === 'IDLE' && state.raceModalOpen);
    const lobbyAmbient = s === 'ROOM_LOBBY';
    onActiveChange?.(active);
    onFocusModeChange?.(focus);
    onLobbyAmbientChange?.(lobbyAmbient);
  }

  function setStage(nextStage) {
    state.stage = nextStage;
    syncFocusAndActive();
  }

  function stopTimerLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function startTimerLoop() {
    stopTimerLoop();
    const tick = () => {
      if (destroyed) return;
      if (timerStart !== null) {
        state.elapsedMs = performance.now() - timerStart;
        const sw = el.stopwatchHeader.querySelector('[data-testid="speedrun-stopwatch"]');
        if (sw) sw.textContent = formatStopwatch(state.elapsedMs);
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  function clearRejection() {
    if (rejectionTimer !== null) {
      window.clearTimeout(rejectionTimer);
      rejectionTimer = null;
    }
    state.rejection = null;
  }

  function clearSoloTimers() {
    if (soloCountdownInterval !== null) {
      window.clearInterval(soloCountdownInterval);
      soloCountdownInterval = null;
    }
  }

  function clearRoomTimers() {
    if (joinRetryTimer !== null) {
      window.clearInterval(joinRetryTimer);
      joinRetryTimer = null;
    }
    if (presenceCheckTimer !== null) {
      window.clearInterval(presenceCheckTimer);
      presenceCheckTimer = null;
    }
    if (countdownInterval !== null) {
      window.clearInterval(countdownInterval);
      countdownInterval = null;
    }
    if (progressThrottleTimer !== null) {
      window.clearTimeout(progressThrottleTimer);
      progressThrottleTimer = null;
    }
    if (progressHeartbeatTimer !== null) {
      window.clearInterval(progressHeartbeatTimer);
      progressHeartbeatTimer = null;
    }
    if (spectateClockTimer !== null) {
      window.clearInterval(spectateClockTimer);
      spectateClockTimer = null;
    }
  }

  function teardownRoom() {
    clearRoomTimers();
    spectateBoardCtrl = null;
    spectateLayoutMode = '';
    raceConnectAbort?.abort();
    raceConnectAbort = null;
    if (raceConn) {
      raceConn.destroy();
      raceConn = null;
    }
    state.room = null;
    state.raceMode = 'solo';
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
    updateActiveBoard();
    rejectionTimer = window.setTimeout(() => {
      state.rejection = null;
      rejectionTimer = null;
      if (!destroyed && state.stage === 'RUNNING') {
        updateActiveBoard();
      }
    }, 380);
  }

  function isValidSpeedrunSession(data) {
    if (!data?.phrases || data.phrases.length !== SPEEDRUN_PHRASE_COUNT) return false;
    return validateSpeedrunPhrases(data.phrases.map((p) => p.plain)).valid;
  }

  function startBackgroundPreload() {
    if (preloadedSession && isValidSpeedrunSession(preloadedSession)) {
      return Promise.resolve(preloadedSession);
    }
    preloadedSession = null;
    if (preloadPromise) return preloadPromise;

    const controller = new AbortController();
    preloadAbort = controller;

    preloadPromise = generateSpeedrunSession({ cipherMode })
      .then((data) => {
        if (destroyed || !isValidSpeedrunSession(data)) {
          return null;
        }
        preloadedSession = data;
        return data;
      })
      .catch(() => null)
      .finally(() => {
        if (preloadAbort === controller) {
          preloadPromise = null;
        }
      });

    return preloadPromise;
  }

  function getAccuracyPct() {
    // Letter accuracy strictly excludes spaces
    return state.letterTotalKeystrokes > 0
      ? Math.min(
          100,
          Math.round((state.letterCorrectKeystrokes / state.letterTotalKeystrokes) * 1000) / 10
        )
      : 100;
  }

  function getSessionTotalLetters() {
    if (!state.session?.phrases) return 0;
    return countSessionLetters(state.session.phrases);
  }

  function getMyProgressSnapshot() {
    const selfExpert = Boolean(state.room?.selfExpertMode);
    if (!state.session?.phrases) {
      return {
        phraseIndex: 0,
        matchedChars: 0,
        totalChars: 0,
        completedPhrases: 0,
        matchedInput: '',
        elapsedMs: 0,
        accuracy: 100,
        rejection: null,
        expertMode: selfExpert,
        beginnerMode: !selfExpert,
      };
    }
    let matchedBefore = 0;
    for (let i = 0; i < state.phraseIndex; i++) {
      const p = state.session.phrases[i];
      matchedBefore += p ? (Number.isFinite(p.letterCount) ? p.letterCount : countPhraseLetters(p.plain)) : 0;
    }
    const totalLetters = getSessionTotalLetters();
    const matchedCurrentLetters = state.matchedInput.replace(/[^A-Z]/g, '').length;
    const matchedChars =
      state.stage === 'COMPLETED'
        ? totalLetters
        : Math.min(totalLetters, matchedBefore + matchedCurrentLetters);
    const completedPhrases =
      state.stage === 'COMPLETED' ? state.session.phrases.length : state.phraseIndex;
    return {
      phraseIndex: state.phraseIndex,
      matchedChars,
      totalChars: totalLetters,
      completedPhrases,
      matchedInput: state.matchedInput,
      elapsedMs: Math.round(state.elapsedMs),
      accuracy: getAccuracyPct(),
      rejection: state.rejection,
      expertMode: selfExpert,
      beginnerMode: !selfExpert,
    };
  }

  function publishLiveProgress(force = false) {
    if (state.raceMode !== 'room' || !raceConn || !state.room) return;
    const sendNow = () => {
      const latest = getMyProgressSnapshot();
      lastProgressSentAt = performance.now();
      raceConn?.publish('race:progress', {
        raceId: state.room?.raceId,
        ...latest,
      });
    };

    if (force) {
      if (progressThrottleTimer !== null) {
        window.clearTimeout(progressThrottleTimer);
        progressThrottleTimer = null;
      }
      sendNow();
      return;
    }

    const elapsedSinceLast = performance.now() - lastProgressSentAt;
    if (elapsedSinceLast >= 55) {
      if (progressThrottleTimer !== null) {
        window.clearTimeout(progressThrottleTimer);
        progressThrottleTimer = null;
      }
      sendNow();
    } else if (progressThrottleTimer === null) {
      progressThrottleTimer = window.setTimeout(() => {
        progressThrottleTimer = null;
        if (!destroyed && state.raceMode === 'room' && state.stage === 'RUNNING') {
          sendNow();
        }
      }, Math.max(18, 55 - elapsedSinceLast));
    }
  }

  function startProgressHeartbeatLoop() {
    if (progressHeartbeatTimer !== null) {
      window.clearInterval(progressHeartbeatTimer);
      progressHeartbeatTimer = null;
    }
    if (state.raceMode !== 'room' || !state.room) return;
    progressHeartbeatTimer = window.setInterval(() => {
      if (destroyed || state.raceMode !== 'room' || state.stage !== 'RUNNING') {
        if (progressHeartbeatTimer !== null) {
          window.clearInterval(progressHeartbeatTimer);
          progressHeartbeatTimer = null;
        }
        return;
      }
      publishLiveProgress(false);
    }, 650);
  }

  function renderHeaderAndBars() {
    const isSessionActive =
      state.stage === 'READY' ||
      state.stage === 'SOLO_COUNTDOWN' ||
      state.stage === 'RUNNING' ||
      state.stage === 'COMPLETED' ||
      state.stage === 'ROOM_COUNTDOWN';
    const isExpandedStage =
      state.stage === 'LOADING' ||
      state.stage === 'READY' ||
      state.stage === 'SOLO_COUNTDOWN' ||
      state.stage === 'RUNNING' ||
      state.stage === 'ROOM_CONNECTING' ||
      state.stage === 'ROOM_COUNTDOWN';

    const oppFinishedDuringRun =
      state.raceMode === 'room' &&
      state.stage === 'RUNNING' &&
      Boolean(state.room?.opponent && state.room.opponent.finishedMs !== null);

    el.root?.classList.toggle('is-lobby-stage', state.stage === 'ROOM_LOBBY');
    el.arena.classList.toggle('is-compact', !isExpandedStage);
    el.arena.classList.toggle('is-expanded', isExpandedStage);
    el.arena.classList.toggle('is-lobby', state.stage === 'ROOM_LOBBY');
    el.arena.classList.toggle('is-opp-finished', oppFinishedDuringRun);

    const statusText =
      state.stage === 'IDLE'
        ? 'Solo 3s countdown or 1v1 live race'
        : state.stage === 'LOADING'
          ? `Preparing ${SPEEDRUN_PHRASE_COUNT}-phrase run…`
          : state.stage === 'ROOM_CONNECTING'
            ? `Connecting to room ${state.room?.code ?? ''}…`
            : state.stage === 'ROOM_LOBBY'
              ? `1v1 Live Room · Code ${state.room?.code ?? ''}`
              : state.stage === 'ROOM_COUNTDOWN'
                ? `Race starting in ${state.room?.countdownSeconds ?? 3}…`
                : state.stage === 'READY'
                  ? 'Confirm readiness to start countdown'
                  : state.stage === 'SOLO_COUNTDOWN'
                    ? `Starting in ${state.soloCountdownSeconds}…`
                    : state.stage === 'RUNNING'
                      ? state.raceMode === 'room'
                        ? '1v1 Live Race active'
                        : 'Clock running'
                      : 'Run complete';

    const showHeaderLeaveRoom =
      state.raceMode === 'room' &&
      (state.stage === 'ROOM_CONNECTING' ||
        state.stage === 'ROOM_COUNTDOWN' ||
        state.stage === 'RUNNING');

    el.stopwatchHeader.innerHTML = `
      <div class="stopwatch-left">
        <div
          aria-label="Speedrun Stopwatch"
          data-testid="speedrun-stopwatch"
          class="stopwatch-readout ${
            state.stage === 'RUNNING'
              ? 'is-running'
              : state.stage === 'COMPLETED'
                ? 'is-completed'
                : ''
          }"
        >${formatStopwatch(state.elapsedMs)}</div>
        <span class="stopwatch-status-label">${escapeHtml(statusText)}</span>
      </div>
      ${
        isSessionActive && state.session
          ? `
        <div class="stopwatch-right">
          <div class="speedrun-progress-meta tabular-nums">
            <span style="font-weight:700;color:var(--text-primary);">
              Phrase ${state.stage === 'COMPLETED' ? SPEEDRUN_PHRASE_COUNT : state.phraseIndex + 1} of ${SPEEDRUN_PHRASE_COUNT}
            </span>
            <span style="margin:0 0.375rem;" aria-hidden="true">·</span>
            <span style="font-weight:600;">Accuracy ${getAccuracyPct().toFixed(0)}%</span>
          </div>
          ${
            state.stage !== 'COMPLETED'
              ? `<button type="button" class="soft-btn" data-sr-abort>${showHeaderLeaveRoom ? 'Leave Room' : 'Abort Run'}</button>`
              : ''
          }
        </div>
      `
          : showHeaderLeaveRoom
            ? `
        <div class="stopwatch-right">
          <button type="button" class="soft-btn" data-sr-abort>Leave Room</button>
        </div>
      `
            : ''
      }
    `;

    el.stopwatchHeader.querySelector('[data-sr-abort]')?.addEventListener('click', (e) => {
      if (e.detail > 0) e.currentTarget.blur();
      abortRun();
    });

    if (state.stage === 'RUNNING' && state.session) {
      const newlyDoneIdx = state.phraseIndex > lastProgressPhraseIdx ? state.phraseIndex - 1 : -1;
      lastProgressPhraseIdx = state.phraseIndex;
      el.bars.classList.remove('hidden');
      el.bars.innerHTML = state.session.phrases
        .map(
          (_, idx) => `
          <div class="progress-segment ${
            idx < state.phraseIndex
              ? `is-done${idx === newlyDoneIdx ? ' animate-segment-done' : ''}`
              : idx === state.phraseIndex
                ? 'is-current'
                : ''
          }"></div>
        `
        )
        .join('');
    } else {
      lastProgressPhraseIdx = 0;
      el.bars.classList.add('hidden');
      el.bars.innerHTML = '';
    }
  }

  function renderLeaderboardSection() {
    const showLeaderboard = state.stage === 'IDLE' || state.stage === 'COMPLETED';
    el.leaderboardSlot.classList.toggle('hidden', !showLeaderboard);
    if (!showLeaderboard) {
      el.leaderboardSlot.classList.remove('is-context-slot');
      return;
    }

    const focusEntryId =
      state.stage === 'COMPLETED' && state.savedEntryId ? state.savedEntryId : null;
    el.leaderboardSlot.classList.toggle('is-context-slot', Boolean(focusEntryId));

    const lb = getLeaderboardState?.() || {
      entries: [],
      isLoading: false,
      error: null,
      currentUser: null,
    };

    renderLeaderboardView(el.leaderboardSlot, {
      entries: lb.entries,
      highlightEntryId: state.savedEntryId,
      focusEntryId,
      maxEntries: MAX_LEADERBOARD_ENTRIES,
      isLoading: lb.isLoading,
      error: lb.error,
      onRefresh: () => onRefreshLeaderboard?.(),
      compact: true,
      cipherMode,
    });
  }

  function updateOpponentBanner() {
    if (state.raceMode !== 'room' || !state.room) return;
    const banner = el.body.querySelector('[data-sr-opponent-strip]');
    const finishedAlert = el.body.querySelector('[data-sr-opp-finished-alert]');
    if (!banner) return;

    const myName = sanitizePlayerHandle(
      state.playerName,
      state.room.role === 'host' ? 'Host' : 'Challenger'
    );
    const mySnap = getMyProgressSnapshot();
    const myPct = mySnap.totalChars > 0 ? Math.round((mySnap.matchedChars / mySnap.totalChars) * 100) : 0;
    const selfHopped = mySnap.completedPhrases > lastSelfCompleted;
    lastSelfCompleted = mySnap.completedPhrases;

    const opp = state.room.opponent;
    const oppTotal = opp?.totalChars || mySnap.totalChars || 1;
    const oppPct = opp
      ? opp.finishedMs !== null
        ? 100
        : Math.min(100, Math.round((opp.matchedChars / oppTotal) * 100))
      : 0;
    const oppDoneCount = opp?.completedPhrases ?? 0;
    const oppHopped = oppDoneCount > lastOppCompleted;
    lastOppCompleted = oppDoneCount;
    const oppFinishedFirst = Boolean(opp && opp.finishedMs !== null);
    const oppStatus = !opp
      ? 'No opponent'
      : oppFinishedFirst
        ? `FINISHED! ${formatStopwatch(opp.finishedMs)}`
        : !opp.connected
          ? 'Disconnected'
          : `Phrase ${Math.min(SPEEDRUN_PHRASE_COUNT, opp.phraseIndex + 1)}/${SPEEDRUN_PHRASE_COUNT} · ${oppPct}%`;

    banner.innerHTML = `
      <div class="race-racer-pill is-self ${selfHopped ? 'animate-racer-hop' : ''}">
        <div class="race-racer-top">
          <span class="race-racer-name">${escapeHtml(myName)} (You)</span>
          <span class="race-racer-stat tabular-nums">Phrase ${Math.min(SPEEDRUN_PHRASE_COUNT, state.phraseIndex + 1)}/${SPEEDRUN_PHRASE_COUNT} · ${myPct}%</span>
        </div>
        <div class="race-mini-track">
          <div class="race-mini-fill is-self" style="width:${myPct}%;"></div>
        </div>
      </div>
      <div class="race-racer-pill is-opponent ${oppFinishedFirst ? 'is-finished-alert' : ''} ${opp && !opp.connected ? 'is-offline' : ''} ${oppHopped ? 'animate-racer-hop' : ''}">
        <div class="race-racer-top">
          <span class="race-racer-name">${escapeHtml(opp?.name ?? 'Opponent')}${beginnerTagHtml(opp?.beginnerMode)}</span>
          <span class="race-racer-stat tabular-nums">${escapeHtml(oppStatus)}</span>
        </div>
        <div class="race-mini-track">
          <div class="race-mini-fill is-opponent ${oppFinishedFirst ? 'is-finished-alert' : ''}" style="width:${oppPct}%;"></div>
        </div>
      </div>
    `;

    if (finishedAlert) {
      if (oppFinishedFirst && opp) {
        finishedAlert.classList.remove('hidden');
        finishedAlert.innerHTML = `
          <div class="race-opp-alert-box animate-status-shake" role="status">
            ${ICONS.flag('#FFFFFF')}
            <span><strong>${escapeHtml(opp.name)}</strong> finished first in <span class="font-mono tabular-nums">${formatStopwatch(opp.finishedMs)}</span> — finish your phrases!</span>
          </div>
        `;
      } else {
        finishedAlert.classList.add('hidden');
        finishedAlert.innerHTML = '';
      }
    }
  }

  function getEstimatedOppElapsedMs(opp) {
    if (!opp) return 0;
    if (opp.finishedMs !== null) return opp.finishedMs;
    const base = Number(opp.elapsedMs) || 0;
    if (!opp.connected) return base;
    const drift = Math.max(0, Date.now() - (opp.elapsedSyncedAt || Date.now()));
    return base + Math.min(drift, 3500);
  }

  function updateSpectateScreen() {
    if (state.raceMode !== 'room' || !state.room || state.stage !== 'COMPLETED') return;
    const opp = state.room.opponent;
    if (!opp || opp.finishedMs !== null || !state.session) return;

    const spectateHost = el.body.querySelector('[data-sr-spectate-window]');
    if (!spectateHost) return;

    const oppName = opp.name;
    const myName = sanitizePlayerHandle(
      state.playerName,
      state.room.role === 'host' ? 'Host' : 'Challenger'
    );
    const totalChars = getSessionTotalLetters();
    const oppTotal = opp.totalChars || totalChars || 1;
    const oppPct = Math.min(100, Math.round((opp.matchedChars / oppTotal) * 100));
    const oppPhraseIdx = Math.max(
      0,
      Math.min(state.session.phrases.length - 1, Number(opp.phraseIndex) || 0)
    );
    const phraseObj = state.session.phrases[oppPhraseIdx];
    const oppMatchedInput = String(opp.matchedInput || '');
    const oppEstMs = getEstimatedOppElapsedMs(opp);
    const oppAcc = Number.isFinite(Number(opp.accuracy)) ? Number(opp.accuracy) : 100;

    const swEl = spectateHost.querySelector('[data-spectate-stopwatch]');
    if (swEl) swEl.textContent = formatStopwatch(oppEstMs);

    const metaEl = spectateHost.querySelector('[data-spectate-meta]');
    if (metaEl) {
      metaEl.textContent = `Phrase ${oppPhraseIdx + 1} of ${SPEEDRUN_PHRASE_COUNT} · Accuracy ${oppAcc.toFixed(0)}%`;
    }

    const oppPctEl = spectateHost.querySelector('[data-spectate-opp-stat]');
    if (oppPctEl) {
      oppPctEl.textContent = opp.connected
        ? `Phrase ${oppPhraseIdx + 1}/${SPEEDRUN_PHRASE_COUNT} · ${oppPct}%`
        : 'Disconnected';
    }

    const oppBarEl = spectateHost.querySelector('[data-spectate-opp-fill]');
    if (oppBarEl) {
      oppBarEl.style.width = `${oppPct}%`;
    }

    const barsEl = spectateHost.querySelector('[data-spectate-bars]');
    if (barsEl) {
      barsEl.innerHTML = state.session.phrases
        .map(
          (_, idx) => `
          <div class="progress-segment ${
            idx < oppPhraseIdx ? 'is-done' : idx === oppPhraseIdx ? 'is-current' : ''
          }"></div>
        `
        )
        .join('');
    }

    if (phraseObj && spectateBoardCtrl) {
      const nextExpected =
        oppMatchedInput.length < phraseObj.plain.length
          ? phraseObj.plain[oppMatchedInput.length]
          : null;
      spectateBoardCtrl.setWords(parseWordsForMode(phraseObj.plain), {
        matchedCount: oppMatchedInput.length,
        rejection: opp.rejection || null,
        showActiveCursor: true,
        nextIsSpace: nextExpected === ' ',
      });

      const statusEl = spectateHost.querySelector('[data-spectate-status]');
      if (statusEl) {
        if (!opp.connected) {
          statusEl.innerHTML = '<span style="color:var(--red-600);">Opponent disconnected</span>';
        } else if (opp.rejection?.reason === 'need_space') {
          statusEl.innerHTML =
            '<span style="color:var(--red-600);">Waiting for Spacebar…</span>';
        } else if (opp.rejection) {
          statusEl.innerHTML = `<span style="color:var(--red-600);">Missed ${escapeHtml(opp.rejection.letter)}</span>`;
        } else if (nextExpected === ' ') {
          statusEl.innerHTML =
            '<span style="color:var(--blue-700);">Word complete · Press Spacebar next</span>';
        } else {
          statusEl.innerHTML = `<span class="tabular-nums" style="color:var(--text-secondary);">${oppMatchedInput.length} / ${phraseObj.plain.length} matched</span>`;
        }
      }

      const wordCountEl = spectateHost.querySelector('[data-spectate-wordcount]');
      if (wordCountEl) {
        wordCountEl.textContent = `${phraseObj.wordCount} words`;
      }
    }

    const selfBarLabel = spectateHost.querySelector('[data-spectate-self-stat]');
    if (selfBarLabel) {
      selfBarLabel.textContent = `${myName} · Finished ${formatStopwatch(state.elapsedMs)}`;
    }

    const beginnerNoteEl = spectateHost.querySelector('[data-spectate-beginner-strip]');
    if (beginnerNoteEl) {
      beginnerNoteEl.classList.toggle('hidden', !opp.beginnerMode);
    }
  }

  function startSpectateClockLoop() {
    if (spectateClockTimer !== null) {
      window.clearInterval(spectateClockTimer);
      spectateClockTimer = null;
    }
    spectateClockTimer = window.setInterval(() => {
      if (
        destroyed ||
        state.stage !== 'COMPLETED' ||
        state.raceMode !== 'room' ||
        !state.room?.opponent ||
        state.room.opponent.finishedMs !== null
      ) {
        if (spectateClockTimer !== null) {
          window.clearInterval(spectateClockTimer);
          spectateClockTimer = null;
        }
        return;
      }
      const swEl = el.body.querySelector('[data-spectate-stopwatch]');
      if (swEl) {
        swEl.textContent = formatStopwatch(getEstimatedOppElapsedMs(state.room.opponent));
      }
    }, 100);
  }

  function updateCompletedRaceBanner() {
    if (state.raceMode !== 'room' || !state.room) return;
    const vsSlot = el.body.querySelector('[data-sr-vs-result]');
    if (!vsSlot) return;

    const opp = state.room.opponent;
    const myName = sanitizePlayerHandle(
      state.playerName,
      state.room.role === 'host' ? 'Host' : 'Challenger'
    );
    const myAcc = getAccuracyPct();
    const totalChars = getSessionTotalLetters();
    const myCps = state.elapsedMs > 0 ? totalChars / (state.elapsedMs / 1000) : 0;

    if (!opp) {
      spectateBoardCtrl = null;
      spectateLayoutMode = 'missing';
      vsSlot.innerHTML = `
        <div class="race-verdict-hero is-win">
          <div class="race-verdict-top">
            <div class="race-verdict-badge">${ICONS.trophy('#FFFFFF')}<span>YOU WON!</span></div>
            <span class="race-verdict-margin">Opponent left the room · Time ${formatStopwatch(state.elapsedMs)}</span>
          </div>
        </div>
      `;
      return;
    }

    if (opp.finishedMs === null) {
      if (spectateLayoutMode !== 'spectating' || !vsSlot.querySelector('[data-sr-spectate-window]')) {
        spectateLayoutMode = 'spectating';
        const beginnerPreviewChips = ALPHABET.map(
          (l) => `<span class="spectate-mini-key"><b>${getCodeForLetter(l)}</b>${l}</span>`
        ).join('');

        vsSlot.innerHTML = `
          <div class="race-verdict-hero is-win is-live-finish" data-sr-verdict-hero>
            <div class="race-verdict-top">
              <div class="race-verdict-badge animate-verdict-pop">
                ${ICONS.trophy('#FFFFFF')}
                <span>YOU WON!</span>
              </div>
              <span class="race-verdict-margin">
                Finished first in <strong class="font-mono tabular-nums">${formatStopwatch(state.elapsedMs)}</strong> · Watching ${escapeHtml(opp.name)}${beginnerTagHtml(opp.beginnerMode)} finish live
              </span>
            </div>
          </div>

          <section aria-label="Live Spectate Window" class="spectate-window-card" data-sr-spectate-window>
            <div class="spectate-window-chrome">
              <div class="spectate-window-title">
                <span class="spectate-live-tag">SPECTATE</span>
                <span>${escapeHtml(opp.name)}${beginnerTagHtml(opp.beginnerMode)}</span>
              </div>
              <span class="spectate-window-hint" data-spectate-opp-stat>Watching live screen…</span>
            </div>

            <div class="spectate-screen-frame">
              <div class="spectate-mini-header">
                <span class="spectate-mini-sw font-mono tabular-nums" data-spectate-stopwatch>00:00.00</span>
                <span class="spectate-mini-meta tabular-nums" data-spectate-meta>Phrase 1 of 5</span>
              </div>
              <div class="speedrun-progress-bars" data-spectate-bars></div>
              <div class="spectate-mini-strip">
                <div class="race-racer-pill is-opponent">
                  <div class="race-racer-top">
                    <span class="race-racer-name">${escapeHtml(opp.name)}</span>
                  </div>
                  <div class="race-mini-track">
                    <div class="race-mini-fill is-opponent" data-spectate-opp-fill style="width:0%;"></div>
                  </div>
                </div>
                <div class="race-racer-pill is-self">
                  <div class="race-racer-top">
                    <span class="race-racer-name" data-spectate-self-stat>${escapeHtml(myName)} · Finished</span>
                  </div>
                  <div class="race-mini-track">
                    <div class="race-mini-fill is-self" style="width:100%;"></div>
                  </div>
                </div>
              </div>
              <div class="spectate-board-scale-wrap">
                <div data-spectate-board-mount></div>
              </div>
              <div class="spectate-mini-footer">
                <div data-spectate-status></div>
                <span class="tabular-nums" style="color:var(--text-secondary);" data-spectate-wordcount></span>
              </div>
              <div class="spectate-beginner-strip ${opp.beginnerMode ? '' : 'hidden'}" data-spectate-beginner-strip>
                <div class="spectate-beginner-label">Beginner Key Active</div>
                <div class="spectate-beginner-keys">${beginnerPreviewChips}</div>
              </div>
            </div>
          </section>
        `;

        spectateBoardCtrl = createUnderlineBoard(
          vsSlot.querySelector('[data-spectate-board-mount]'),
          { size: 'compact', testId: 'spectate-cipher-display', cipherMode }
        );
        startSpectateClockLoop();

        const leadWinKey = `winlead:${state.room.raceId || state.session?.runId || ''}`;
        if (lastCelebratedRunKey !== leadWinKey) {
          lastCelebratedRunKey = leadWinKey;
          spawnSparkBurst(vsSlot.querySelector('[data-sr-verdict-hero]') || vsSlot, 10);
        }
      }
      updateSpectateScreen();
      return;
    }

    // Both finished -> final tie-free verdict
    if (spectateClockTimer !== null) {
      window.clearInterval(spectateClockTimer);
      spectateClockTimer = null;
    }
    spectateBoardCtrl = null;
    spectateLayoutMode = 'final';

    const outcome = resolveRaceOutcome({
      selfMs: Math.round(state.elapsedMs),
      oppMs: Math.round(opp.finishedMs),
      selfId: raceConn?.clientId || '',
      oppId: opp.id || '',
      oppFinishedFirst: Boolean(opp.finishedFirst),
    });

    const diffMs = Math.abs(Math.round(state.elapsedMs) - Math.round(opp.finishedMs));
    const diffSec = (diffMs / 1000).toFixed(2);
    const marginText =
      outcome === 'win'
        ? diffMs > 0
          ? `You defeated ${escapeHtml(opp.name)} by ${diffSec}s!`
          : `You crossed the finish line ahead of ${escapeHtml(opp.name)}!`
        : diffMs > 0
          ? `${escapeHtml(opp.name)} beat you by ${diffSec}s`
          : `${escapeHtml(opp.name)} crossed the finish line first`;

    vsSlot.innerHTML = `
      <div class="race-verdict-hero ${outcome === 'win' ? 'is-win' : 'is-loss'}" data-sr-verdict-hero>
        <div class="race-verdict-top">
          <div class="race-verdict-badge ${outcome === 'win' ? 'animate-verdict-pop' : 'animate-status-shake'}">
            ${outcome === 'win' ? ICONS.trophy('#FFFFFF') : ICONS.flag('#FFFFFF')}
            <span>${outcome === 'win' ? 'YOU WON!' : 'YOU LOST!'}</span>
          </div>
          <span class="race-verdict-margin">${marginText}</span>
        </div>

        <div class="race-vs-grid">
          <div class="race-vs-col ${outcome === 'win' ? 'is-winner' : 'is-loser'}">
            <span class="race-vs-label">${escapeHtml(myName)} (You)${state.room.selfExpertMode ? ' · Expert' : ' · Beginner'}</span>
            <span class="race-vs-time font-mono tabular-nums">${formatStopwatch(state.elapsedMs)}</span>
            <span class="race-vs-meta tabular-nums">${myAcc.toFixed(1)}% · ${myCps.toFixed(2)} ch/s</span>
          </div>
          <div class="race-vs-col ${outcome === 'loss' ? 'is-winner' : 'is-loser'}">
            <span class="race-vs-label">${escapeHtml(opp.name)}${beginnerTagHtml(opp.beginnerMode)}</span>
            <span class="race-vs-time font-mono tabular-nums">${formatStopwatch(opp.finishedMs)}</span>
            <span class="race-vs-meta tabular-nums">${(opp.accuracy ?? 100).toFixed(1)}% · ${(opp.charsPerSec ?? 0).toFixed(2)} ch/s</span>
          </div>
        </div>
      </div>
    `;

    const finalKey = `${outcome}:${state.room.raceId || state.session?.runId || ''}`;
    if (lastCelebratedRunKey !== finalKey) {
      lastCelebratedRunKey = finalKey;
      if (outcome === 'win') {
        spawnSparkBurst(vsSlot.querySelector('[data-sr-verdict-hero]') || vsSlot, 10);
      }
    }
  }

  function updateActiveBoard() {
    if (!state.session || state.stage !== 'RUNNING') return;
    const currentPhrase = state.session.phrases[state.phraseIndex];
    if (!currentPhrase || !activeBoardCtrl) return;

    const nextExpected =
      state.matchedInput.length < currentPhrase.plain.length
        ? currentPhrase.plain[state.matchedInput.length]
        : null;

    activeBoardCtrl.setWords(parseWordsForMode(currentPhrase.plain), {
      matchedCount: state.matchedInput.length,
      rejection: state.rejection,
      showActiveCursor: true,
      nextIsSpace: nextExpected === ' ',
    });

    const liveStatusEl = el.body.querySelector('[data-sr-live-status]');
    const wordCountEl = el.body.querySelector('[data-sr-word-count]');
    if (liveStatusEl) {
      if (state.rejection?.reason === 'need_space') {
        liveStatusEl.innerHTML =
          '<span class="animate-status-shake" style="display:inline-block;color:var(--red-600);">Word finished — press Spacebar before the next word!</span>';
      } else if (state.rejection) {
        liveStatusEl.innerHTML = `<span class="animate-status-shake" style="display:inline-block;color:var(--red-600);">Rejected ${escapeHtml(state.rejection.letter)} — keep typing!</span>`;
      } else if (nextExpected === ' ') {
        liveStatusEl.innerHTML =
          '<span class="animate-status-pop" style="display:inline-block;color:var(--blue-700);">Word complete · Press Spacebar for next word</span>';
      } else {
        liveStatusEl.innerHTML = `<span class="tabular-nums" style="color:var(--text-secondary);">${state.matchedInput.length} / ${currentPhrase.plain.length} matched</span>`;
      }
    }
    if (wordCountEl) {
      wordCountEl.textContent = `${currentPhrase.wordCount} words`;
    }

    const refBarMount = el.body.querySelector('[data-sr-ref-bar-mount]');
    if (refBarMount) {
      const showBeginnerBar = shouldShowRoomBeginnerKey({
        raceMode: state.raceMode,
        selfExpertMode: state.room?.selfExpertMode,
      });
      refBarMount.classList.toggle('hidden', !showBeginnerBar);
      if (showBeginnerBar) {
        renderAlphabetReferenceBar(refBarMount, {
          activeLetter: null,
          highlightEnabled: false,
          showLandmarks: false,
          letterStats: {},
          cipherMode,
          onSelectLetter: (letter) => handleKeyPress(letter),
        });
      } else {
        refBarMount.innerHTML = '';
      }
    }

    updateOpponentBanner();
  }

  function copyWithFeedback(text, kind) {
    if (copiedResetTimer !== null) window.clearTimeout(copiedResetTimer);
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    if (state.room) {
      state.room.copiedKind = kind;
      renderStageBody();
      copiedResetTimer = window.setTimeout(() => {
        if (state.room) {
          state.room.copiedKind = null;
          if (state.stage === 'ROOM_LOBBY') renderStageBody();
        }
      }, 1800);
    }
  }

  function closeRaceEntryModal({ restoreFocus = false } = {}) {
    if (!state.raceModalOpen) return;
    state.raceModalOpen = false;
    syncFocusAndActive();
    renderModals();
    const trigger = el.body.querySelector('[data-sr-live-race-btn]');
    if (trigger) {
      trigger.classList.remove('is-open');
      trigger.setAttribute('aria-expanded', 'false');
      if (restoreFocus) trigger.focus();
    }
  }

  function renderModals() {
    const modalRoot = document.getElementById('modal-root');
    if (!modalRoot) return;

    if (state.stage === 'READY' && state.raceMode === 'solo') {
      modalRoot.innerHTML = `
        <div
          id="sr-solo-ready-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sr-solo-ready-title"
          class="modal-backdrop solo-ready-backdrop"
          data-sr-solo-ready-backdrop
        >
          <div class="solo-ready-panel">
            <div class="solo-ready-badge" aria-hidden="true">${ICONS.play()}</div>
            <h2 id="sr-solo-ready-title" class="solo-ready-title">Solo 80-Letter ${isMorse ? 'Morse ' : ''}Speedrun</h2>
            <p class="solo-ready-text">
              Solve ${SPEEDRUN_PHRASE_COUNT} ${isMorse ? 'Morse code' : 'A–Z cipher'} phrases totaling ${SPEEDRUN_TOTAL_LETTERS} letters. Pressing &ldquo;I&rsquo;m Ready!&rdquo; launches a 3-second countdown, then the board appears and the stopwatch begins immediately.
            </p>
            <div class="solo-ready-actions">
              <button type="button" class="primary-btn solo-ready-btn" data-sr-solo-ready>
                I'm Ready!
              </button>
              <button type="button" class="solo-ready-cancel-btn" data-sr-solo-cancel>
                Cancel
              </button>
            </div>
          </div>
        </div>
      `;

      const readyBtn = modalRoot.querySelector('[data-sr-solo-ready]');
      readyBtn?.addEventListener('click', (e) => {
        if (e.detail > 0) e.currentTarget.blur();
        startSoloCountdown();
      });
      modalRoot.querySelector('[data-sr-solo-cancel]')?.addEventListener('click', () => {
        abortRun();
      });
      readyBtn?.focus();
      return;
    }

    if (!state.raceModalOpen || state.stage !== 'IDLE') {
      if (
        modalRoot.querySelector('[data-sr-race-modal-backdrop]') ||
        modalRoot.querySelector('[data-sr-solo-ready-backdrop]')
      ) {
        modalRoot.innerHTML = '';
      }
      return;
    }

    const activeTab = state.raceModalTab === 'join' ? 'join' : 'create';
    const isCreate = activeTab === 'create';

    modalRoot.innerHTML = `
      <div
        id="sr-live-race-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sr-race-modal-title"
        class="modal-backdrop race-modal-backdrop"
        data-sr-race-modal-backdrop
      >
        <div class="race-modal-panel" data-sr-race-modal-panel>
          <div class="race-modal-header">
            <div class="race-modal-heading-group">
              <div class="race-modal-icon-badge" aria-hidden="true">
                ${ICONS.users()}
              </div>
              <div>
                <h2 id="sr-race-modal-title" class="race-modal-title">1v1 Live Race</h2>
                <p class="race-modal-subtitle">
                  Race another player head-to-head on the exact same 5 ${isMorse ? 'Morse ' : ''}A–Z phrases using a room code.
                </p>
              </div>
            </div>
            <button
              type="button"
              class="soft-btn race-modal-close-btn"
              aria-label="Close 1v1 Live Race dialog"
              data-sr-race-modal-close
            >
              ${ICONS.x()}
              <span>Close</span>
            </button>
          </div>

          <div role="tablist" aria-label="1v1 Room Mode" class="race-modal-tabs">
            <button
              type="button"
              role="tab"
              aria-selected="${isCreate ? 'true' : 'false'}"
              class="race-modal-tab-btn ${isCreate ? 'is-active' : ''}"
              data-sr-race-tab="create"
            >
              Create Room
            </button>
            <button
              type="button"
              role="tab"
              aria-selected="${!isCreate ? 'true' : 'false'}"
              class="race-modal-tab-btn ${!isCreate ? 'is-active' : ''}"
              data-sr-race-tab="join"
            >
              Join Room
            </button>
          </div>

          ${
            state.roomError
              ? `<div class="race-modal-error animate-status-shake" role="alert">${escapeHtml(state.roomError)}</div>`
              : ''
          }

          <div class="race-modal-body" data-sr-race-tab-panel>
            ${
              isCreate
                ? `
                  <div class="race-modal-pane animate-tab-panel" role="tabpanel" aria-label="Create Room">
                    <div class="race-modal-pane-copy">
                      <h3 class="race-modal-pane-title">Host a Private 1v1 Race Room</h3>
                      <p class="race-modal-pane-desc">
                        Generate an instant 6-character room code and shareable link. Once your challenger joins the lobby, start the synchronized 3-second countdown.
                      </p>
                    </div>

                    <div class="race-modal-highlights">
                      <div class="race-modal-highlight-item">
                        <span class="race-modal-highlight-label">Shared 5-Phrase Seed</span>
                        <span class="race-modal-highlight-sub">Both racers solve the exact same 80-letter ${isMorse ? 'Morse ' : 'A–Z '}sequence</span>
                      </div>
                      <div class="race-modal-highlight-item">
                        <span class="race-modal-highlight-label">Live Progress Track</span>
                        <span class="race-modal-highlight-sub">Watch your opponent advance word by word in real time</span>
                      </div>
                      <div class="race-modal-highlight-item">
                        <span class="race-modal-highlight-label">Instant Rematch</span>
                        <span class="race-modal-highlight-sub">Compare finish times and launch fresh sets immediately</span>
                      </div>
                    </div>

                    <div class="race-modal-form-card">
                      <label for="sr-modal-name-create" class="race-modal-field-label">Your Racer Name</label>
                      <input
                        id="sr-modal-name-create"
                        type="text"
                        maxlength="24"
                        value="${escapeHtml(state.playerName)}"
                        placeholder="Enter your racer name (optional)"
                        class="text-input race-modal-input"
                        data-sr-race-name
                      />
                      <div class="race-modal-cta-row">
                        <button type="button" class="primary-btn race-modal-primary-btn" data-sr-create-room>
                          ${ICONS.users()}
                          <span>Create Live Room</span>
                        </button>
                      </div>
                    </div>
                  </div>
                `
                : `
                  <form class="race-modal-pane animate-tab-panel" role="tabpanel" aria-label="Join Room" data-sr-join-form>
                    <div class="race-modal-pane-copy">
                      <h3 class="race-modal-pane-title">Join a Friend&rsquo;s Room Code</h3>
                      <p class="race-modal-pane-desc">
                        Enter the 4–6 character room code shared by the host to connect to their live lobby and prepare for the countdown.
                      </p>
                    </div>

                    <div class="race-modal-form-card">
                      <div class="race-modal-fields-grid">
                        <div class="race-modal-field">
                          <label for="sr-modal-code-join" class="race-modal-field-label">Room Code</label>
                          <input
                            id="sr-modal-code-join"
                            type="text"
                            maxlength="6"
                            value="${escapeHtml(state.joinCodeInput)}"
                            placeholder="AB12CD"
                            autocomplete="off"
                            spellcheck="false"
                            class="text-input race-modal-input race-modal-code-input font-mono"
                            data-sr-join-code
                          />
                        </div>
                        <div class="race-modal-field">
                          <label for="sr-modal-name-join" class="race-modal-field-label">Your Racer Name</label>
                          <input
                            id="sr-modal-name-join"
                            type="text"
                            maxlength="24"
                            value="${escapeHtml(state.playerName)}"
                            placeholder="Enter your racer name (optional)"
                            class="text-input race-modal-input"
                            data-sr-race-name
                          />
                        </div>
                      </div>
                      <div class="race-modal-cta-row">
                        <button type="submit" class="primary-btn race-modal-primary-btn" data-sr-join-submit>
                          ${ICONS.play()}
                          <span>Join Live Room</span>
                        </button>
                      </div>
                    </div>
                  </form>
                `
            }
          </div>
        </div>
      </div>
    `;

    const backdrop = modalRoot.querySelector('[data-sr-race-modal-backdrop]');
    const panel = modalRoot.querySelector('[data-sr-race-modal-panel]');
    backdrop?.addEventListener('click', (e) => {
      if (panel && !panel.contains(e.target)) {
        closeRaceEntryModal({ restoreFocus: true });
      }
    });

    modalRoot.querySelector('[data-sr-race-modal-close]')?.addEventListener('click', () => {
      closeRaceEntryModal({ restoreFocus: true });
    });

    modalRoot.querySelectorAll('[data-sr-race-tab]').forEach((tabBtn) => {
      tabBtn.addEventListener('click', (e) => {
        if (e.detail > 0) tabBtn.blur();
        const nextTab = tabBtn.dataset.srRaceTab === 'join' ? 'join' : 'create';
        if (nextTab === state.raceModalTab) return;
        state.raceModalTab = nextTab;
        state.roomError = null;
        renderModals();
      });
    });

    const raceNameInput = modalRoot.querySelector('[data-sr-race-name]');
    raceNameInput?.addEventListener('input', (e) => {
      state.playerName = e.target.value;
    });
    raceNameInput?.addEventListener('blur', () => {
      if (state.playerName.trim()) {
        savePlayerName(state.playerName.trim());
      }
    });

    const joinCodeInput = modalRoot.querySelector('[data-sr-join-code]');
    joinCodeInput?.addEventListener('input', (e) => {
      const clean = normalizeRoomCode(e.target.value);
      state.joinCodeInput = clean;
      if (e.target.value !== clean) e.target.value = clean;
    });

    modalRoot.querySelector('[data-sr-create-room]')?.addEventListener('click', (e) => {
      if (e.detail > 0) e.currentTarget.blur();
      void createRaceRoom();
    });

    modalRoot.querySelector('[data-sr-join-form]')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const code = normalizeRoomCode(state.joinCodeInput);
      if (code.length < 4) {
        state.roomError = 'Enter a valid 4–6 character room code.';
        renderModals();
        modalRoot.querySelector('[data-sr-join-code]')?.focus();
        return;
      }
      void joinRaceRoom(code);
    });

    if (isCreate) {
      raceNameInput?.focus();
    } else {
      joinCodeInput?.focus();
    }
  }

  function renderStageBody() {
    renderHeaderAndBars();
    renderLeaderboardSection();

    if (state.stage === 'IDLE') {
      activeBoardCtrl = null;
      const errBanner = state.roomError || state.genError;
      el.body.innerHTML = `
        <div class="speedrun-idle-grid">
          <div class="idle-left-col">
            <h1 class="idle-title">${SPEEDRUN_PHRASE_COUNT}-Phrase ${isMorse ? 'Morse' : 'A1Z26'} Speedrun</h1>
            <p class="idle-desc">
              Solve ${SPEEDRUN_PHRASE_COUNT} ${isMorse ? 'Morse code ' : ''}phrases totaling 80 letters: the first 4 phrases are 15–20 letters (3–4 dictionary words) covering all 26 letters A–Z, and the final phrase balances the total to 80. Race solo or challenge a friend live with a room code.
            </p>
            ${
              errBanner
                ? `<div style="margin-top:0.5rem;border-radius:0.75rem;border:2px solid var(--red-300);background:var(--red-50);padding:0.4375rem 0.625rem;font-size:0.75rem;font-weight:600;color:var(--red-800);">${escapeHtml(errBanner)}</div>`
                : ''
            }
            <div class="idle-actions">
              <button type="button" class="primary-btn idle-action-btn" data-sr-start>
                ${ICONS.play()}
                <span>Solo Speedrun</span>
              </button>
              <button
                type="button"
                class="race-launch-btn idle-action-btn ${state.raceModalOpen ? 'is-open' : ''}"
                data-sr-live-race-btn
                aria-haspopup="dialog"
                aria-expanded="${state.raceModalOpen ? 'true' : 'false'}"
                aria-controls="sr-live-race-dialog"
              >
                ${ICONS.users()}
                <span>1v1 Live Race</span>
              </button>
            </div>
          </div>

          <div class="idle-preview-card">
            <p class="idle-preview-kicker">Underline Board Preview</p>
            <div data-sr-preview-mount></div>
            <p class="idle-preview-caption">
              Each ${isMorse ? 'Morse signal' : 'number'} sits beneath an underline. Spaces separate words — press
              <span class="font-mono" style="font-weight:700;color:var(--text-primary);">CAT DOG</span> with Spacebar between words.
            </p>
          </div>
        </div>
      `;

      previewBoardCtrl = createUnderlineBoard(el.body.querySelector('[data-sr-preview-mount]'), {
        size: 'compact',
        testId: 'speedrun-preview-board',
        cipherMode,
      });
      previewBoardCtrl.setWords(parseWordsForMode('CAT DOG'), {
        matchedCount: 3,
        showActiveCursor: false,
      });

      el.body.querySelector('[data-sr-start]').addEventListener('click', (e) => {
        if (e.detail > 0) e.currentTarget.blur();
        state.raceModalOpen = false;
        syncFocusAndActive();
        renderModals();
        void generateSpeedrun();
      });

      const liveRaceBtn = el.body.querySelector('[data-sr-live-race-btn]');
      liveRaceBtn?.addEventListener('click', (e) => {
        if (e.detail > 0) e.currentTarget.blur();
        state.raceModalOpen = !state.raceModalOpen;
        syncFocusAndActive();
        liveRaceBtn.classList.toggle('is-open', state.raceModalOpen);
        liveRaceBtn.setAttribute('aria-expanded', state.raceModalOpen ? 'true' : 'false');
        renderModals();
      });

      renderModals();
      return;
    }

    renderModals();

    if (state.stage === 'LOADING') {
      activeBoardCtrl = null;
      el.body.innerHTML = `
        <div class="loading-box">
          ${ICONS.refreshCw('icon icon-spin')}
          <p class="loading-title">Generating ${SPEEDRUN_PHRASE_COUNT}-phrase 80-letter speedrun…</p>
          <p class="loading-sub">Verifying 15–20 letter drills, A–Z coverage in the first 4 phrases, and an exact 80-letter total</p>
        </div>
      `;
      return;
    }

    if (state.stage === 'READY') {
      activeBoardCtrl = null;
      el.body.innerHTML = `
        <div class="loading-box">
          <p class="loading-title">Speedrun Phrases Ready</p>
          <p class="loading-sub">Confirm &ldquo;I&rsquo;m Ready!&rdquo; in the popup to begin your 3-second countdown</p>
        </div>
      `;
      return;
    }

    if (state.stage === 'SOLO_COUNTDOWN') {
      activeBoardCtrl = null;
      el.body.innerHTML = `
        <div class="loading-box">
          <div class="countdown-num font-mono tabular-nums animate-countdown-pop" data-testid="race-countdown-value">
            ${state.soloCountdownSeconds}
          </div>
          <p class="loading-title">Solo Speedrun Starting…</p>
          <p class="loading-sub">${SPEEDRUN_PHRASE_COUNT} phrases · ${SPEEDRUN_TOTAL_LETTERS} letters · Hands on keys!</p>
        </div>
      `;
      return;
    }

    if (state.stage === 'ROOM_CONNECTING' && state.room) {
      activeBoardCtrl = null;
      el.body.innerHTML = `
        <div class="loading-box">
          ${ICONS.refreshCw('icon icon-spin')}
          <p class="loading-title">Connecting to 1v1 Room <span class="font-mono">${escapeHtml(state.room.code)}</span>…</p>
          <p class="loading-sub">Opening live WebSocket channel for real-time race sync</p>
        </div>
      `;
      return;
    }

    if (state.stage === 'ROOM_LOBBY' && state.room) {
      activeBoardCtrl = null;
      const r = state.room;
      const myName = sanitizePlayerHandle(state.playerName, r.role === 'host' ? 'Host' : 'Challenger');
      const opp = r.opponent;
      const canStart = r.role === 'host' && Boolean(opp && opp.connected) && Boolean(state.session);
      const inviteUrl = buildRoomInviteUrl(r.code);

      el.body.innerHTML = `
        <div class="room-lobby-wrap">
          <div class="room-lobby-top">
            <div class="room-code-block">
              <span class="section-kicker" style="font-size:0.6875rem;">Room Code</span>
              <div class="room-code-row">
                <span class="room-code-badge font-mono" data-testid="room-code-display">${escapeHtml(r.code)}</span>
                <button type="button" class="soft-btn" data-sr-copy-code>
                  ${r.copiedKind === 'code' ? ICONS.check() : ICONS.copy()}
                  <span>${r.copiedKind === 'code' ? 'Copied Code' : 'Copy Code'}</span>
                </button>
                <button type="button" class="soft-btn" data-sr-copy-link>
                  ${r.copiedKind === 'link' ? ICONS.check() : ICONS.copy()}
                  <span>${r.copiedKind === 'link' ? 'Copied Link' : 'Copy Invite Link'}</span>
                </button>
              </div>
            </div>
            <div class="room-name-edit">
              <label for="lobby-player-name" class="control-label">Your Racer Name</label>
              <input
                id="lobby-player-name"
                type="text"
                maxlength="24"
                value="${escapeHtml(state.playerName)}"
                placeholder="${escapeHtml(myName)}"
                class="text-input"
                data-sr-lobby-name
              />
            </div>
          </div>

          <div class="room-roster-grid">
            <div class="room-player-card is-ready">
              <div class="room-player-role">${r.role === 'host' ? 'Host · You' : 'Challenger · You'}</div>
              <div class="room-player-name">${escapeHtml(myName)}</div>
              <div class="room-player-status is-ok">Connected &amp; Ready</div>
            </div>
            <div class="room-player-card ${opp && opp.connected ? 'is-ready' : 'is-waiting'}">
              <div class="room-player-role">${r.role === 'host' ? 'Challenger' : 'Host'}</div>
              <div class="room-player-name">${
                opp ? `${escapeHtml(opp.name)}${beginnerTagHtml(opp.beginnerMode)}` : 'Waiting for opponent…'
              }</div>
              <div class="room-player-status ${opp && opp.connected ? 'is-ok' : 'is-wait'}">${
                opp
                  ? opp.connected
                    ? 'Connected &amp; Ready'
                    : 'Disconnected'
                  : 'Share room code or invite link above'
              }</div>
            </div>
          </div>

          <div class="lobby-beginner-card ${r.selfExpertMode ? 'is-enabled' : ''}" data-sr-expert-card>
            <input
              type="checkbox"
              class="lobby-beginner-checkbox"
              aria-label="Enable Expert Mode"
              data-sr-expert-toggle
              ${r.selfExpertMode ? 'checked' : ''}
            />
            <div class="lobby-beginner-copy">
              <span class="lobby-beginner-title">Enable Expert Mode</span>
              <span class="lobby-beginner-desc">
                Hides your ${isMorse ? 'A–Z Morse key' : 'A–Z number key'} below the race board during this 1v1 match. Only runs with Expert Mode enabled are saved to the Global Leaderboard.
              </span>
            </div>
          </div>

          ${
            r.hostAlert
              ? `<p class="room-alert-note">${escapeHtml(r.hostAlert)}</p>`
              : ''
          }

          <div class="room-lobby-actions">
            ${
              r.role === 'host'
                ? `
              <button type="button" class="primary-btn" data-sr-start-race ${canStart ? '' : 'disabled'}>
                ${ICONS.play()}
                <span>${canStart ? 'Start Live 1v1 Race' : 'Waiting for Opponent to Join…'}</span>
              </button>
            `
                : `
              <div class="room-guest-wait">
                ${
                  state.session && opp?.connected
                    ? 'Connected! Waiting for Host to start the countdown…'
                    : 'Looking for Host in room…'
                }
              </div>
            `
            }
            <button type="button" class="soft-btn" data-sr-leave-room>Leave Room</button>
          </div>
        </div>
      `;

      el.body.querySelector('[data-sr-copy-code]')?.addEventListener('click', () => {
        copyWithFeedback(r.code, 'code');
      });
      el.body.querySelector('[data-sr-copy-link]')?.addEventListener('click', () => {
        copyWithFeedback(inviteUrl, 'link');
      });
      el.body.querySelector('[data-sr-leave-room]')?.addEventListener('click', () => {
        abortRun();
      });
      el.body.querySelector('[data-sr-start-race]')?.addEventListener('click', () => {
        startHostCountdown();
      });

      const expertCb = el.body.querySelector('[data-sr-expert-toggle]');
      expertCb?.addEventListener('change', (e) => {
        if (!state.room) return;
        state.room.selfExpertMode = Boolean(e.target.checked);
        el.body
          .querySelector('[data-sr-expert-card]')
          ?.classList.toggle('is-enabled', state.room.selfExpertMode);
        const nextHandle = sanitizePlayerHandle(
          state.playerName,
          r.role === 'host' ? 'Host' : 'Challenger'
        );
        raceConn?.publish('room:ready', {
          name: nextHandle,
          ready: true,
          expertMode: state.room.selfExpertMode,
          beginnerMode: !state.room.selfExpertMode,
        });
      });

      const lobbyNameEl = el.body.querySelector('[data-sr-lobby-name]');
      lobbyNameEl?.addEventListener('input', (e) => {
        state.playerName = e.target.value;
        const nextHandle = sanitizePlayerHandle(state.playerName, r.role === 'host' ? 'Host' : 'Challenger');
        raceConn?.setPlayerName(nextHandle);
        const selfCardName = el.body.querySelector('.room-player-card .room-player-name');
        if (selfCardName) selfCardName.textContent = nextHandle;
      });
      lobbyNameEl?.addEventListener('blur', () => {
        const trimmed = state.playerName.trim();
        if (trimmed) savePlayerName(trimmed);
        const nextHandle = sanitizePlayerHandle(trimmed, r.role === 'host' ? 'Host' : 'Challenger');
        const selfExpert = Boolean(state.room?.selfExpertMode);
        raceConn?.publish('room:ready', {
          name: nextHandle,
          ready: true,
          expertMode: selfExpert,
          beginnerMode: !selfExpert,
        });
      });
      return;
    }

    if (state.stage === 'ROOM_COUNTDOWN' && state.room) {
      activeBoardCtrl = null;
      const opp = state.room.opponent;
      const oppName = opp?.name ?? 'Opponent';
      const myName = sanitizePlayerHandle(state.playerName, state.room.role === 'host' ? 'Host' : 'Challenger');
      el.body.innerHTML = `
        <div class="loading-box">
          <div class="countdown-num font-mono tabular-nums animate-countdown-pop" data-testid="race-countdown-value">
            ${state.room.countdownSeconds}
          </div>
          <p class="loading-title">${escapeHtml(myName)} vs ${escapeHtml(oppName)}${beginnerTagHtml(opp?.beginnerMode)}</p>
          <p class="loading-sub">Both racers share the same ${SPEEDRUN_PHRASE_COUNT} phrases · Hands on keys!</p>
        </div>
      `;
      return;
    }

    if (state.stage === 'RUNNING' && state.session) {
      if (!el.body.querySelector('[data-sr-active-wrap]')) {
        el.body.innerHTML = `
          <div class="speedrun-active-body" data-sr-active-wrap>
            ${
              state.raceMode === 'room'
                ? '<div class="race-opponent-strip" data-sr-opponent-strip></div><div class="race-opp-alert-host hidden" data-sr-opp-finished-alert></div>'
                : ''
            }
            <div class="speedrun-board-center">
              <div data-sr-board-mount></div>
                <div class="speedrun-live-footer">
                <div data-sr-live-status></div>
                <span class="tabular-nums" style="color:var(--text-secondary);" data-sr-word-count></span>
              </div>
            </div>
            <div style="flex-shrink:0;" data-sr-keypad-mount></div>
            <div class="hidden" style="flex-shrink:0;" data-sr-ref-bar-mount></div>
          </div>
        `;
        activeBoardCtrl = createUnderlineBoard(el.body.querySelector('[data-sr-board-mount]'), {
          size: 'arena',
          testId: 'speedrun-cipher-display',
          cipherMode,
        });
        renderMobileTouchKeypad(
          el.body.querySelector('[data-sr-keypad-mount]'),
          handleKeyPress
        );
      }
      updateActiveBoard();
      return;
    }

    if (state.stage === 'COMPLETED' && state.session) {
      activeBoardCtrl = null;
      const totalChars = getSessionTotalLetters();
      const charsPerSec = state.elapsedMs > 0 ? totalChars / (state.elapsedMs / 1000) : 0;
      const accuracyPct = getAccuracyPct();
      const isRoom = state.raceMode === 'room' && state.room;
      const eligibility = isLeaderboardRunEligible({
        raceMode: state.raceMode,
        selfExpertMode: state.room?.selfExpertMode,
        accuracy: accuracyPct,
        minAccuracy: MIN_LEADERBOARD_ACCURACY,
      });
      const currentUser = getCurrentGlobalUser();
      const lockedFirstName = currentUser ? extractGoogleFirstName(currentUser) : null;

      let saveBoxHtml = '';
      if (!eligibility.roomEligible) {
        saveBoxHtml = `
          <div class="save-score-box is-beginner-excluded" data-sr-expert-excluded>
            <div class="control-label">Expert Mode Disabled · Leaderboard Excluded</div>
            <p class="save-gate-copy">
              Your time still counts toward this 1v1 match result, but 1v1 runs require Expert Mode enabled to be posted to the Global Leaderboard.
            </p>
          </div>
        `;
      } else if (!eligibility.accuracyEligible) {
        saveBoxHtml = `
          <div class="save-score-box is-beginner-excluded" data-sr-low-accuracy>
            <div class="control-label">Accuracy Below ${MIN_LEADERBOARD_ACCURACY}% · Leaderboard Excluded</div>
            <p class="save-gate-copy">
              Global Leaderboard entries require at least ${MIN_LEADERBOARD_ACCURACY}% accuracy (this run finished at ${accuracyPct.toFixed(1)}%).
            </p>
          </div>
        `;
      } else if (state.savedRank !== null) {
        saveBoxHtml = `
          <div class="save-score-box is-saved" data-sr-saved-box>
            <div class="saved-badge-row">
              ${ICONS.trophy()}
              <span>Saved to Global Leaderboard as <strong>${escapeHtml(state.savedPlayerName || lockedFirstName || 'Player')}</strong> · Rank #${state.savedRank}</span>
            </div>
          </div>
        `;
      } else if (state.isSubmittingGlobal) {
        saveBoxHtml = `
          <div class="save-score-box" data-sr-saving-box>
            <div class="saved-badge-row" style="color:var(--blue-700);">
              ${ICONS.refreshCw('icon icon-spin')}
              <span>${
                lockedFirstName
                  ? `Saving globally as ${escapeHtml(lockedFirstName)}…`
                  : 'Signing in with Google and saving globally…'
              }</span>
            </div>
          </div>
        `;
      } else if (currentUser && lockedFirstName) {
        saveBoxHtml = `
          <div class="save-score-box" data-sr-retry-box>
            <div class="control-label">Global Leaderboard Player (Non-Editable)</div>
            <div class="save-locked-row">
              <div class="save-locked-player" data-testid="locked-google-player-name">
                ${ICONS.trophy('var(--blue-600)')}
                <span>${escapeHtml(lockedFirstName)}</span>
              </div>
              <button type="button" class="primary-btn" data-sr-retry-global>
                Retry Global Save
              </button>
            </div>
            ${
              state.saveError
                ? `<p style="margin:0.375rem 0 0;font-size:0.75rem;font-weight:600;color:#DC2626;">${escapeHtml(state.saveError)}</p>`
                : ''
            }
          </div>
        `;
      } else {
        saveBoxHtml = `
          <div class="save-score-box" data-sr-auth-gate>
            <div class="control-label">Sign in with Google to enter this time</div>
            <p class="save-gate-copy">
              All speedrun times (Solo &amp; 1v1) are saved globally using your Google account&rsquo;s first name and cannot be edited or saved locally.
            </p>
            <div class="save-gate-actions">
              <button type="button" class="primary-btn" data-sr-signin-submit>
                Sign in with Google to Submit
              </button>
            </div>
            ${
              state.saveError
                ? `<p style="margin:0.375rem 0 0;font-size:0.75rem;font-weight:600;color:#DC2626;">${escapeHtml(state.saveError)}</p>`
                : ''
            }
          </div>
        `;
      }

      el.body.innerHTML = `
        <div class="completed-wrap">
          ${isRoom ? '<div data-sr-vs-result style="margin-bottom:0.625rem;"></div>' : ''}
          <div class="completed-grid">
            <div class="completed-left-col">
              <div class="completed-kicker">
                ${ICONS.flag()}
                <span>All ${SPEEDRUN_PHRASE_COUNT} phrases solved · 26/26 letters covered</span>
              </div>
              <h2 class="completed-title">
                Final Time: <span class="font-mono tabular-nums">${formatStopwatch(state.elapsedMs)}</span>
              </h2>

              <div class="completed-stats-grid">
                <div class="completed-stat-box">
                  <span class="completed-stat-label">Speed</span>
                  <span class="completed-stat-value tabular-nums">${charsPerSec.toFixed(2)} ch/s</span>
                </div>
                <div class="completed-stat-box">
                  <span class="completed-stat-label">Accuracy</span>
                  <span class="completed-stat-value tabular-nums">${accuracyPct.toFixed(1)}%</span>
                </div>
                <div class="completed-stat-box">
                  <span class="completed-stat-label">Letters</span>
                  <span class="completed-stat-value tabular-nums" data-testid="speedrun-total-letters">${totalChars}</span>
                </div>
              </div>

              ${
                currentUser
                  ? (() => {
                      const lvSummary = state.levelUpdateResult?.summary || getPlayerLevelSummary?.() || null;
                      if (!lvSummary) return '';
                      const didLevelUp = Boolean(state.levelUpdateResult?.leveledUp);
                      const didNewBest = Boolean(state.levelUpdateResult?.isNewVersionBest);
                      const pctToNext = Math.round((lvSummary.progressFraction || 0) * 100);
                      return `
                        <div class="completed-level-banner ${didLevelUp ? 'is-level-up' : ''}" data-testid="completed-level-banner">
                          ${renderLevelCircleMarkup({
                            flooredLevel: lvSummary.flooredLevel,
                            progressFraction: lvSummary.progressFraction,
                            showRing: true,
                            size: 'md',
                          })}
                          <div class="completed-level-copy">
                            <div class="completed-level-top">
                              ${
                                didLevelUp
                                  ? '<span class="completed-levelup-tag" data-testid="completed-levelup-tag">Level Up!</span>'
                                  : didNewBest
                                    ? `<span class="completed-newbest-tag">New ${isMorse ? 'Morse' : '.IO'} Best!</span>`
                                    : ''
                              }
                              <span class="completed-level-current tabular-nums" data-testid="completed-level-value">Level ${lvSummary.flooredLevel}</span>
                            </div>
                            <div class="completed-level-meta tabular-nums">
                              ${
                                lvSummary.flooredLevel >= 100
                                  ? 'Maximum Level Reached'
                                  : `${pctToNext}% toward Level ${lvSummary.nextLevel}`
                              }
                            </div>
                          </div>
                        </div>
                      `;
                    })()
                  : ''
              }

              ${saveBoxHtml}

              <div style="margin-top:0.625rem;display:flex;flex-wrap:wrap;gap:0.5rem;">
                ${
                  isRoom
                    ? `
                  ${
                    state.room.role === 'host'
                      ? `<button type="button" class="primary-btn" data-sr-rematch>${ICONS.rotateCcw('#ffffff')}<span>Rematch (New Phrases)</span></button>`
                      : '<span class="room-guest-wait" style="padding:0.375rem 0.625rem;">Host can start a rematch</span>'
                  }
                  <button type="button" class="soft-btn" data-sr-leave-room>Leave Room</button>
                `
                    : `
                  <button type="button" class="soft-btn" data-sr-play-again>
                    ${ICONS.rotateCcw('var(--blue-600)')}
                    <span>Play New ${SPEEDRUN_PHRASE_COUNT}-Phrase Run</span>
                  </button>
                `
                }
              </div>
            </div>

            <div class="splits-card">
              <h3 class="section-kicker" style="font-size:0.6875rem;">
                ${SPEEDRUN_PHRASE_COUNT}-Phrase Split Times
              </h3>
              <ol class="splits-list">
                ${state.splits
                  .map(
                    (item, idx) => `
                  <li class="splits-row">
                    <div class="splits-phrase">
                      <span class="font-mono" style="font-weight:700;color:var(--text-secondary);margin-right:0.375rem;">
                        ${String(idx + 1).padStart(2, '0')}.
                      </span>
                      <span class="font-mono" style="font-weight:700;color:var(--text-primary);">
                        ${escapeHtml(item.phrase.plain)}
                      </span>
                    </div>
                    <span class="font-mono tabular-nums" style="font-weight:700;color:var(--blue-700);flex-shrink:0;">
                      ${(item.splitMs / 1000).toFixed(2)}s
                    </span>
                  </li>
                `
                  )
                  .join('')}
              </ol>
            </div>
          </div>
        </div>
      `;

      if (isRoom) {
        updateCompletedRaceBanner();
      } else {
        const soloKey = `solo:${state.session.runId || state.elapsedMs}`;
        if (lastCelebratedRunKey !== soloKey) {
          lastCelebratedRunKey = soloKey;
          spawnSparkBurst(el.body.querySelector('.completed-title'), 10);
        }
      }

      el.body.querySelector('[data-sr-play-again]')?.addEventListener('click', () => {
        void generateSpeedrun();
      });

      el.body.querySelector('[data-sr-rematch]')?.addEventListener('click', () => {
        void startHostRematch();
      });

      el.body.querySelector('[data-sr-leave-room]')?.addEventListener('click', () => {
        abortRun();
      });

      el.body.querySelector('[data-sr-signin-submit]')?.addEventListener('click', () => {
        void saveCompletedScoreGlobally();
      });

      el.body.querySelector('[data-sr-retry-global]')?.addEventListener('click', () => {
        void saveCompletedScoreGlobally();
      });
    }
  }

  async function recordLevelForCompletedRun() {
    if (destroyed || state.stage !== 'COMPLETED' || !state.session) return;
    const user = getCurrentGlobalUser();
    if (!user) return;
    const runKey = `${user.uid}:${state.session.runId || Math.round(state.elapsedMs)}`;
    if (state.levelRecordedRunKey === runKey) return;
    state.levelRecordedRunKey = runKey;

    try {
      const res = await recordUserSpeedrunTime({
        cipherMode,
        elapsedMs: Math.round(state.elapsedMs),
      });
      if (destroyed || state.stage !== 'COMPLETED' || state.levelRecordedRunKey !== runKey) {
        return;
      }
      state.levelUpdateResult = res;
      onUserProfileUpdated?.(res);
      renderStageBody();
      if (res?.leveledUp) {
        playLevelUpCelebration({
          prevFlooredLevel: res.prevFlooredLevel,
          newFlooredLevel: res.newFlooredLevel,
          progressFraction: res.summary.progressFraction,
        });
      }
    } catch {
      if (state.levelRecordedRunKey === runKey) {
        state.levelRecordedRunKey = null;
      }
    }
  }

  async function saveCompletedScoreGlobally() {
    if (
      destroyed ||
      state.stage !== 'COMPLETED' ||
      !state.session ||
      state.savedRank !== null ||
      state.isSubmittingGlobal
    ) {
      return;
    }

    const accuracyPct = getAccuracyPct();
    const eligibility = isLeaderboardRunEligible({
      raceMode: state.raceMode,
      selfExpertMode: state.room?.selfExpertMode,
      accuracy: accuracyPct,
      minAccuracy: MIN_LEADERBOARD_ACCURACY,
    });
    if (!eligibility.eligible) {
      return;
    }

    const totalChars = getSessionTotalLetters();
    const letterAvgMs = computeLetterAvgMs(state.letterTimings);
    state.isSubmittingGlobal = true;
    state.saveError = null;
    renderStageBody();

    try {
      const globalRes = await submitGlobalLeaderboardScore({
        elapsedMs: Math.round(state.elapsedMs),
        accuracy: accuracyPct,
        totalLetters: totalChars,
        mode: state.raceMode,
        letterAvgMs,
        cipherMode,
      });
      if (destroyed) return;
      state.isSubmittingGlobal = false;
      state.savedRank = globalRes.rank;
      state.savedEntryId = globalRes.entry.id;
      state.savedPlayerName = globalRes.entry.playerName;
      state.saveError = null;
      onLeaderboardUpdated?.({
        globalEntries: globalRes.entries,
        newId: globalRes.entry.id,
      });
      renderStageBody();
    } catch (err) {
      if (destroyed) return;
      state.isSubmittingGlobal = false;
      state.saveError =
        err instanceof Error
          ? err.message
          : 'Could not save to the global leaderboard. Please sign in and retry.';
      renderStageBody();
    }
  }

  function resetRunMetrics() {
    stopTimerLoop();
    clearRejection();
    clearSoloTimers();
    if (progressHeartbeatTimer !== null) {
      window.clearInterval(progressHeartbeatTimer);
      progressHeartbeatTimer = null;
    }
    if (spectateClockTimer !== null) {
      window.clearInterval(spectateClockTimer);
      spectateClockTimer = null;
    }
    spectateBoardCtrl = null;
    spectateLayoutMode = '';
    timerStart = null;
    lastPhraseStart = null;
    lastLetterReadyAt = null;
    lastProgressPhraseIdx = 0;
    lastOppCompleted = 0;
    lastSelfCompleted = 0;
    lastCelebratedRunKey = '';
    state.phraseIndex = 0;
    state.matchedInput = '';
    state.elapsedMs = 0;
    state.splits = [];
    state.totalKeystrokes = 0;
    state.correctKeystrokes = 0;
    state.letterTotalKeystrokes = 0;
    state.letterCorrectKeystrokes = 0;
    state.letterTimings = {};
    state.soloCountdownSeconds = 3;
    state.isSubmittingGlobal = false;
    state.savedRank = null;
    state.savedPlayerName = null;
    state.savedEntryId = null;
    state.levelUpdateResult = null;
    state.levelRecordedRunKey = null;
    state.saveError = null;
  }

  function startSoloCountdown(countdownMs = 3000) {
    if (!state.session || state.stage !== 'READY') return;
    clearSoloTimers();

    const totalSec = Math.max(1, Math.round(countdownMs / 1000));
    state.soloCountdownSeconds = totalSec;
    setStage('SOLO_COUNTDOWN');
    renderStageBody();
    playFeedbackTone('correct', true);

    const endAt = performance.now() + countdownMs;
    soloCountdownInterval = window.setInterval(() => {
      if (destroyed || state.stage !== 'SOLO_COUNTDOWN') {
        clearSoloTimers();
        return;
      }
      const remainingMs = endAt - performance.now();
      if (remainingMs <= 0) {
        clearSoloTimers();
        const now = performance.now();
        timerStart = now;
        lastPhraseStart = now;
        lastLetterReadyAt = now;
        setStage('RUNNING');
        playFeedbackTone('phrase', true);
        startTimerLoop();
        renderStageBody();
      } else {
        const nextSec = Math.ceil(remainingMs / 1000);
        if (nextSec !== state.soloCountdownSeconds) {
          state.soloCountdownSeconds = nextSec;
          playFeedbackTone('correct', true);
          const numEl = el.body.querySelector('[data-testid="race-countdown-value"]');
          if (numEl) {
            numEl.textContent = String(nextSec);
            numEl.classList.remove('animate-countdown-pop');
            void numEl.offsetWidth;
            numEl.classList.add('animate-countdown-pop');
          }
          renderHeaderAndBars();
        }
      }
    }, 100);
  }

  function beginCountdownUi(raceId, countdownMs = 3000) {
    if (!state.room || !state.session) return;
    if (countdownInterval !== null) {
      window.clearInterval(countdownInterval);
      countdownInterval = null;
    }

    resetRunMetrics();
    state.room.raceId = raceId;
    if (state.room.opponent) {
      state.room.opponent.phraseIndex = 0;
      state.room.opponent.matchedChars = 0;
      state.room.opponent.matchedInput = '';
      state.room.opponent.totalChars = getSessionTotalLetters();
      state.room.opponent.completedPhrases = 0;
      state.room.opponent.elapsedMs = 0;
      state.room.opponent.elapsedSyncedAt = Date.now();
      state.room.opponent.rejection = null;
      state.room.opponent.finishedMs = null;
      state.room.opponent.finishedFirst = false;
      state.room.opponent.accuracy = null;
      state.room.opponent.charsPerSec = null;
    }

    const totalSec = Math.max(1, Math.round(countdownMs / 1000));
    state.room.countdownSeconds = totalSec;
    setStage('ROOM_COUNTDOWN');
    renderStageBody();
    playFeedbackTone('correct', true);

    const endAt = performance.now() + countdownMs;
    countdownInterval = window.setInterval(() => {
      if (destroyed || state.stage !== 'ROOM_COUNTDOWN' || !state.room) {
        window.clearInterval(countdownInterval);
        countdownInterval = null;
        return;
      }
      const remainingMs = endAt - performance.now();
      if (remainingMs <= 0) {
        window.clearInterval(countdownInterval);
        countdownInterval = null;
        const now = performance.now();
        timerStart = now;
        lastPhraseStart = now;
        lastLetterReadyAt = now;
        setStage('RUNNING');
        playFeedbackTone('phrase', true);
        startTimerLoop();
        startProgressHeartbeatLoop();
        renderStageBody();
      } else {
        const nextSec = Math.ceil(remainingMs / 1000);
        if (nextSec !== state.room.countdownSeconds) {
          state.room.countdownSeconds = nextSec;
          playFeedbackTone('correct', true);
          const numEl = el.body.querySelector('[data-testid="race-countdown-value"]');
          if (numEl) {
            numEl.textContent = String(nextSec);
            numEl.classList.remove('animate-countdown-pop');
            void numEl.offsetWidth;
            numEl.classList.add('animate-countdown-pop');
          }
          renderHeaderAndBars();
        }
      }
    }, 100);
  }

  function startHostCountdown() {
    if (!state.room || state.room.role !== 'host' || !state.session || !raceConn) return;
    if (!state.room.opponent || !state.room.opponent.connected) return;
    const raceId = `race-${Date.now().toString(36)}`;
    const selfExpert = Boolean(state.room.selfExpertMode);
    raceConn.publish('race:countdown', {
      raceId,
      phrases: state.session.phrases,
      countdownMs: 3000,
      hostExpertMode: selfExpert,
      hostBeginnerMode: !selfExpert,
    });
    beginCountdownUi(raceId, 3000);
  }

  async function startHostRematch() {
    if (!state.room || state.room.role !== 'host' || !raceConn) return;
    const nextSession = await generateSpeedrunSession({ cipherMode });
    if (destroyed || !state.room || !raceConn) return;
    state.session = nextSession;
    resetRunMetrics();
    state.room.raceId = null;
    if (state.room.opponent) {
      state.room.opponent.phraseIndex = 0;
      state.room.opponent.matchedChars = 0;
      state.room.opponent.matchedInput = '';
      state.room.opponent.totalChars = getSessionTotalLetters();
      state.room.opponent.completedPhrases = 0;
      state.room.opponent.elapsedMs = 0;
      state.room.opponent.elapsedSyncedAt = Date.now();
      state.room.opponent.rejection = null;
      state.room.opponent.finishedMs = null;
      state.room.opponent.finishedFirst = false;
      state.room.opponent.accuracy = null;
      state.room.opponent.charsPerSec = null;
    }
    const myName = sanitizePlayerHandle(state.playerName, 'Host');
    const selfExpert = Boolean(state.room.selfExpertMode);
    raceConn.publish('room:rematch', {
      hostId: raceConn.clientId,
      hostName: myName,
      hostExpertMode: selfExpert,
      hostBeginnerMode: !selfExpert,
      phrases: nextSession.phrases,
    });
    setStage('ROOM_LOBBY');
    renderStageBody();
  }

  function startPresenceMonitor() {
    if (presenceCheckTimer !== null) window.clearInterval(presenceCheckTimer);
    presenceCheckTimer = window.setInterval(() => {
      if (!state.room?.opponent) return;
      const stale = Date.now() - state.room.opponent.lastSeenAt > 12000;
      if (stale && state.room.opponent.connected) {
        state.room.opponent.connected = false;
        if (state.stage === 'ROOM_LOBBY') {
          renderStageBody();
        } else if (state.stage === 'RUNNING') {
          updateOpponentBanner();
        } else if (state.stage === 'COMPLETED') {
          updateCompletedRaceBanner();
        }
      }
    }, 3000);
  }

  function handleRoomEvent(ev) {
    if (destroyed || !state.room || !raceConn) return;
    const r = state.room;
    const p = ev.payload;

    if (ev.type === 'room:join') {
      if (r.role !== 'host') return;
      const myName = sanitizePlayerHandle(state.playerName, 'Host');
      if (r.opponent && r.opponent.id !== ev.senderId && r.opponent.connected) {
        raceConn.publish('room:full', { targetId: ev.senderId });
        return;
      }
      r.opponent = createEmptyOpponent(
        ev.senderId,
        p.name,
        resolveRemoteBeginnerMode(p.expertMode, p.beginnerMode, true)
      );
      r.hostAlert = null;
      const selfExpert = Boolean(r.selfExpertMode);
      raceConn.publish('room:state', {
        hostId: raceConn.clientId,
        hostName: myName,
        hostExpertMode: selfExpert,
        hostBeginnerMode: !selfExpert,
        guestId: ev.senderId,
        guestName: r.opponent.name,
        phrases: state.session?.phrases ?? [],
      });
      if (state.stage === 'ROOM_LOBBY') renderStageBody();
      return;
    }

    if (ev.type === 'room:full') {
      if (r.role === 'guest' && p.targetId === raceConn.clientId) {
        const fullCode = r.code;
        teardownRoom();
        state.roomError = `Room ${fullCode} already has 2 racers.`;
        setStage('IDLE');
        renderStageBody();
      }
      return;
    }

    if (ev.type === 'room:state') {
      if (r.role !== 'guest') return;
      if (p.guestId && p.guestId !== raceConn.clientId) return;
      const validated = validateRemoteRacePhrases(p.phrases, cipherMode);
      if (!validated) return;

      if (joinRetryTimer !== null) {
        window.clearInterval(joinRetryTimer);
        joinRetryTimer = null;
      }
      state.session = {
        runId: `room-${r.code}`,
        phrases: validated,
        totalLetters: validated.reduce((sum, item) => sum + item.letterCount, 0),
        model: 'room-sync',
      };
      r.opponent = createEmptyOpponent(
        p.hostId || ev.senderId,
        p.hostName || 'Host',
        resolveRemoteBeginnerMode(p.hostExpertMode, p.hostBeginnerMode, true)
      );
      r.hostAlert = null;
      if (state.stage === 'ROOM_LOBBY') renderStageBody();
      return;
    }

    if (ev.type === 'room:rematch') {
      if (r.role !== 'guest') return;
      const validated = validateRemoteRacePhrases(p.phrases, cipherMode);
      if (!validated) return;
      state.session = {
        runId: `room-${r.code}`,
        phrases: validated,
        totalLetters: validated.reduce((sum, item) => sum + item.letterCount, 0),
        model: 'room-sync',
      };
      resetRunMetrics();
      r.raceId = null;
      r.opponent = createEmptyOpponent(
        p.hostId || ev.senderId,
        p.hostName || 'Host',
        resolveRemoteBeginnerMode(p.hostExpertMode, p.hostBeginnerMode, true)
      );
      setStage('ROOM_LOBBY');
      renderStageBody();
      return;
    }

    if (ev.type === 'room:ready') {
      if (r.opponent && r.opponent.id === ev.senderId) {
        r.opponent.name = sanitizePlayerHandle(p.name, r.opponent.name);
        if (typeof p.expertMode === 'boolean' || typeof p.beginnerMode === 'boolean') {
          r.opponent.beginnerMode = resolveRemoteBeginnerMode(
            p.expertMode,
            p.beginnerMode,
            r.opponent.beginnerMode
          );
        }
        r.opponent.connected = true;
        r.opponent.lastSeenAt = Date.now();
        if (state.stage === 'ROOM_LOBBY') renderStageBody();
      }
      return;
    }

    if (ev.type === 'race:countdown') {
      if (r.role !== 'guest') return;
      const validated = validateRemoteRacePhrases(p.phrases, cipherMode);
      if (!validated) return;
      if (r.raceId && r.raceId === p.raceId) return;
      state.session = {
        runId: `room-${r.code}`,
        phrases: validated,
        totalLetters: validated.reduce((sum, item) => sum + item.letterCount, 0),
        model: 'room-sync',
      };
      if (!r.opponent) {
        r.opponent = createEmptyOpponent(
          ev.senderId,
          'Host',
          resolveRemoteBeginnerMode(p.hostExpertMode, p.hostBeginnerMode, true)
        );
      } else if (
        typeof p.hostExpertMode === 'boolean' ||
        typeof p.hostBeginnerMode === 'boolean'
      ) {
        r.opponent.beginnerMode = resolveRemoteBeginnerMode(
          p.hostExpertMode,
          p.hostBeginnerMode,
          r.opponent.beginnerMode
        );
      }
      beginCountdownUi(String(p.raceId || 'race-1'), Math.min(5000, Math.max(1500, Number(p.countdownMs) || 3000)));
      return;
    }

    if (ev.type === 'race:progress') {
      if (!r.opponent || r.opponent.id !== ev.senderId) return;
      if (r.raceId && p.raceId && p.raceId !== r.raceId) return;
      r.opponent.connected = true;
      r.opponent.lastSeenAt = Date.now();
      r.opponent.phraseIndex = Math.max(0, Math.min(SPEEDRUN_PHRASE_COUNT - 1, Number(p.phraseIndex) || 0));
      r.opponent.matchedChars = Math.max(0, Number(p.matchedChars) || 0);
      r.opponent.totalChars = Math.max(1, Number(p.totalChars) || getSessionTotalLetters());
      r.opponent.completedPhrases = Math.max(0, Math.min(SPEEDRUN_PHRASE_COUNT, Number(p.completedPhrases) || 0));
      if (typeof p.matchedInput === 'string') {
        r.opponent.matchedInput = p.matchedInput.slice(0, 64);
      }
      if (Number.isFinite(Number(p.elapsedMs))) {
        r.opponent.elapsedMs = Math.max(0, Number(p.elapsedMs));
        r.opponent.elapsedSyncedAt = Date.now();
      }
      if (Number.isFinite(Number(p.accuracy))) {
        r.opponent.accuracy = Number(p.accuracy);
      }
      if (typeof p.expertMode === 'boolean' || typeof p.beginnerMode === 'boolean') {
        r.opponent.beginnerMode = resolveRemoteBeginnerMode(
          p.expertMode,
          p.beginnerMode,
          r.opponent.beginnerMode
        );
      }
      r.opponent.rejection = p.rejection && typeof p.rejection === 'object' ? p.rejection : null;
      if (state.stage === 'RUNNING') updateOpponentBanner();
      else if (state.stage === 'COMPLETED') updateCompletedRaceBanner();
      return;
    }

    if (ev.type === 'race:finish') {
      if (!r.opponent || r.opponent.id !== ev.senderId) return;
      if (r.raceId && p.raceId && p.raceId !== r.raceId) return;
      r.opponent.connected = true;
      r.opponent.lastSeenAt = Date.now();
      r.opponent.finishedFirst = state.stage === 'RUNNING';
      r.opponent.finishedMs = Math.max(100, Number(p.elapsedMs) || 100);
      r.opponent.accuracy = Number(p.accuracy) || 100;
      r.opponent.charsPerSec = Number(p.charsPerSec) || 0;
      if (typeof p.expertMode === 'boolean' || typeof p.beginnerMode === 'boolean') {
        r.opponent.beginnerMode = resolveRemoteBeginnerMode(
          p.expertMode,
          p.beginnerMode,
          r.opponent.beginnerMode
        );
      }
      r.opponent.completedPhrases = SPEEDRUN_PHRASE_COUNT;
      r.opponent.totalChars = Math.max(1, Number(p.totalChars) || getSessionTotalLetters());
      r.opponent.matchedChars = r.opponent.totalChars;
      r.opponent.matchedInput = '';
      if (state.stage === 'RUNNING') {
        playFeedbackTone('error', true);
        renderHeaderAndBars();
        updateOpponentBanner();
      } else if (state.stage === 'COMPLETED') {
        playFeedbackTone('phrase', true);
        updateCompletedRaceBanner();
      }
      return;
    }

    if (ev.type === 'presence:ping') {
      if (r.opponent && r.opponent.id === ev.senderId) {
        const wasOffline = !r.opponent.connected;
        r.opponent.connected = true;
        r.opponent.lastSeenAt = Date.now();
        if (p.name) r.opponent.name = sanitizePlayerHandle(p.name, r.opponent.name);
        if (wasOffline && state.stage === 'ROOM_LOBBY') renderStageBody();
      }
      return;
    }

    if (ev.type === 'presence:leave') {
      if (r.opponent && r.opponent.id === ev.senderId) {
        r.opponent.connected = false;
        if (r.role === 'host' && state.stage === 'ROOM_LOBBY') {
          r.opponent = null;
          r.hostAlert = 'Opponent left the room. Share the code to invite another challenger.';
          renderStageBody();
        } else if (state.stage === 'RUNNING') {
          updateOpponentBanner();
        } else if (state.stage === 'COMPLETED') {
          updateCompletedRaceBanner();
        }
      }
    }
  }

  async function createRaceRoom() {
    teardownRoom();
    fetchAbort?.abort();
    resetRunMetrics();
    state.genError = null;
    state.roomError = null;
    state.raceMode = 'room';

    const cleanName = state.playerName.trim();
    if (cleanName) savePlayerName(cleanName);
    const myName = sanitizePlayerHandle(cleanName, 'Host');
    const code = generateRoomCode();

    state.room = {
      code,
      role: 'host',
      status: 'connecting',
      raceId: null,
      countdownSeconds: 0,
      copiedKind: null,
      selfExpertMode: false,
      opponent: null,
      hostAlert: null,
    };
    state.raceModalOpen = false;
    setStage('ROOM_CONNECTING');
    renderStageBody();

    const controller = new AbortController();
    raceConnectAbort = controller;

    try {
      const [sessionData, conn] = await Promise.all([
        preloadedSession
          ? Promise.resolve(preloadedSession).then((s) => {
              preloadedSession = null;
              return s;
            })
          : generateSpeedrunSession({ cipherMode }),
        connectRaceRoom({
          roomCode: code,
          role: 'host',
          playerName: myName,
          signal: controller.signal,
          cipherMode,
          onStatusChange: (status) => {
            if (state.room) state.room.status = status;
          },
          onEvent: handleRoomEvent,
        }),
      ]);

      if (destroyed || controller.signal.aborted) {
        conn.destroy();
        return;
      }

      state.session = sessionData;
      raceConn = conn;
      setStage('ROOM_LOBBY');
      startPresenceMonitor();
      void startBackgroundPreload();
      renderStageBody();
    } catch (err) {
      if (err?.name === 'AbortError' || destroyed) return;
      teardownRoom();
      state.roomError = err instanceof Error ? err.message : 'Unable to create live race room.';
      setStage('IDLE');
      renderStageBody();
    }
  }

  async function joinRaceRoom(rawCode) {
    const code = normalizeRoomCode(rawCode);
    if (code.length < 4) {
      state.roomError = 'Room code must be 4–6 characters.';
      renderStageBody();
      return;
    }

    teardownRoom();
    fetchAbort?.abort();
    resetRunMetrics();
    state.genError = null;
    state.roomError = null;
    state.raceMode = 'room';
    state.joinCodeInput = code;

    const cleanName = state.playerName.trim();
    if (cleanName) savePlayerName(cleanName);
    const myName = sanitizePlayerHandle(cleanName, 'Challenger');

    state.room = {
      code,
      role: 'guest',
      status: 'connecting',
      raceId: null,
      countdownSeconds: 0,
      copiedKind: null,
      selfExpertMode: false,
      opponent: null,
      hostAlert: null,
    };
    state.raceModalOpen = false;
    state.session = null;
    setStage('ROOM_CONNECTING');
    renderStageBody();

    const controller = new AbortController();
    raceConnectAbort = controller;

    try {
      const conn = await connectRaceRoom({
        roomCode: code,
        role: 'guest',
        playerName: myName,
        signal: controller.signal,
        cipherMode,
        onStatusChange: (status) => {
          if (state.room) state.room.status = status;
        },
        onEvent: handleRoomEvent,
      });

      if (destroyed || controller.signal.aborted) {
        conn.destroy();
        return;
      }

      raceConn = conn;
      setStage('ROOM_LOBBY');
      startPresenceMonitor();

      const sendJoin = () => {
        const handle = sanitizePlayerHandle(state.playerName, 'Challenger');
        const selfExpert = Boolean(state.room?.selfExpertMode);
        raceConn?.publish('room:join', {
          name: handle,
          expertMode: selfExpert,
          beginnerMode: !selfExpert,
        });
      };
      sendJoin();

      let attempts = 0;
      joinRetryTimer = window.setInterval(() => {
        if (destroyed || state.stage !== 'ROOM_LOBBY' || state.session) {
          window.clearInterval(joinRetryTimer);
          joinRetryTimer = null;
          return;
        }
        attempts += 1;
        sendJoin();
        if (attempts === 8 && state.room && !state.session) {
          state.room.hostAlert = `Still waiting for Host in room ${code}. Ask your friend to keep their room open.`;
          renderStageBody();
        }
      }, 1500);

      renderStageBody();
    } catch (err) {
      if (err?.name === 'AbortError' || destroyed) return;
      teardownRoom();
      state.roomError = err instanceof Error ? err.message : 'Unable to join live race room.';
      setStage('IDLE');
      renderStageBody();
    }
  }

  async function generateSpeedrun() {
    teardownRoom();
    state.raceMode = 'solo';
    stopTimerLoop();
    clearRejection();
    clearSoloTimers();
    fetchAbort?.abort();
    const controller = new AbortController();
    fetchAbort = controller;

    resetRunMetrics();
    state.genError = null;
    state.roomError = null;

    const applyReadySession = (data) => {
      state.session = data;
      setStage('READY');
      renderStageBody();
      void startBackgroundPreload();
    };

    if (preloadedSession && isValidSpeedrunSession(preloadedSession)) {
      const ready = preloadedSession;
      preloadedSession = null;
      applyReadySession(ready);
      return;
    }
    preloadedSession = null;

    state.session = null;
    setStage('LOADING');
    renderStageBody();

    try {
      let data = null;
      if (preloadPromise) {
        data = await preloadPromise;
        if (data) preloadedSession = null;
      }
      if (!isValidSpeedrunSession(data)) {
        data = await generateSpeedrunSession({ cipherMode });
      }
      if (destroyed || fetchAbort !== controller) return;
      if (!isValidSpeedrunSession(data)) {
        throw new Error(`Could not generate valid ${SPEEDRUN_PHRASE_COUNT}-phrase 80-letter speedrun set.`);
      }
      applyReadySession(data);
    } catch (err) {
      if (err?.name === 'AbortError' || destroyed) return;
      state.genError = err instanceof Error ? err.message : 'Speedrun generation failed.';
      setStage('IDLE');
      renderStageBody();
    }
  }

  function abortRun() {
    fetchAbort?.abort();
    teardownRoom();
    resetRunMetrics();
    state.session = null;
    setStage('IDLE');
    renderStageBody();
  }

  function handleKeyPress(key) {
    if (!state.session) return;
    if (state.stage !== 'RUNNING') return;
    if (key === 'Backspace') return;
    const currentPhrase = state.session.phrases[state.phraseIndex];
    if (!currentPhrase) return;

    const outcome = evaluateArcadeKeystroke(currentPhrase.plain, state.matchedInput, key, {
      autoSkipSpace: false,
    });
    if (outcome.reason === 'ignored') return;

    const now = performance.now();
    state.totalKeystrokes += 1;

    const isSpaceStep = outcome.expectedChar === ' ' || outcome.reason === 'need_space';
    if (!isSpaceStep) {
      state.letterTotalKeystrokes += 1;
    }

    if (outcome.accepted) {
      clearRejection();
      state.correctKeystrokes += 1;
      state.matchedInput = outcome.nextMatchedInput;

      if (outcome.expectedChar === ' ') {
        lastLetterReadyAt = now;
      } else if (outcome.expectedChar && outcome.expectedChar >= 'A' && outcome.expectedChar <= 'Z') {
        state.letterCorrectKeystrokes += 1;
        const deltaMs = Math.max(20, Math.min(15000, now - (lastLetterReadyAt ?? timerStart ?? now)));
        lastLetterReadyAt = now;
        const prev = state.letterTimings[outcome.expectedChar] || { totalMs: 0, count: 0 };
        state.letterTimings[outcome.expectedChar] = {
          totalMs: prev.totalMs + deltaMs,
          count: prev.count + 1,
        };
      }

      if (outcome.isExactMatch) {
        const phraseStart = lastPhraseStart ?? timerStart ?? now;
        const splitMs = Math.max(0, now - phraseStart);
        lastPhraseStart = now;
        lastLetterReadyAt = now;
        state.splits.push({ phrase: currentPhrase, splitMs });

        if (state.phraseIndex + 1 < state.session.phrases.length) {
          playFeedbackTone('phrase', true);
          state.phraseIndex += 1;
          state.matchedInput = '';
          renderHeaderAndBars();
          updateActiveBoard();
          spawnSparkBurst(el.body.querySelector('[data-sr-board-mount]'), 8);
          publishLiveProgress(true);
        } else {
          stopTimerLoop();
          if (progressHeartbeatTimer !== null) {
            window.clearInterval(progressHeartbeatTimer);
            progressHeartbeatTimer = null;
          }
          const finalMs = timerStart !== null ? Math.max(100, now - timerStart) : Math.max(100, splitMs);
          state.elapsedMs = finalMs;
          setStage('COMPLETED');
          playFeedbackTone('finish', true);
          if (state.raceMode === 'room' && raceConn && state.room) {
            const totalChars = getSessionTotalLetters();
            const accuracy = getAccuracyPct();
            const charsPerSec = finalMs > 0 ? Math.round((totalChars / (finalMs / 1000)) * 100) / 100 : 0;
            const selfExpert = Boolean(state.room.selfExpertMode);
            raceConn.publish('race:finish', {
              raceId: state.room.raceId,
              elapsedMs: Math.round(finalMs),
              accuracy,
              charsPerSec,
              totalChars,
              expertMode: selfExpert,
              beginnerMode: !selfExpert,
            });
          }
          renderStageBody();
          if (getCurrentGlobalUser()) {
            void recordLevelForCompletedRun();
          }
          if (
            getCurrentGlobalUser() &&
            isLeaderboardRunEligible({
              raceMode: state.raceMode,
              selfExpertMode: state.room?.selfExpertMode,
              accuracy: getAccuracyPct(),
              minAccuracy: MIN_LEADERBOARD_ACCURACY,
            }).eligible
          ) {
            void saveCompletedScoreGlobally();
          }
        }
      } else {
        playFeedbackTone('correct', true);
        renderHeaderAndBars();
        updateActiveBoard();
        publishLiveProgress(false);
      }
    } else {
      playFeedbackTone('error', true);
      const slotIdx = outcome.rejectedAtCharIndex ?? state.matchedInput.length;
      const rejectChar = outcome.attemptedKey === ' ' ? '⎵' : outcome.attemptedKey;
      renderHeaderAndBars();
      triggerRejection(slotIdx, rejectChar, outcome.reason);
      publishLiveProgress(false);
    }
  }

  function onKeyDown(e) {
    if (state.stage === 'READY' && state.raceMode === 'solo') {
      if (e.key === 'Escape') {
        e.preventDefault();
        abortRun();
      }
      return;
    }
    if (state.raceModalOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeRaceEntryModal({ restoreFocus: true });
      }
      return;
    }
    if (state.stage !== 'RUNNING') return;
    if (!state.session) return;
    if (isEditableTextTarget(e.target)) return;

    if (e.metaKey || e.ctrlKey || e.altKey) {
      const lower = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && (lower === 'a' || lower === 'c' || lower === 'v' || lower === 'x')) {
        e.preventDefault();
      }
      return;
    }

    if (e.key === 'Backspace') {
      e.preventDefault();
      return;
    }

    if (e.repeat) return;

    if (e.key === ' ' || /^[a-zA-Z]$/.test(e.key)) {
      e.preventDefault();
      handleKeyPress(e.key);
    }
  }

  window.addEventListener('keydown', onKeyDown);

  syncFocusAndActive();
  renderStageBody();
  void startBackgroundPreload();
  if (cleanInitialRoom.length >= 4) {
    void joinRaceRoom(cleanInitialRoom);
  } else if (autoStart) {
    void generateSpeedrun();
  }

  return {
    refreshLeaderboard: () => {
      renderLeaderboardSection();
    },
    onAuthChanged: (user) => {
      if (state.stage === 'COMPLETED') {
        if (user) {
          void recordLevelForCompletedRun();
        }
        if (
          user &&
          state.savedRank === null &&
          !state.isSubmittingGlobal &&
          isLeaderboardRunEligible({
            raceMode: state.raceMode,
            selfExpertMode: state.room?.selfExpertMode,
            accuracy: getAccuracyPct(),
            minAccuracy: MIN_LEADERBOARD_ACCURACY,
          }).eligible
        ) {
          void saveCompletedScoreGlobally();
        } else {
          renderStageBody();
        }
      } else {
        renderLeaderboardSection();
      }
    },
    destroy: () => {
      destroyed = true;
      state.raceModalOpen = false;
      renderModals();
      onActiveChange?.(false);
      onFocusModeChange?.(false);
      onLobbyAmbientChange?.(false);
      window.removeEventListener('keydown', onKeyDown);
      stopTimerLoop();
      clearRejection();
      clearSoloTimers();
      if (copiedResetTimer !== null) window.clearTimeout(copiedResetTimer);
      fetchAbort?.abort();
      preloadAbort?.abort();
      teardownRoom();
    },
  };
}
