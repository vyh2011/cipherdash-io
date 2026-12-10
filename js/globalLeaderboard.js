import { ALPHABET, SPEEDRUN_TOTAL_LETTERS } from './a1z26.js';
import {
  computePlayerLevelSummary,
  evaluateProfileRecordUpdate,
} from './levelSystem.js';

const FIREBASE_APP_CDN = 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
const FIREBASE_AUTH_CDN = 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
const FIREBASE_FIRESTORE_CDN = 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
const LEADERBOARD_COLLECTION = 'leaderboard_entries';
const MORSE_LEADERBOARD_COLLECTION = 'morse_leaderboard_entries';
const USER_PROFILES_COLLECTION = 'user_profiles';
export const MAX_LEADERBOARD_ENTRIES = 20;

export function getLeaderboardCollection(cipherMode = 'a1z26') {
  return cipherMode === 'morse' ? MORSE_LEADERBOARD_COLLECTION : LEADERBOARD_COLLECTION;
}

export function sortLeaderboardEntries(entries = []) {
  return [...entries].sort((a, b) => {
    const diff = (Number(a?.elapsedMs) || 0) - (Number(b?.elapsedMs) || 0);
    if (diff !== 0) return diff;
    const timeA = Date.parse(a?.createdAt || '') || 0;
    const timeB = Date.parse(b?.createdAt || '') || 0;
    if (timeA !== timeB) return timeA - timeB;
    return String(a?.id || '').localeCompare(String(b?.id || ''));
  });
}

export function planTop20LeaderboardMutation(
  existingEntries = [],
  candidateElapsedMs,
  maxEntries = MAX_LEADERBOARD_ENTRIES
) {
  const sorted = sortLeaderboardEntries(existingEntries);
  const limit = Math.max(1, Number(maxEntries) || MAX_LEADERBOARD_ENTRIES);
  if (sorted.length < limit) {
    return {
      fitsTop20: true,
      cutoffMs: null,
      keptBeforeInsert: sorted,
      idsToDelete: [],
    };
  }
  const cutoffMs = Number(sorted[limit - 1]?.elapsedMs) || 0;
  if (Number(candidateElapsedMs) >= cutoffMs) {
    return {
      fitsTop20: false,
      cutoffMs,
      keptBeforeInsert: sorted.slice(0, limit),
      idsToDelete: sorted
        .slice(limit)
        .map((e) => e?.id)
        .filter(Boolean),
    };
  }
  return {
    fitsTop20: true,
    cutoffMs,
    keptBeforeInsert: sorted.slice(0, limit - 1),
    idsToDelete: sorted
      .slice(limit - 1)
      .map((e) => e?.id)
      .filter(Boolean),
  };
}

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

let cachedRuntimePromise = null;
let cachedAuthUser = null;
const authListeners = new Set();

