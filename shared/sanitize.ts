import {
  AVATAR_CHOICES,
  BLASTERS,
  BlasterId,
  DURATION_OPTIONS,
  FeedEvent,
  OutfitColor,
  POWERUPS,
  PRESET_OUTFITS,
  PlayerState,
  PowerUpType,
  RoomSnapshot,
  ServerMessage,
  TeamId,
} from './protocol.ts';

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
const ROOM_CODE_RE = /^[A-Z0-9]{4,6}$/;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,40}$/;

export function sanitizeName(raw: unknown, fallback = '水槍勇士'): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .trim()
    .slice(0, 14);
  return cleaned || fallback;
}

export function sanitizeText(raw: unknown, maxLen = 120): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001F\u007F<>]/g, '').trim().slice(0, maxLen);
}

export function sanitizeTargetId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  return SAFE_ID_RE.test(raw) ? raw : undefined;
}

export function sanitizeAvatar(raw: unknown, fallback = '🧢'): string {
  if (typeof raw === 'string' && AVATAR_CHOICES.includes(raw)) {
    return raw;
  }
  return fallback;
}

export function sanitizeBlaster(raw: unknown): BlasterId {
  if (typeof raw === 'string' && Object.prototype.hasOwnProperty.call(BLASTERS, raw)) {
    return raw as BlasterId;
  }
  return 'hydro-classic';
}

export function sanitizeTeam(raw: unknown): TeamId {
  if (raw === 'red' || raw === 'blue' || raw === 'none') {
    return raw;
  }
  return 'none';
}

export function sanitizeMode(raw: unknown): 'ffa' | 'team3v3' {
  return raw === 'team3v3' ? 'team3v3' : 'ffa';
}

export function sanitizePowerUp(raw: unknown): PowerUpType | null {
  if (typeof raw === 'string' && Object.prototype.hasOwnProperty.call(POWERUPS, raw)) {
    return raw as PowerUpType;
  }
  return null;
}

export function sanitizeRoomCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  return ROOM_CODE_RE.test(code) ? code : null;
}

export function sanitizeDurationSec(raw: unknown, fallback = 60): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if ((DURATION_OPTIONS as readonly number[]).includes(n)) return n;
  return fallback;
}

export function clampFinite(val: unknown, min: number, max: number, fallback: number): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function sanitizeOutfit(raw: unknown): OutfitColor {
  if (!raw || typeof raw !== 'object') {
    return { ...PRESET_OUTFITS[0] };
  }
  const obj = raw as Record<string, unknown>;
  const hex =
    typeof obj.hex === 'string' && HEX_COLOR_RE.test(obj.hex)
      ? obj.hex.toUpperCase()
      : PRESET_OUTFITS[0].hex;
  const id =
    typeof obj.id === 'string'
      ? obj.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'custom'
      : 'custom';
  const label = sanitizeName(obj.label, '自訂色').slice(0, 18);
  return {
    id,
    label,
    hex,
    h: clampFinite(obj.h, 0, 360, 0),
    s: clampFinite(obj.s, 0, 100, 80),
    v: clampFinite(obj.v, 0, 100, 90),
  };
}

export function sanitizeDamage(raw: unknown): number {
  return clampFinite(raw, 1, 3, 1);
}

function sanitizePlayerState(raw: unknown): PlayerState | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const id = sanitizeTargetId(p.id);
  if (!id) return null;
  const now = Date.now();
  const maxHearts = clampFinite(p.maxHearts, 1, 6, 3);
  return {
    id,
    name: sanitizeName(p.name, '水槍夥伴'),
    avatar: sanitizeAvatar(p.avatar, '🧢'),
    team: sanitizeTeam(p.team),
    outfit: sanitizeOutfit(p.outfit),
    blaster: sanitizeBlaster(p.blaster),
    isBot: Boolean(p.isBot),
    isHost: Boolean(p.isHost),
    hearts: clampFinite(p.hearts, 0, maxHearts, maxHearts),
    maxHearts,
    shield: clampFinite(p.shield, 0, 4, 0),
    starUntil: clampFinite(p.starUntil, 0, now + 15000, 0),
    soakedUntil: clampFinite(p.soakedUntil, 0, now + 10000, 0),
    soaks: clampFinite(p.soaks, 0, 9999, 0),
    soakedCount: clampFinite(p.soakedCount, 0, 9999, 0),
    score: clampFinite(p.score, 0, 999999, 0),
    ready: Boolean(p.ready),
  };
}

