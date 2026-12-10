import { encodeA1Z26, normalizePhraseText, validateSpeedrunPhrases } from './a1z26.js';
import { encodeMorse } from './morse.js';

const MQTT_ESM_CDN = 'https://esm.run/mqtt';
const BROKER_URLS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_TOPIC_PREFIX = 'cipherdash/io/v1/rooms/';
const MORSE_ROOM_TOPIC_PREFIX = 'cipherdash/morse/v1/rooms/';

export function getRoomTopicPrefix(cipherMode = 'a1z26') {
  return cipherMode === 'morse' ? MORSE_ROOM_TOPIC_PREFIX : ROOM_TOPIC_PREFIX;
}

let cachedMqttPromise = null;

function loadMqttSdk() {
  if (!cachedMqttPromise) {
    cachedMqttPromise = import(MQTT_ESM_CDN)
      .then((mod) => mod.default || mod)
      .catch((err) => {
        cachedMqttPromise = null;
        throw err;
      });
  }
  return cachedMqttPromise;
}

export function generateClientId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().slice(0, 12);
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeRoomCode(raw) {
  return String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
}

export function generateRoomCode(rng = Math.random) {
  let code = '';
  for (let i = 0; i < 6; i++) {
    const idx = Math.floor(rng() * ROOM_CODE_ALPHABET.length);
    code += ROOM_CODE_ALPHABET[Math.min(ROOM_CODE_ALPHABET.length - 1, Math.max(0, idx))];
  }
  return code;
}

export function sanitizePlayerHandle(raw, fallback = 'Player') {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 24);
  return cleaned || fallback;
}

export function isRoomLeaderboardEligible({ raceMode = 'solo', selfExpertMode = false } = {}) {
  if (raceMode !== 'room') return true;
  return Boolean(selfExpertMode);
}

export function isLeaderboardRunEligible({
  raceMode = 'solo',
  selfExpertMode = false,
  accuracy = 100,
  minAccuracy = 50,
} = {}) {
  const roomEligible = isRoomLeaderboardEligible({ raceMode, selfExpertMode });
  const accVal = Number(accuracy);
  const accuracyEligible = Number.isFinite(accVal) && accVal >= minAccuracy;
  return {
    eligible: roomEligible && accuracyEligible,
    roomEligible,
    accuracyEligible,
  };
}

export function shouldShowRoomBeginnerKey({ raceMode = 'solo', selfExpertMode = false } = {}) {
  return raceMode === 'room' && !Boolean(selfExpertMode);
}

export function validateRemoteRacePhrases(rawPhrases, cipherMode = 'a1z26') {
  if (!Array.isArray(rawPhrases)) return null;
  const normalized = [];
  for (let i = 0; i < rawPhrases.length; i++) {
    const item = rawPhrases[i];
    const plain = normalizePhraseText(item?.plain);
    if (!plain) return null;
    const words = plain.split(' ').filter(Boolean);
    const letterCount = plain.replace(/\s+/g, '').length;
    if (words.length < 1 || words.length > 4 || letterCount === 0) return null;
    normalized.push({
      id: typeof item?.id === 'string' ? item.id.slice(0, 32) : `race-p-${i + 1}`,
      plain,
      cipher: cipherMode === 'morse' ? encodeMorse(plain) : encodeA1Z26(plain),
      wordCount: words.length,
      letterCount,
    });
  }
  const check = validateSpeedrunPhrases(normalized.map((p) => p.plain));
  if (!check.valid) return null;
  return normalized;
}

export function buildRoomInviteUrl(roomCode) {
  if (typeof window === 'undefined') return '';
  const url = new URL(window.location.href);
  url.searchParams.set('mode', 'speedrun');
  url.searchParams.set('room', normalizeRoomCode(roomCode));
  url.searchParams.delete('autostart');
  return url.toString();
}