export function extractGoogleFirstName(user) {
  const rawDisplay = String(user?.displayName || '')
    .trim()
    .replace(/\s+/g, ' ');
  if (rawDisplay) {
    const firstToken = rawDisplay.split(' ')[0].replace(/[^\p{L}\p{N}'-]/gu, '');
    if (firstToken) return firstToken.slice(0, 24);
  }
  const rawEmail = String(user?.email || '').trim();
  if (rawEmail.includes('@')) {
    const localToken = rawEmail
      .split('@')[0]
      .split(/[._+-]/)[0]
      .replace(/[^\p{L}\p{N}'-]/gu, '');
    if (localToken) {
      return (localToken.charAt(0).toUpperCase() + localToken.slice(1)).slice(0, 24);
    }
  }
  return 'Player';
}

export function sanitizeLetterAvgMs(rawMap) {
  if (!rawMap || typeof rawMap !== 'object') return null;
  const clean = {};
  let hasAny = false;
  for (const letter of ALPHABET) {
    const val = Math.round(Number(rawMap[letter]));
    if (Number.isFinite(val) && val >= 1 && val <= 60000) {
      clean[letter] = val;
      hasAny = true;
    }
  }
  return hasAny ? clean : null;
}

export function sanitizeLeaderboardPayload({
  uid,
  playerName,
  elapsedMs,
  accuracy,
  totalLetters = SPEEDRUN_TOTAL_LETTERS,
  mode = 'solo',
  letterAvgMs = null,
}) {
  const cleanUid = String(uid ?? '').trim().slice(0, 128);
  if (!cleanUid) {
    throw new Error('Sign in with Google to post to the global leaderboard.');
  }

  const cleanName = String(playerName ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 24);
  if (!cleanName) {
    throw new Error('Please enter your player name before saving.');
  }

  const cleanElapsed = Math.round(Number(elapsedMs));
  if (!Number.isFinite(cleanElapsed) || cleanElapsed < 100 || cleanElapsed > 3600000) {
    throw new Error('Invalid speedrun time.');
  }

  const cleanTotalLetters = Math.round(Number(totalLetters));
  if (cleanTotalLetters !== SPEEDRUN_TOTAL_LETTERS) {
    throw new Error(`Global leaderboard requires an exact ${SPEEDRUN_TOTAL_LETTERS}-letter speedrun.`);
  }

  const rawAccuracy = Number(accuracy);
  const cleanAccuracy = Number.isFinite(rawAccuracy)
    ? Math.max(1, Math.min(100, Math.round(rawAccuracy * 10) / 10))
    : 100;
  // Speed strictly reflects 80 A-Z letters per second (never counting spaces)
  const charsPerSec = Math.max(
    0.01,
    Math.min(800, Math.round((cleanTotalLetters / (cleanElapsed / 1000)) * 100) / 100)
  );
  const cleanMode = mode === 'room' ? 'room' : 'solo';
  const cleanLetterAvgMs = sanitizeLetterAvgMs(letterAvgMs);

  const payload = {
    uid: cleanUid,
    playerName: cleanName,
    elapsedMs: cleanElapsed,
    accuracy: cleanAccuracy,
    charsPerSec,
    totalLetters: SPEEDRUN_TOTAL_LETTERS,
    mode: cleanMode,
    isPublic: true,
  };
  if (cleanLetterAvgMs) {
    payload.letterAvgMs = cleanLetterAvgMs;
  }
  return payload;
}

function handleFirestoreError(error, operationType, path, auth) {
  const user = auth?.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: user?.uid ?? null,
      email: user?.email ?? null,
      emailVerified: user?.emailVerified ?? null,
      isAnonymous: user?.isAnonymous ?? null,
      tenantId: user?.tenantId ?? null,
      providerInfo:
        user?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function notifyAuthListeners(user) {
  cachedAuthUser = user
    ? {
        uid: user.uid,
        displayName: user.displayName || '',
        email: user.email || '',
        firstName: extractGoogleFirstName(user),
        emailVerified: Boolean(user.emailVerified),
      }
    : null;
  for (const listener of authListeners) {
    try {
      listener(cachedAuthUser);
    } catch {
      // ignore subscriber errors
    }
  }
}

async function getFirebaseRuntime() {
  if (!cachedRuntimePromise) {
    cachedRuntimePromise = (async () => {
      const res = await fetch('./firebase-applet-config.json', { cache: 'no-store' });
      if (!res.ok) {
        throw new Error('Firebase configuration file (firebase-applet-config.json) not found.');
      }
      const config = await res.json();
      if (!config?.projectId || !config?.apiKey || !config?.appId) {
        throw new Error('Incomplete Firebase configuration.');
      }

      const [appMod, authMod, firestoreMod] = await Promise.all([
        import(FIREBASE_APP_CDN),
        import(FIREBASE_AUTH_CDN),
        import(FIREBASE_FIRESTORE_CDN),
      ]);

      const app =
        appMod.getApps().length > 0 ? appMod.getApp() : appMod.initializeApp(config);
      const auth = authMod.getAuth(app);
      const db = config.firestoreDatabaseId
        ? firestoreMod.getFirestore(app, config.firestoreDatabaseId)
        : firestoreMod.getFirestore(app);

      authMod.onAuthStateChanged(auth, (user) => {
        notifyAuthListeners(user);
      });

      // Validate Firestore connectivity at startup
      try {
        await firestoreMod.getDocFromServer(firestoreMod.doc(db, 'test', 'connection'));
      } catch (err) {
        if (err instanceof Error && err.message.includes('the client is offline')) {
          console.error('Please check your Firebase configuration.');
        }
      }

      return { app, auth, db, config, authMod, firestoreMod };
    })().catch((err) => {
      cachedRuntimePromise = null;
      throw err;
    });
  }
  return cachedRuntimePromise;
}

export async function initGlobalLeaderboard() {
  try {
    await getFirebaseRuntime();
    return true;
  } catch {
    return false;
  }
}

export function getCurrentGlobalUser() {
  return cachedAuthUser;
}

export function onGlobalAuthChange(listener) {
  if (typeof listener !== 'function') return () => {};
  authListeners.add(listener);
  listener(cachedAuthUser);
  return () => {
    authListeners.delete(listener);
  };
}

export async function signInWithGoogleForLeaderboard() {
  const { auth, authMod } = await getFirebaseRuntime();
  const provider = new authMod.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    const cred = await authMod.signInWithPopup(auth, provider);
    notifyAuthListeners(cred.user);
    return cachedAuthUser;
  } catch (err) {
    const code = err?.code || '';
    if (code === 'auth/unauthorized-domain') {
      const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
      throw new Error(
        `Add "${host}" to Firebase Console -> Authentication -> Settings -> Authorized domains to enable Google Sign-In on GitHub Pages.`
      );
    }
    if (code === 'auth/popup-closed-by-user') {
      throw new Error('Google sign-in was cancelled.');
    }
    if (code === 'auth/popup-blocked') {
      throw new Error('Sign-in popup was blocked by your browser. Allow popups and try again.');
    }
    throw err instanceof Error ? err : new Error('Google sign-in failed.');
  }
}

export async function signOutFromLeaderboard() {
  const { auth, authMod } = await getFirebaseRuntime();
  await authMod.signOut(auth);
  notifyAuthListeners(null);
}

function normalizeDocEntry(docSnap) {
  const data = docSnap.data() || {};
  let createdAtIso = new Date().toISOString();
  if (data.createdAt && typeof data.createdAt.toDate === 'function') {
    createdAtIso = data.createdAt.toDate().toISOString();
  } else if (typeof data.createdAt === 'string') {
    createdAtIso = data.createdAt;
  }
  const elapsedMs = Number(data.elapsedMs) || 0;
  const totalLetters = Number(data.totalLetters) || SPEEDRUN_TOTAL_LETTERS;
  const computedCps =
    elapsedMs > 0
      ? Math.round((totalLetters / (elapsedMs / 1000)) * 100) / 100
      : Number(data.charsPerSec) || 0;
  return {
    id: docSnap.id,
    uid: String(data.uid || ''),
    playerName: String(data.playerName || 'Player'),
    elapsedMs,
    accuracy: Number(data.accuracy) || 100,
    charsPerSec: computedCps,
    totalChars: totalLetters,
    totalLetters,
    mode: data.mode === 'room' ? 'room' : 'solo',
    letterAvgMs: sanitizeLetterAvgMs(data.letterAvgMs),
    createdAt: createdAtIso,
  };
}

async function fetchAllNormalizedEntries(db, firestoreMod, collectionName) {
  const q = firestoreMod.query(
    firestoreMod.collection(db, collectionName),
    firestoreMod.where('isPublic', '==', true),
    firestoreMod.limit(300)
  );
  const snap = await firestoreMod.getDocs(q);
  return sortLeaderboardEntries(
    snap.docs
      .map(normalizeDocEntry)
      .filter((e) => e.elapsedMs >= 100 && e.totalLetters === SPEEDRUN_TOTAL_LETTERS)
  );
}

export async function fetchGlobalLeaderboardEntries(
  maxEntries = MAX_LEADERBOARD_ENTRIES,
  cipherMode = 'a1z26'
) {
  const { auth, db, firestoreMod } = await getFirebaseRuntime();
  const collectionName = getLeaderboardCollection(cipherMode);
  const cappedLimit = Math.min(
    MAX_LEADERBOARD_ENTRIES,
    Math.max(1, Number(maxEntries) || MAX_LEADERBOARD_ENTRIES)
  );
  try {
    const entries = await fetchAllNormalizedEntries(db, firestoreMod, collectionName);
    return entries.slice(0, cappedLimit);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, collectionName, auth);
    return [];
  }
}

function makeFirestoreEntryId() {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/[^a-zA-Z0-9]/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 12);
  return `run_${Date.now().toString(36)}_${randomPart}`;
}

export async function submitGlobalLeaderboardScore({
  elapsedMs,
  accuracy,
  totalLetters = SPEEDRUN_TOTAL_LETTERS,
  mode = 'solo',
  letterAvgMs = null,
  cipherMode = 'a1z26',
}) {
  const { auth, db, firestoreMod } = await getFirebaseRuntime();
  if (!auth.currentUser) {
    await signInWithGoogleForLeaderboard();
  }
  if (!auth.currentUser) {
    throw new Error('Google sign-in is required to submit to the global leaderboard.');
  }

  const lockedFirstName = extractGoogleFirstName(auth.currentUser);
  const payload = sanitizeLeaderboardPayload({
    uid: auth.currentUser.uid,
    playerName: lockedFirstName,
    elapsedMs,
    accuracy,
    totalLetters,
    mode,
    letterAvgMs,
  });

  const collectionName = getLeaderboardCollection(cipherMode);
  let existingEntries = [];
  try {
    existingEntries = await fetchAllNormalizedEntries(db, firestoreMod, collectionName);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, collectionName, auth);
  }

  const plan = planTop20LeaderboardMutation(
    existingEntries,
    payload.elapsedMs,
    MAX_LEADERBOARD_ENTRIES
  );

  if (!plan.fitsTop20) {
    if (plan.idsToDelete.length > 0) {
      const cleanupBatch = firestoreMod.writeBatch(db);
      for (const overflowId of plan.idsToDelete) {
        cleanupBatch.delete(firestoreMod.doc(db, collectionName, overflowId));
      }
      try {
        await cleanupBatch.commit();
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, collectionName, auth);
      }
    }
    return {
      madeTop20: false,
      cutoffMs: plan.cutoffMs,
      entry: null,
      rank: null,
      entries: plan.keptBeforeInsert,
    };
  }

  const entryId = makeFirestoreEntryId();
  const docPath = `${collectionName}/${entryId}`;
  const batch = firestoreMod.writeBatch(db);
  batch.set(firestoreMod.doc(db, collectionName, entryId), {
    ...payload,
    createdAt: firestoreMod.serverTimestamp(),
  });
  for (const displacedId of plan.idsToDelete) {
    batch.delete(firestoreMod.doc(db, collectionName, displacedId));
  }

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, docPath, auth);
  }

  const entries = await fetchGlobalLeaderboardEntries(MAX_LEADERBOARD_ENTRIES, cipherMode);
  const rankIdx = entries.findIndex((item) => item.id === entryId);
  const rank = rankIdx >= 0 ? rankIdx + 1 : MAX_LEADERBOARD_ENTRIES;
  const savedEntry =
    entries.find((item) => item.id === entryId) || {
      id: entryId,
      ...payload,
      totalChars: payload.totalLetters,
      createdAt: new Date().toISOString(),
    };

  return {
    madeTop20: true,
    cutoffMs: null,
    entry: savedEntry,
    rank,
    entries,
  };
}

