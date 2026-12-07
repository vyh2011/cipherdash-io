import {
  MAX_LEADERBOARD_ENTRIES,
  fetchGlobalLeaderboardEntries,
  getCurrentGlobalUser,
  initGlobalLeaderboard,
  onGlobalAuthChange,
  signInWithGoogleForLeaderboard,
} from './globalLeaderboard.js';
import { renderLeaderboardView } from './leaderboardView.js';
import { normalizeRoomCode } from './raceClient.js';
import { mountSpeedrunMode } from './speedrunMode.js';
import { savePlayerName } from './storage.js';
import { mountTrainMode } from './trainMode.js';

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
  const brandBtn = document.getElementById('brand-home-btn');
  const ctaWrap = document.getElementById('header-cta-wrap');
  const signInBtn = document.getElementById('header-signin-btn');
  const ctaBtn = document.getElementById('header-cta-btn');
  const navButtons = Array.from(document.querySelectorAll('[data-nav-mode]'));

  const initial = getInitialRoute();
  let mode = initial.mode;
  let isSpeedrunActive = false;
  let isFocusMode = false;

  let globalLeaderboard = [];
  let isGlobalLoading = true;
  let globalError = null;
  let isSignInPending = false;
  let currentUser = getCurrentGlobalUser();
  let recentEntryId = null;

  let cleanupCurrentView = null;
  let activeSpeedrunCtrl = null;

  function syncFocusShell() {
    const focusActive = mode === 'speedrun' && isFocusMode;
    appShellEl.classList.toggle('is-focus-mode', focusActive);
    document.body.classList.toggle('is-focus-mode', focusActive);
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
    if (mode === 'leaderboard') {
      renderLeaderboardMode();
    } else if (mode === 'speedrun' && activeSpeedrunCtrl) {
      activeSpeedrunCtrl.refreshLeaderboard();
    }
  }

  async function refreshGlobalLeaderboard() {
    isGlobalLoading = true;
    globalError = null;
    paintActiveLeaderboard();
    try {
      const entries = await fetchGlobalLeaderboardEntries(MAX_LEADERBOARD_ENTRIES, cipherMode);
      globalLeaderboard = entries;
      globalError = null;
    } catch {
      globalError = 'Could not reach the global leaderboard right now.';
    } finally {
      isGlobalLoading = false;
      paintActiveLeaderboard();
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

  function renderLeaderboardMode() {
    mainEl.innerHTML = '<div class="leaderboard-page-wrap" data-lb-page-mount></div>';
    const mount = mainEl.querySelector('[data-lb-page-mount]');
    const lb = getLeaderboardState();
    renderLeaderboardView(mount, {
      entries: lb.entries,
      highlightEntryId: recentEntryId,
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
    if (cleanupCurrentView) {
      cleanupCurrentView();
      cleanupCurrentView = null;
    }
    activeSpeedrunCtrl = null;
    mode = nextMode;
    if (nextMode !== 'speedrun') {
      isSpeedrunActive = false;
      isFocusMode = false;
    }
    syncHeaderControls();

    if (mode === 'train') {
      cleanupCurrentView = mountTrainMode(mainEl, {
        cipherMode,
        onResetUserData: () => {
          recentEntryId = null;
          savePlayerName('');
        },
      });
    } else if (mode === 'speedrun') {
      const ctrl = mountSpeedrunMode(mainEl, {
        cipherMode,
        getLeaderboardState,
        onRefreshLeaderboard: refreshLeaderboard,
        onLeaderboardUpdated: ({ globalEntries, newId }) => {
          if (Array.isArray(globalEntries)) globalLeaderboard = globalEntries;
          if (newId) recentEntryId = newId;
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
      });
      activeSpeedrunCtrl = ctrl;
      cleanupCurrentView = ctrl.destroy;
    } else {
      renderLeaderboardMode();
    }
  }

  brandBtn.addEventListener('click', () => setMode('train'));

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
    syncHeaderControls();
    if (activeSpeedrunCtrl) {
      activeSpeedrunCtrl.onAuthChanged?.(user);
    }
    paintActiveLeaderboard();
  });

  void initGlobalLeaderboard().then(() => refreshGlobalLeaderboard());

  setMode(initial.mode, {
    autoStartSpeedrun: initial.autostart,
    initialRoomCode: initial.initialRoomCode,
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}
