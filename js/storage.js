export const STATS_STORAGE_KEY = 'cipher26_train_letter_stats_v1';
export const MORSE_STATS_STORAGE_KEY = 'ciphermorse_train_letter_stats_v1';
export const PLAYER_NAME_KEY = 'cipher26_player_name_v1';

function getStatsKey(cipherMode = 'a1z26') {
  return cipherMode === 'morse' ? MORSE_STATS_STORAGE_KEY : STATS_STORAGE_KEY;
}

export function loadLetterStats(cipherMode = 'a1z26') {
  try {
    const raw = localStorage.getItem(getStatsKey(cipherMode));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveLetterStats(stats, cipherMode = 'a1z26') {
  const key = getStatsKey(cipherMode);
  try {
    if (!stats || Object.keys(stats).length === 0) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(stats));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function loadPlayerName() {
  try {
    return localStorage.getItem(PLAYER_NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

export function savePlayerName(name) {
  try {
    if (!name) {
      localStorage.removeItem(PLAYER_NAME_KEY);
    } else {
      localStorage.setItem(PLAYER_NAME_KEY, name);
    }
  } catch {
    // Ignore storage errors
  }
}