export async function fetchDualGlobalLeaderboards(maxEntries = MAX_LEADERBOARD_ENTRIES) {
  const [ioEntries, morseEntries] = await Promise.all([
    fetchGlobalLeaderboardEntries(maxEntries, 'a1z26'),
    fetchGlobalLeaderboardEntries(maxEntries, 'morse'),
  ]);
  return { ioEntries, morseEntries };
}

export async function fetchOrCreateUserProfile() {
  const { auth, db, firestoreMod } = await getFirebaseRuntime();
  const uid = auth.currentUser?.uid;
  if (!uid) return null;

  const docPath = `${USER_PROFILES_COLLECTION}/${uid}`;
  const docRef = firestoreMod.doc(db, USER_PROFILES_COLLECTION, uid);

  let snap;
  try {
    snap = await firestoreMod.getDoc(docRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, docPath, auth);
  }

  if (snap && snap.exists()) {
    const data = snap.data() || {};
    return {
      uid,
      ...computePlayerLevelSummary({
        bestIoMs: data.bestIoMs ?? null,
        bestMorseMs: data.bestMorseMs ?? null,
      }),
    };
  }

  try {
    await firestoreMod.setDoc(docRef, {
      uid,
      bestIoMs: null,
      bestMorseMs: null,
      highestLevel: 1,
      createdAt: firestoreMod.serverTimestamp(),
      updatedAt: firestoreMod.serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, docPath, auth);
  }

  return {
    uid,
    ...computePlayerLevelSummary({ bestIoMs: null, bestMorseMs: null }),
  };
}

export async function recordUserSpeedrunTime({ cipherMode = 'a1z26', elapsedMs } = {}) {
  const { auth, db, firestoreMod } = await getFirebaseRuntime();
  const uid = auth.currentUser?.uid;
  if (!uid) return null;

  const cleanMs = Math.round(Number(elapsedMs));
  if (!Number.isFinite(cleanMs) || cleanMs < 100 || cleanMs > 3600000) {
    return null;
  }

  const docPath = `${USER_PROFILES_COLLECTION}/${uid}`;
  const docRef = firestoreMod.doc(db, USER_PROFILES_COLLECTION, uid);

  try {
    const result = await firestoreMod.runTransaction(db, async (tx) => {
      const snap = await tx.get(docRef);
      const exists = snap.exists();
      const existingData = exists ? snap.data() || {} : { bestIoMs: null, bestMorseMs: null };
      const evaluation = evaluateProfileRecordUpdate(existingData, {
        cipherMode,
        elapsedMs: cleanMs,
      });

      const safeLevel = Math.max(
        Number(existingData.highestLevel) || 1,
        Math.min(100, evaluation.summary.highestLevel)
      );

      if (!exists) {
        tx.set(docRef, {
          uid,
          bestIoMs: evaluation.summary.bestIoMs,
          bestMorseMs: evaluation.summary.bestMorseMs,
          highestLevel: safeLevel,
          createdAt: firestoreMod.serverTimestamp(),
          updatedAt: firestoreMod.serverTimestamp(),
        });
      } else if (evaluation.changed) {
        tx.update(docRef, {
          bestIoMs: evaluation.summary.bestIoMs,
          bestMorseMs: evaluation.summary.bestMorseMs,
          highestLevel: safeLevel,
          updatedAt: firestoreMod.serverTimestamp(),
        });
      }

      return {
        uid,
        ...evaluation,
      };
    });

    return result;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, docPath, auth);
    return null;
  }
}