export async function connectRaceRoom({
  roomCode,
  role,
  playerName,
  onEvent,
  onStatusChange,
  signal,
  cipherMode = 'a1z26',
}) {
  const code = normalizeRoomCode(roomCode);
  if (code.length < 4) {
    throw new Error('Room code must be at least 4 characters.');
  }

  const mqtt = await loadMqttSdk();
  const clientId = generateClientId();
  const topic = `${getRoomTopicPrefix(cipherMode)}${code}`;
  const seenKeys = new Set();
  const seenQueue = [];
  let seqCounter = 0;
  let client = null;
  let closed = false;
  let heartbeatTimer = null;
  let currentName = sanitizePlayerHandle(playerName, role === 'host' ? 'Host' : 'Challenger');

  function markSeen(key) {
    if (seenKeys.has(key)) return false;
    seenKeys.add(key);
    seenQueue.push(key);
    if (seenQueue.length > 600) {
      const oldest = seenQueue.shift();
      if (oldest) seenKeys.delete(oldest);
    }
    return true;
  }

  function publish(type, payload = {}) {
    if (closed || !client || !client.connected) return;
    seqCounter += 1;
    const envelope = {
      type,
      senderId: clientId,
      seq: seqCounter,
      ts: Date.now(),
      payload,
    };
    try {
      client.publish(topic, JSON.stringify(envelope), { qos: 0, retain: false });
    } catch {
      // Ignore transient publish failures
    }
  }

  function connectToBroker(brokerUrl) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted || closed) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }

      let settled = false;
      const timeout = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            c.end(true);
          } catch {
            // ignore
          }
          reject(new Error(`Timed out connecting to relay ${brokerUrl}`));
        }
      }, 6500);

      const willPayload = JSON.stringify({
        type: 'presence:leave',
        senderId: clientId,
        seq: 999999,
        ts: Date.now(),
        payload: { role, name: currentName },
      });

      const c = mqtt.connect(brokerUrl, {
        clientId: `cd_${code}_${clientId}_${Math.random().toString(36).slice(2, 6)}`,
        clean: true,
        connectTimeout: 6000,
        reconnectPeriod: 3000,
        keepalive: 20,
        will: {
          topic,
          payload: willPayload,
          qos: 0,
          retain: false,
        },
      });

      c.on('connect', () => {
        if (closed) {
          c.end(true);
          return;
        }
        c.subscribe(topic, { qos: 0 }, (err) => {
          if (settled) return;
          window.clearTimeout(timeout);
          settled = true;
          if (err) {
            try {
              c.end(true);
            } catch {
              // ignore
            }
            reject(err);
          } else {
            resolve(c);
          }
        });
      });

      c.on('error', (err) => {
        if (!settled) {
          window.clearTimeout(timeout);
          settled = true;
          try {
            c.end(true);
          } catch {
            // ignore
          }
          reject(err instanceof Error ? err : new Error('WebSocket relay connection failed'));
        }
      });
    });
  }

  let lastError = null;
  onStatusChange?.('connecting');
  for (const brokerUrl of BROKER_URLS) {
    if (closed || signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      client = await connectToBroker(brokerUrl);
      break;
    } catch (err) {
      lastError = err;
    }
  }

  if (!client) {
    onStatusChange?.('error');
    throw lastError || new Error('Could not connect to live race relay.');
  }

  if (closed || signal?.aborted) {
    client.end(true);
    throw new DOMException('Aborted', 'AbortError');
  }

  onStatusChange?.('connected');

  client.on('reconnect', () => {
    if (!closed) onStatusChange?.('reconnecting');
  });

  client.on('connect', () => {
    if (!closed) {
      client.subscribe(topic, { qos: 0 });
      onStatusChange?.('connected');
    }
  });

  client.on('offline', () => {
    if (!closed) onStatusChange?.('reconnecting');
  });

  client.on('message', (_t, rawPayload) => {
    if (closed) return;
    let msg;
    try {
      const text =
        typeof rawPayload === 'string'
          ? rawPayload
          : new TextDecoder().decode(rawPayload);
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (typeof msg.type !== 'string' || typeof msg.senderId !== 'string') return;
    if (msg.senderId === clientId) return;

    const seq = Number.isFinite(msg.seq) ? msg.seq : 0;
    const dedupKey = `${msg.senderId}:${seq}:${msg.type}`;
    if (msg.type !== 'presence:ping' && !markSeen(dedupKey)) return;

    onEvent?.({
      type: msg.type,
      senderId: msg.senderId,
      seq,
      ts: Number(msg.ts) || Date.now(),
      payload: msg.payload && typeof msg.payload === 'object' ? msg.payload : {},
    });
  });

  heartbeatTimer = window.setInterval(() => {
    publish('presence:ping', { role, name: currentName });
  }, 2500);

  return {
    roomCode: code,
    clientId,
    role,
    setPlayerName: (nextName) => {
      currentName = sanitizePlayerHandle(nextName, role === 'host' ? 'Host' : 'Challenger');
    },
    publish,
    destroy: () => {
      if (closed) return;
      if (heartbeatTimer !== null) {
        window.clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (client && client.connected) {
        publish('presence:leave', { role, name: currentName });
      }
      closed = true;
      try {
        client?.end(true);
      } catch {
        // ignore
      }
      client = null;
    },
  };
}
