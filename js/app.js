import {
  MAX_LEADERBOARD_ENTRIES,
  fetchDualGlobalLeaderboards,
  fetchOrCreateUserProfile,
  getCurrentGlobalUser,
  initGlobalLeaderboard,
  onGlobalAuthChange,
  signInWithGoogleForLeaderboard,
} from './globalLeaderboard.js';
import { renderLeaderboardView } from './leaderboardView.js';
import {
  computePlayerLevelSummary,
  openLevelDetailsModal,
  renderLevelCircleMarkup,
  renderLevelDetailsPanelHtml,
} from './levelSystem.js';
import { MORSE_ALPHABET_MAP } from './morse.js';
import { normalizeRoomCode } from './raceClient.js';
import { mountSpeedrunMode } from './speedrunMode.js';
import { savePlayerName } from './storage.js';
import { mountTrainMode } from './trainMode.js';

export const MODE_NAV_ORDER = Object.freeze({
  train: 0,
  speedrun: 1,
  leaderboard: 2,
});

export function getModeSlideDirection(fromMode, toMode) {
  const fromIdx = MODE_NAV_ORDER[fromMode];
  const toIdx = MODE_NAV_ORDER[toMode];
  if (fromIdx === undefined || toIdx === undefined || fromIdx === toIdx) {
    return null;
  }
  return toIdx > fromIdx ? 'left' : 'right';
}

const MORSE_SPACE_SYMBOLS = Object.freeze(Object.values(MORSE_ALPHABET_MAP));

export function buildLobbySpaceSymbols(cipherMode = 'a1z26', count = 56) {
  const pool =
    cipherMode === 'morse'
      ? MORSE_SPACE_SYMBOLS
      : Array.from({ length: 26 }, (_, i) => String(i + 1));
  const total = Math.max(1, Number(count) || 56);
  const goldenAngle = 2.399963229728653; // radians (~137.508 deg)
  const items = [];
  for (let i = 0; i < total; i++) {
    const symbolIdx = (i * 7 + Math.floor(i / 26) * 3) % pool.length;
    const angle = (i * goldenAngle) % (Math.PI * 2);
    const radiusScale = 56 + (i % 4) * 3.8; // 56..67.4 vw/vh -> cleanly reaches viewport edge
    const txVw = Math.round(Math.cos(angle) * radiusScale * 100) / 100;
    const tyVh = Math.round(Math.sin(angle) * radiusScale * 100) / 100;
    const durationSec = Math.round((11.5 + (i % 6) * 1.4) * 100) / 100;
    const delaySec = Math.round(-((i / total) * durationSec) * 100) / 100;
    const endScale = Math.round((1.38 + (i % 5) * 0.16) * 100) / 100;
    const peakOpacity = Math.round(((0.22 + (i % 4) * 0.045) / 2) * 1000) / 1000;
    const fontSizeRem = Math.round((0.95 + (i % 3) * 0.18) * 100) / 100;
    items.push({
      text: pool[symbolIdx],
      txVw,
      tyVh,
      durationSec,
      delaySec,
      endScale,
      peakOpacity,
      fontSizeRem,
    });
  }
  return items;
}

function getInitialRoute() {
  const params = new URLSearchParams(window.location.search);
  const paramMode = params.get('mode');
  const autostart = params.get('autostart') === '1';
  const room = normalizeRoomCode(params.get('room') ?? '');
  if (room.length >= 4) {
    return { mode: 'speedrun', autostart: false, initialRoomCode: room };
  }
  if (paramMode === 'speedrun' || paramMode === 'leaderboard') {
    return { mode: paramMode, autostart, initialRoomCode: '' };
  }
  if (autostart) {
    return { mode: 'speedrun', autostart: true, initialRoomCode: '' };
  }
  return { mode: 'train', autostart: false, initialRoomCode: '' };
}

