import { BLASTERS, BlasterId, OutfitColor, PRESET_OUTFITS } from '../../shared/protocol';
import { sanitizeAvatar, sanitizeBlaster, sanitizeName, sanitizeOutfit } from '../../shared/sanitize';

export interface PlayerProfile {
  name: string;
  avatar: string;
  outfit: OutfitColor;
  blaster: BlasterId;
  unlockedBlasters: BlasterId[];
  coins: number;
  bestWave: number;
  bestSoloScore: number;
  totalSoaks: number;
  soundMuted: boolean;
}

const STORAGE_KEY = 'splash_kingdom_ar_profile_v1';

export const DEFAULT_PROFILE: PlayerProfile = {
  name: '水槍冒險家',
  avatar: '🧢',
  outfit: PRESET_OUTFITS[0],
  blaster: 'hydro-classic',
  unlockedBlasters: ['hydro-classic', 'bubble-rapid'],
  coins: 50,
  bestWave: 0,
  bestSoloScore: 0,
  totalSoaks: 0,
  soundMuted: false,
};

function safeNonNegInt(val: unknown, fallback: number): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(9_999_999, Math.floor(n));
}

export function loadProfile(): PlayerProfile {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PROFILE };
    const parsed = JSON.parse(raw) as Partial<PlayerProfile>;
    const unlockedRaw = Array.isArray(parsed.unlockedBlasters)
      ? parsed.unlockedBlasters.filter((id): id is BlasterId =>
          Object.prototype.hasOwnProperty.call(BLASTERS, id),
        )
      : DEFAULT_PROFILE.unlockedBlasters;
    const unlockedBlasters: BlasterId[] = Array.from(
      new Set<BlasterId>(['hydro-classic', 'bubble-rapid', ...unlockedRaw]),
    );
    const blaster = sanitizeBlaster(parsed.blaster);
    const rawOutfit = sanitizeOutfit(parsed.outfit);
    const matchedPreset = PRESET_OUTFITS.find(
      (p) => p.id === rawOutfit.id || p.hex.toUpperCase() === rawOutfit.hex.toUpperCase(),
    );
    const outfit = rawOutfit.id.startsWith('scan-') ? rawOutfit : matchedPreset || PRESET_OUTFITS[0];
    return {
      name: sanitizeName(parsed.name, DEFAULT_PROFILE.name),
      avatar: sanitizeAvatar(parsed.avatar, DEFAULT_PROFILE.avatar),
      outfit,
      blaster: unlockedBlasters.includes(blaster) ? blaster : 'hydro-classic',
      unlockedBlasters,
      coins: safeNonNegInt(parsed.coins, DEFAULT_PROFILE.coins),
      bestWave: safeNonNegInt(parsed.bestWave, 0),
      bestSoloScore: safeNonNegInt(parsed.bestSoloScore, 0),
      totalSoaks: safeNonNegInt(parsed.totalSoaks, 0),
      soundMuted: Boolean(parsed.soundMuted),
    };
  } catch {
    return { ...DEFAULT_PROFILE };
  }
}

export function saveProfile(profile: PlayerProfile): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // ignore private browsing quota errors
  }
}