function sanitizeFeedEvent(raw: unknown): FeedEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as Record<string, unknown>;
  const id = sanitizeTargetId(e.id) || `ev_${Math.random().toString(36).slice(2, 8)}`;
  const text = sanitizeText(e.text, 90);
  if (!text) return null;
  const tone =
    e.tone === 'splash' || e.tone === 'powerup' || e.tone === 'star' ? e.tone : 'system';
  return {
    id,
    ts: clampFinite(e.ts, 0, Date.now() + 60000, Date.now()),
    text,
    tone,
  };
}

export function sanitizeRoomSnapshot(raw: unknown): RoomSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const code = sanitizeRoomCode(r.code);
  const hostId = sanitizeTargetId(r.hostId);
  if (!code || !hostId) return null;

  const status =
    r.status === 'playing' || r.status === 'finished' ? r.status : 'lobby';
  const mode = sanitizeMode(r.mode);
  const durationSec = sanitizeDurationSec(r.durationSec, 60);
  const playersRaw = Array.isArray(r.players) ? r.players.slice(0, 6) : [];
  const players: PlayerState[] = [];
  for (const item of playersRaw) {
    const clean = sanitizePlayerState(item);
    if (clean) players.push(clean);
  }
  const feedRaw = Array.isArray(r.feed) ? r.feed.slice(0, 8) : [];
  const feed: FeedEvent[] = [];
  for (const item of feedRaw) {
    const clean = sanitizeFeedEvent(item);
    if (clean) feed.push(clean);
  }
  const scoresObj =
    r.teamScores && typeof r.teamScores === 'object'
      ? (r.teamScores as Record<string, unknown>)
      : {};

  return {
    code,
    mode,
    status,
    hostId,
    durationSec,
    remainingSec: clampFinite(r.remainingSec, 0, durationSec, durationSec),
    players,
    teamScores: {
      red: clampFinite(scoresObj.red, 0, 999, 0),
      blue: clampFinite(scoresObj.blue, 0, 999, 0),
    },
    feed,
  };
}

/**
 * Validates and sanitizes any ServerMessage received over WebSocket or WebRTC P2P
 * so untrusted hosts/peers cannot inject invalid fields, crash UI lookups, or lock screens.
 */
export function sanitizeServerMessage(raw: unknown): ServerMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const msg = raw as Record<string, unknown>;

  switch (msg.type) {
    case 'welcome': {
      const playerId = sanitizeTargetId(msg.playerId);
      const room = sanitizeRoomSnapshot(msg.room);
      if (!playerId || !room) return null;
      return { type: 'welcome', playerId, room };
    }
    case 'room_state': {
      const room = sanitizeRoomSnapshot(msg.room);
      if (!room) return null;
      return { type: 'room_state', room };
    }
    case 'hit_received': {
      return {
        type: 'hit_received',
        fromName: sanitizeName(msg.fromName, '對手'),
        damage: clampFinite(msg.damage, 0, 3, 1),
        remainingHearts: clampFinite(msg.remainingHearts, 0, 6, 0),
        soaked: Boolean(msg.soaked),
        blockedByShield: Boolean(msg.blockedByShield),
        blockedByStar: Boolean(msg.blockedByStar),
      };
    }
    case 'soap_attack': {
      return {
        type: 'soap_attack',
        fromName: sanitizeName(msg.fromName, '對手'),
        durationMs: clampFinite(msg.durationMs, 1200, 4500, 3200),
      };
    }
    case 'error': {
      const message = sanitizeText(msg.message, 120) || '連線發生錯誤，請稍後再試。';
      return { type: 'error', message };
    }
    default:
      return null;
  }
}