function initApp() {
  const cipherMode = document.body?.dataset?.cipherMode === 'morse' ? 'morse' : 'a1z26';
  const appShellEl = document.getElementById('app-shell');
  const headerEl = document.getElementById('app-header');
  const mainEl = document.getElementById('app-main');
  const spaceFieldEl = document.querySelector('[data-lobby-space-field]');
  const brandBtn = document.getElementById('brand-home-btn');
  const levelBtn = document.getElementById('header-level-btn');
  const ctaWrap = document.getElementById('header-cta-wrap');
  const signInBtn = document.getElementById('header-signin-btn');
  const ctaBtn = document.getElementById('header-cta-btn');
  const navButtons = Array.from(document.querySelectorAll('[data-nav-mode]'));

  if (spaceFieldEl) {
    const driftItems = buildLobbySpaceSymbols(cipherMode, 56);
    spaceFieldEl.innerHTML = driftItems
      .map(
        (item) => `
          <span
            class="space-drift-symbol ${cipherMode === 'morse' ? 'is-morse' : ''}"
            style="--tx:${item.txVw}vw;--ty:${item.tyVh}vh;--dur:${item.durationSec}s;--delay:${item.delaySec}s;--end-scale:${item.endScale};--peak-opacity:${item.peakOpacity};font-size:${item.fontSizeRem}rem;"
          >${item.text}</span>
        `
      )
      .join('');
  }

  const initial = getInitialRoute();
  let mode = initial.mode;
  let hasMountedOnce = false;
  let isSpeedrunActive = false;
  let isFocusMode = false;
  let isLobbyAmbient = false;

  let ioLeaderboardEntries = [];
  let morseLeaderboardEntries = [];
  let globalLeaderboard = [];
  let isGlobalLoading = true;
  let globalError = null;
  let isSignInPending = false;
  let currentUser = getCurrentGlobalUser();
  let userLevelProfile = null;
  let recentEntryId = null;

  let cleanupCurrentView = null;
  let activeSpeedrunCtrl = null;
  let currentStageSlot = null;
  let leaderboardMountEl = null;
  let leaderboardLevelBoxEl = null;
  let activeLevelModalCtrl = null;

  function getPlayerLevelSummary() {
    if (userLevelProfile) return userLevelProfile;
    return computePlayerLevelSummary({ bestIoMs: null, bestMorseMs: null });
  }

  function getLevelPanelProps() {
    return {
      summary: getPlayerLevelSummary(),
      ioEntries: ioLeaderboardEntries,
      morseEntries: morseLeaderboardEntries,
      uid: currentUser?.uid ?? null,
      playerName: currentUser?.firstName || '',
      isLeaderboardLoading: isGlobalLoading,
    };
  }

  function syncOpenLevelModal() {
    if (!activeLevelModalCtrl?.isOpen?.()) return;
    activeLevelModalCtrl.update(getLevelPanelProps());
  }

  function syncHeaderLevelBadge() {
    if (!levelBtn) return;
    if (!currentUser) {
      levelBtn.classList.add('hidden');
      levelBtn.setAttribute('aria-hidden', 'true');
      levelBtn.disabled = true;
      levelBtn.innerHTML = '';
      if (activeLevelModalCtrl?.isOpen?.()) {
        activeLevelModalCtrl.close();
        activeLevelModalCtrl = null;
      }
      return;
    }

    const summary = getPlayerLevelSummary();
    levelBtn.innerHTML = renderLevelCircleMarkup({
      flooredLevel: summary.flooredLevel,
      progressFraction: summary.progressFraction,
      showRing: true,
      size: 'sm',
    });
    levelBtn.classList.remove('hidden');
    levelBtn.removeAttribute('aria-hidden');
    levelBtn.disabled = false;
    levelBtn.setAttribute(
      'aria-label',
      `Level ${summary.flooredLevel} — View player level and best times`
    );
  }

  function syncFocusShell() {
    const focusActive = mode === 'speedrun' && isFocusMode;
    const lobbyActive = mode === 'speedrun' && isLobbyAmbient;
    appShellEl.classList.toggle('is-focus-mode', focusActive);
    document.body.classList.toggle('is-focus-mode', focusActive);
    appShellEl.classList.toggle('is-waiting-lobby', lobbyActive);
    document.body.classList.toggle('is-waiting-lobby', lobbyActive);
  }

  function syncHeaderVisibility() {
    const hideHeader = mode === 'speedrun' && isSpeedrunActive;
    headerEl.classList.toggle('hidden', hideHeader);
    syncFocusShell();
  }

  function syncHeaderControls() {
    navButtons.forEach((btn) => {
      const active = btn.dataset.navMode === mode;
      btn.classList.toggle('is-active', active);
      if (active) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.removeAttribute('aria-current');
      }
    });

    const hideJoinBtn = mode === 'speedrun';
    ctaBtn.textContent = 'Join Game';
    ctaBtn.classList.toggle('hidden', hideJoinBtn);
    ctaBtn.disabled = hideJoinBtn;

    const hideSignInBtn = Boolean(currentUser);
    if (signInBtn) {
      signInBtn.classList.toggle('hidden', hideSignInBtn);
      signInBtn.disabled = hideSignInBtn || isSignInPending;
      if (hideSignInBtn) {
        signInBtn.setAttribute('aria-hidden', 'true');
      } else {
        signInBtn.removeAttribute('aria-hidden');
      }
    }

    const hideAllCtas = hideJoinBtn && hideSignInBtn;
    ctaWrap?.classList.toggle('is-hidden-cta', hideAllCtas);
    if (hideAllCtas) {
      ctaWrap?.setAttribute('aria-hidden', 'true');
    } else {
      ctaWrap?.removeAttribute('aria-hidden');
    }
    syncHeaderLevelBadge();
    syncHeaderVisibility();
  }

  function getLeaderboardState() {
    return {
      entries: globalLeaderboard,
      isLoading: isGlobalLoading,
      error: globalError,
      currentUser,
    };
  }

  function paintActiveLeaderboard() {
    if (!hasMountedOnce) return;
    if (mode === 'leaderboard') {
      renderLeaderboardMode();
    } else if (mode === 'speedrun' && activeSpeedrunCtrl) {
      activeSpeedrunCtrl.refreshLeaderboard();
    }
  }

  async function refreshUserProfile() {
    if (!currentUser) {
      userLevelProfile = null;
      syncHeaderLevelBadge();
      syncOpenLevelModal();
      paintActiveLeaderboard();
      return;
    }
    try {
      const profile = await fetchOrCreateUserProfile();
      if (!currentUser || !profile || profile.uid !== currentUser.uid) return;
      userLevelProfile = profile;
      syncHeaderLevelBadge();
      syncOpenLevelModal();
      paintActiveLeaderboard();
    } catch {
      // ignore transient fetch issues; local fallback stays Level 1 until synced
    }
  }

  async function refreshGlobalLeaderboard() {
    isGlobalLoading = true;
    globalError = null;
    paintActiveLeaderboard();
    syncOpenLevelModal();
    try {
      const { ioEntries, morseEntries } = await fetchDualGlobalLeaderboards(null);
      ioLeaderboardEntries = ioEntries;
      morseLeaderboardEntries = morseEntries;
      globalLeaderboard = cipherMode === 'morse' ? morseEntries : ioEntries;
      globalError = null;
    } catch {
      globalError = 'Could not reach the global leaderboard right now.';
    } finally {
      isGlobalLoading = false;
      paintActiveLeaderboard();
      syncOpenLevelModal();
    }
  }

  function refreshLeaderboard() {
    void refreshGlobalLeaderboard();
  }

  async function handleGlobalSignIn() {
    if (isSignInPending || currentUser) return;
    isSignInPending = true;
    syncHeaderControls();
    try {
      globalError = null;
      await signInWithGoogleForLeaderboard();
    } catch (err) {
      globalError = err instanceof Error ? err.message : 'Google sign-in failed.';
      paintActiveLeaderboard();
    } finally {
      isSignInPending = false;
      syncHeaderControls();
    }
  }

  function renderLeaderboardMode(targetHost = currentStageSlot) {
    if (!targetHost) return;
    if (!leaderboardMountEl || !targetHost.contains(leaderboardMountEl)) {
      targetHost.innerHTML = `
        <div class="leaderboard-page-wrap">
          <section
            aria-label="Player Level & Personal Bests"
            class="game-card leaderboard-level-card hidden"
            data-lb-level-card
          ></section>
          <div class="leaderboard-main-slot" data-lb-page-mount></div>
        </div>
      `;
      leaderboardLevelBoxEl = targetHost.querySelector('[data-lb-level-card]');
      leaderboardMountEl = targetHost.querySelector('[data-lb-page-mount]');
    }

    if (leaderboardLevelBoxEl) {
      const showLevelBox = Boolean(currentUser);
      leaderboardLevelBoxEl.classList.toggle('hidden', !showLevelBox);
      if (showLevelBox) {
        leaderboardLevelBoxEl.innerHTML = renderLevelDetailsPanelHtml(getLevelPanelProps());
      } else {
        leaderboardLevelBoxEl.innerHTML = '';
      }
    }

    const lb = getLeaderboardState();
    renderLeaderboardView(leaderboardMountEl, {
      entries: lb.entries,
      highlightEntryId: recentEntryId,
      maxEntries: MAX_LEADERBOARD_ENTRIES,
      isLoading: lb.isLoading,
      error: lb.error,
      onRefresh: refreshLeaderboard,
      onStartSpeedrun: () => setMode('speedrun', { autoStartSpeedrun: true }),
      compact: false,
      cipherMode,
    });
  }

  function setMode(
    nextMode,
    { autoStartSpeedrun = false, initialRoomCode = '', openRaceModal = false, openRaceTab = 'join' } = {}
  ) {
    const prevMode = mode;
    const slideDir = hasMountedOnce ? getModeSlideDirection(prevMode, nextMode) : null;

    // Remove any leftover exiting layer from a prior rapid switch
    mainEl.querySelectorAll('[data-page-leaving]').forEach((el) => el.remove());

    let leavingSlot = null;
    if (slideDir && currentStageSlot && currentStageSlot.parentNode === mainEl) {
      leavingSlot = currentStageSlot;
      leavingSlot.dataset.pageLeaving = '1';
      leavingSlot.setAttribute('aria-hidden', 'true');
      leavingSlot.inert = true;
      leavingSlot.classList.remove('is-enter-from-left', 'is-enter-from-right');
      leavingSlot.classList.add(
        'is-leaving',
        slideDir === 'left' ? 'is-exit-to-left' : 'is-exit-to-right'
      );
    } else if (currentStageSlot && currentStageSlot.parentNode === mainEl) {
      currentStageSlot.remove();
    }

    if (cleanupCurrentView) {
      cleanupCurrentView();
      cleanupCurrentView = null;
    }
    activeSpeedrunCtrl = null;
    leaderboardMountEl = null;
    leaderboardLevelBoxEl = null;
    mode = nextMode;
    hasMountedOnce = true;

    if (nextMode !== 'speedrun') {
      isSpeedrunActive = false;
      isFocusMode = false;
      isLobbyAmbient = false;
    }
    syncHeaderControls();

    const nextSlot = document.createElement('div');
    nextSlot.className = 'page-stage-slot';
    if (slideDir) {
      nextSlot.classList.add(
        slideDir === 'left' ? 'is-enter-from-right' : 'is-enter-from-left'
      );
    }
    mainEl.appendChild(nextSlot);
    currentStageSlot = nextSlot;

    if (leavingSlot) {
      let cleanedLeave = false;
      const removeLeaving = () => {
        if (cleanedLeave) return;
        cleanedLeave = true;
        leavingSlot.remove();
      };
      leavingSlot.addEventListener('animationend', removeLeaving, { once: true });
      window.setTimeout(removeLeaving, 240);
    }

    if (slideDir) {
      const clearEnter = () => {
        nextSlot.classList.remove('is-enter-from-left', 'is-enter-from-right');
      };
      nextSlot.addEventListener('animationend', clearEnter, { once: true });
      window.setTimeout(clearEnter, 240);
    }

    if (mode === 'train') {
      cleanupCurrentView = mountTrainMode(nextSlot, {
        cipherMode,
        onResetUserData: () => {
          recentEntryId = null;
          savePlayerName('');
        },
      });
    } else if (mode === 'speedrun') {
      const ctrl = mountSpeedrunMode(nextSlot, {
        cipherMode,
        getLeaderboardState,
        getPlayerLevelSummary,
        onUserProfileUpdated: (res) => {
          if (res?.summary) {
            userLevelProfile = { uid: res.uid, ...res.summary };
            syncHeaderLevelBadge();
            syncOpenLevelModal();
            paintActiveLeaderboard();
          }
        },
        onRefreshLeaderboard: refreshLeaderboard,
        onLeaderboardUpdated: ({ globalEntries, newId }) => {
          if (Array.isArray(globalEntries)) {
            globalLeaderboard = globalEntries;
            if (cipherMode === 'morse') {
              morseLeaderboardEntries = globalEntries;
            } else {
              ioLeaderboardEntries = globalEntries;
            }
          }
          if (newId) recentEntryId = newId;
          syncOpenLevelModal();
          paintActiveLeaderboard();
        },
        autoStart: autoStartSpeedrun,
        initialRoomCode,
        openRaceModal,
        openRaceTab,
        onActiveChange: (active) => {
          isSpeedrunActive = active;
          syncHeaderVisibility();
        },
        onFocusModeChange: (focus) => {
          isFocusMode = Boolean(focus);
          syncFocusShell();
        },
        onLobbyAmbientChange: (lobbyAmbient) => {
          isLobbyAmbient = Boolean(lobbyAmbient);
          syncFocusShell();
        },
      });
      activeSpeedrunCtrl = ctrl;
      cleanupCurrentView = ctrl.destroy;
    } else {
      renderLeaderboardMode(nextSlot);
    }
  }

  brandBtn.addEventListener('click', () => setMode('train'));

  levelBtn?.addEventListener('click', () => {
    if (!currentUser) return;
    activeLevelModalCtrl = openLevelDetailsModal(getLevelPanelProps());
    void refreshUserProfile();
    if (!isGlobalLoading && (ioLeaderboardEntries.length === 0 || morseLeaderboardEntries.length === 0)) {
      void refreshGlobalLeaderboard();
    }
  });

  navButtons.forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.dataset.navMode));
  });

  signInBtn?.addEventListener('click', () => {
    void handleGlobalSignIn();
  });

  ctaBtn.addEventListener('click', () => {
    setMode('speedrun', { openRaceModal: true, openRaceTab: 'join' });
  });

  onGlobalAuthChange((user) => {
    currentUser = user;
    if (!user) {
      userLevelProfile = null;
    }
    syncHeaderControls();
    if (user) {
      void refreshUserProfile();
    }
    if (activeSpeedrunCtrl) {
      activeSpeedrunCtrl.onAuthChanged?.(user);
    }
    paintActiveLeaderboard();
  });

  void initGlobalLeaderboard().then(() => {
    void refreshGlobalLeaderboard();
    if (currentUser) {
      void refreshUserProfile();
    }
  });

  setMode(initial.mode, {
    autoStartSpeedrun: initial.autostart,
    initialRoomCode: initial.initialRoomCode,
  });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
  } else {
    initApp();
  }
}

