import {
  AVATAR_CHOICES,
  BLASTERS,
  BlasterId,
  OutfitColor,
  POWERUPS,
  PRESET_OUTFITS,
  PowerUpType,
  TeamId,
} from './protocol.ts';

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
const ROOM_CODE_RE = /^[A-Z0-9]{4,6}$/;

export function sanitizeName(raw: unknown, fallback = '水槍勇士'): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .trim()
    .slice(0, 14);
  return cleaned || fallback;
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

function clampFinite(val: unknown, min: number, max: number, fallback: number): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function sanitizeOutfit(raw: unknown): OutfitColor {
  if (!raw || typeof raw !== 'object') {
    return { ...PRESET_OUTFITS[0] };
  }
  const obj = raw as Record<string, unknown>;
  const hex = typeof obj.hex === 'string' && HEX_COLOR_RE.test(obj.hex)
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
