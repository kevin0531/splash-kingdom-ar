export type GameMode = 'solo' | 'ffa' | 'team3v3';

export type TeamId = 'none' | 'red' | 'blue';

export type BlasterId = 'hydro-classic' | 'bubble-rapid' | 'pipe-cannon';

export type PowerUpType =
  | 'rainbow-star'
  | 'bubble-shield'
  | 'mega-balloon'
  | 'cool-soda'
  | 'soap-splatter';

export interface OutfitColor {
  id: string;
  label: string;
  hex: string;
  /** Hue 0-360, Saturation 0-100, Value 0-100 */
  h: number;
  s: number;
  v: number;
}

export interface PlayerState {
  id: string;
  name: string;
  avatar: string;
  team: TeamId;
  outfit: OutfitColor;
  blaster: BlasterId;
  isBot?: boolean;
  isHost?: boolean;
  hearts: number;
  maxHearts: number;
  shield: number;
  starUntil: number;
  soakedUntil: number;
  soaks: number;
  soakedCount: number;
  score: number;
  ready: boolean;
}

export interface RoomSnapshot {
  code: string;
  mode: GameMode;
  status: 'lobby' | 'playing' | 'finished';
  hostId: string;
  durationSec: number;
  remainingSec: number;
  players: PlayerState[];
  teamScores: {
    red: number;
    blue: number;
  };
  feed: FeedEvent[];
}

export interface FeedEvent {
  id: string;
  ts: number;
  text: string;
  tone: 'splash' | 'powerup' | 'system' | 'star';
}

export type ClientMessage =
  | {
      type: 'create_room';
      mode: 'ffa' | 'team3v3';
      player: {
        name: string;
        avatar: string;
        outfit: OutfitColor;
        blaster: BlasterId;
      };
    }
  | {
      type: 'join_room';
      code: string;
      player: {
        name: string;
        avatar: string;
        outfit: OutfitColor;
        blaster: BlasterId;
      };
    }
  | {
      type: 'update_player';
      outfit?: OutfitColor;
      team?: TeamId;
      blaster?: BlasterId;
      ready?: boolean;
    }
  | {
      type: 'set_duration';
      durationSec: number;
    }
  | {
      type: 'fill_bots';
    }
  | {
      type: 'remove_bots';
    }
  | {
      type: 'start_match';
    }
  | {
      type: 'report_hit';
      targetId: string;
      damage: number;
      weapon: BlasterId | 'mega-balloon';
    }
  | {
      type: 'use_powerup';
      powerUp: PowerUpType;
      targetId?: string;
    }
  | {
      type: 'leave_room';
    };

export type ServerMessage =
  | {
      type: 'welcome';
      playerId: string;
      room: RoomSnapshot;
    }
  | {
      type: 'room_state';
      room: RoomSnapshot;
    }
  | {
      type: 'hit_received';
      fromName: string;
      damage: number;
      remainingHearts: number;
      soaked: boolean;
      blockedByShield?: boolean;
      blockedByStar?: boolean;
    }
  | {
      type: 'soap_attack';
      fromName: string;
      durationMs: number;
    }
  | {
      type: 'error';
      message: string;
    };

export const PRESET_OUTFITS: OutfitColor[] = [
  { id: 'coral-red', label: '活力紅', hex: '#E52521', h: 2, s: 86, v: 90 },
  { id: 'sky-blue', label: '水花藍', hex: '#1E88E5', h: 208, s: 87, v: 90 },
  { id: 'meadow-green', label: '草地綠', hex: '#39B54A', h: 128, s: 68, v: 71 },
  { id: 'star-yellow', label: '星星黃', hex: '#FBC02D', h: 43, s: 82, v: 98 },
  { id: 'bubble-pink', label: '泡泡粉', hex: '#EC407A', h: 340, s: 73, v: 93 },
  { id: 'grape-purple', label: '葡萄紫', hex: '#8E24AA', h: 287, s: 79, v: 67 },
  { id: 'cloud-white', label: '雲朵白', hex: '#EEF4FA', h: 210, s: 5, v: 96 },
  { id: 'pipe-dark', label: '夜空黑', hex: '#283248', h: 221, s: 44, v: 28 },
];

export const DURATION_OPTIONS = [45, 60, 90] as const;
export type MatchDurationSec = (typeof DURATION_OPTIONS)[number];
export const DEFAULT_MATCH_DURATION_SEC: MatchDurationSec = 60;
export const DEFAULT_MAX_HEARTS = 3;

export const AVATAR_CHOICES = ['🧢', '🍄', '⭐', '🐢', '👑', '🫧', '🦖', '🌈'];

export interface BlasterSpec {
  id: BlasterId;
  name: string;
  subtitle: string;
  damage: number;
  fireRateMs: number;
  pressureCost: number;
  splashRadius: number;
  color: string;
  accent: string;
  unlockCoins: number;
}

export const BLASTERS: Record<BlasterId, BlasterSpec> = {
  'hydro-classic': {
    id: 'hydro-classic',
    name: '經典彩虹水槍',
    subtitle: '均衡好上手，水柱穩定準確',
    damage: 1,
    fireRateMs: 260,
    pressureCost: 9,
    splashRadius: 52,
    color: '#FF3B30',
    accent: '#FFD400',
    unlockCoins: 0,
  },
  'bubble-rapid': {
    id: 'bubble-rapid',
    name: '連發泡泡槍',
    subtitle: '超高射速泡泡連發，水壓消耗低',
    damage: 1,
    fireRateMs: 145,
    pressureCost: 5.5,
    splashRadius: 42,
    color: '#2CA6FF',
    accent: '#7DF9FF',
    unlockCoins: 0,
  },
  'pipe-cannon': {
    id: 'pipe-cannon',
    name: '水管加農砲',
    subtitle: '轟出超大水球，一發就能噴掉 2 顆愛心',
    damage: 2,
    fireRateMs: 520,
    pressureCost: 19,
    splashRadius: 88,
    color: '#2BD968',
    accent: '#FFD400',
    unlockCoins: 80,
  },
};

export interface PowerUpSpec {
  type: PowerUpType;
  name: string;
  emoji: string;
  shortDesc: string;
  color: string;
}

export const POWERUPS: Record<PowerUpType, PowerUpSpec> = {
  'rainbow-star': {
    type: 'rainbow-star',
    name: '無敵彩虹星',
    emoji: '⭐',
    shortDesc: '8 秒無敵＋無限水壓＋雙倍得分',
    color: '#FFD400',
  },
  'bubble-shield': {
    type: 'bubble-shield',
    name: '泡泡防護罩',
    emoji: '🫧',
    shortDesc: '抵擋接下來 2 次水花命中',
    color: '#38BDF8',
  },
  'mega-balloon': {
    type: 'mega-balloon',
    name: '超級大水球',
    emoji: '🎈',
    shortDesc: '拋出超大水球，一次濺濕大片範圍',
    color: '#FF5A5F',
  },
  'cool-soda': {
    type: 'cool-soda',
    name: '冰涼汽水罐',
    emoji: '🥤',
    shortDesc: '瞬間補滿水壓，再恢復 1 顆愛心',
    color: '#2BD968',
  },
  'soap-splatter': {
    type: 'soap-splatter',
    name: '頑皮肥皂泡',
    emoji: '🐙',
    shortDesc: '讓對手螢幕飄滿泡泡 3 秒，點破才能看清',
    color: '#A855F7',
  },
};
