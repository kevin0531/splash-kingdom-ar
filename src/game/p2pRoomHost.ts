import type { DataConnection, Peer } from 'peerjs';
import {
  BLASTERS,
  ClientMessage,
  FeedEvent,
  OutfitColor,
  PRESET_OUTFITS,
  PlayerState,
  RoomSnapshot,
  ServerMessage,
  TeamId,
} from '../../shared/protocol';
import {
  sanitizeAvatar,
  sanitizeBlaster,
  sanitizeDurationSec,
  sanitizeMode,
  sanitizeName,
  sanitizeOutfit,
  sanitizePowerUp,
  sanitizeRoomCode,
  sanitizeServerMessage,
  sanitizeTargetId,
  sanitizeTeam,
} from '../../shared/sanitize';

const MATCH_DURATION_SEC = 60;
const MAX_HEARTS = 3;
const SOAKED_RESPAWN_MS = 3000;
const STAR_DURATION_MS = 8000;
const HIT_COOLDOWN_MS = 110;
const POWERUP_COOLDOWN_MS = 900;
const MAX_GUEST_CONNS = 8;
const PEER_PREFIX = 'sk-ar-v1-';
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const BOT_NAMES = ['浪花小隊員', '泡泡水手', '海星隊長', '彩虹水滴', '西瓜衝浪手', '陽光夥伴'];
const BOT_AVATARS = ['🍄', '🦖', '⭐', '🫧', '🧢', '👑'];

function randomId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

function generateRoomCode(): string {
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return code;
}

interface HostRoomState {
  code: string;
  mode: 'ffa' | 'team3v3';
  status: 'lobby' | 'playing' | 'finished';
  hostId: string;
  durationSec: number;
  remainingSec: number;
  players: Map<string, PlayerState>;
  teamScores: { red: number; blue: number };
  feed: FeedEvent[];
}

/**
 * Serverless WebRTC P2P multiplayer engine (PeerJS) for static hosting (GitHub Pages).
 * Host runs the authoritative room state locally and syncs with guests over DataChannels.
 */
export class P2pMultiplayerEngine {
  private peer: Peer | null = null;
  private role: 'idle' | 'host' | 'guest' = 'idle';
  private myPlayerId = randomId('pl');
  private guestConns = new Map<string, DataConnection>();
  private hostConn: DataConnection | null = null;
  private room: HostRoomState | null = null;
  private tickTimer: number | null = null;
  private botTimer: number | null = null;
  private lastHitAt = new Map<string, number>();
  private lastPowerUpAt = new Map<string, number>();

  private onMessage: (msg: ServerMessage) => void;
  private onStatus: (status: 'disconnected' | 'connecting' | 'connected') => void;

  constructor(
    onMessage: (msg: ServerMessage) => void,
    onStatus: (status: 'disconnected' | 'connecting' | 'connected') => void,
  ) {
    this.onMessage = onMessage;
    this.onStatus = onStatus;
  }

  public async send(msg: ClientMessage): Promise<void> {
    if (msg.type === 'create_room') {
      await this.startAsHost(msg);
      return;
    }
    if (msg.type === 'join_room') {
      await this.joinAsGuest(msg);
      return;
    }
    if (msg.type === 'leave_room') {
      this.cleanup();
      return;
    }

    if (this.role === 'host') {
      this.handleHostAction(this.myPlayerId, msg);
    } else if (this.role === 'guest' && this.hostConn?.open) {
      this.hostConn.send(msg);
    }
  }

  public disconnect(): void {
    this.cleanup();
  }

  private cleanup(): void {
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.botTimer !== null) {
      window.clearInterval(this.botTimer);
      this.botTimer = null;
    }
    for (const conn of this.guestConns.values()) {
      try {
        conn.close();
      } catch {
        // ignore
      }
    }
    this.guestConns.clear();
    if (this.hostConn) {
      try {
        this.hostConn.close();
      } catch {
        // ignore
      }
      this.hostConn = null;
    }
    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // ignore
      }
      this.peer = null;
    }
    this.room = null;
    this.role = 'idle';
    this.lastHitAt.clear();
    this.lastPowerUpAt.clear();
    this.onStatus('disconnected');
  }

  private async loadPeerCtor(): Promise<typeof Peer> {
    const mod = await import('peerjs');
    return mod.Peer;
  }

  private async openHostPeer(code: string, retriesLeft: number): Promise<void> {
    try {
      const PeerCtor = await this.loadPeerCtor();
      if (this.role !== 'host' || !this.room) return;
      const peer = new PeerCtor(`${PEER_PREFIX}${code}`, { debug: 0 });
      this.peer = peer;

      peer.on('open', () => {
        if (this.peer !== peer) return;
        this.onStatus('connected');
      });

      peer.on('connection', (conn) => {
        if (this.guestConns.size >= MAX_GUEST_CONNS) {
          try {
            conn.close();
          } catch {
            // ignore
          }
          return;
        }
        const guestId = randomId('pl');
        let hasJoined = false;

        conn.on('data', (raw) => {
          if (!raw || typeof raw !== 'object') return;
          const clientMsg = raw as ClientMessage;
          if (clientMsg.type === 'join_room') {
            if (hasJoined) return;
            hasJoined = true;
            this.handleGuestJoin(guestId, conn, clientMsg);
          } else if (hasJoined) {
            this.handleHostAction(guestId, clientMsg);
          }
        });
        conn.on('close', () => {
          this.handleGuestLeave(guestId);
        });
        conn.on('error', () => {
          this.handleGuestLeave(guestId);
        });
      });

      peer.on('error', (err: { type?: string }) => {
        if (this.peer !== peer) return;
        if (err?.type === 'unavailable-id' && retriesLeft > 0 && this.room) {
          try {
            peer.destroy();
          } catch {
            // ignore
          }
          const nextCode = generateRoomCode();
          this.room.code = nextCode;
          this.broadcastRoom();
          void this.openHostPeer(nextCode, retriesLeft - 1);
          return;
        }
        // Keep local room playable with bots even if cloud signaling is unreachable
        this.onStatus('disconnected');
      });
    } catch {
      this.onStatus('disconnected');
    }
  }

  private async startAsHost(
    msg: Extract<ClientMessage, { type: 'create_room' }>,
  ): Promise<void> {
    this.cleanup();
    this.role = 'host';
    this.myPlayerId = randomId('pl');
    this.onStatus('connecting');

    const code = generateRoomCode();
    const mode = sanitizeMode(msg.mode);
    const hostPlayer: PlayerState = {
      id: this.myPlayerId,
      name: sanitizeName(msg.player.name, '水槍勇士'),
      avatar: sanitizeAvatar(msg.player.avatar, '🧢'),
      team: mode === 'team3v3' ? 'red' : 'none',
      outfit: sanitizeOutfit(msg.player.outfit),
      blaster: sanitizeBlaster(msg.player.blaster),
      isHost: true,
      hearts: MAX_HEARTS,
      maxHearts: MAX_HEARTS,
      shield: 0,
      starUntil: 0,
      soakedUntil: 0,
      soaks: 0,
      soakedCount: 0,
      score: 0,
      ready: true,
    };

    this.room = {
      code,
      mode,
      status: 'lobby',
      hostId: this.myPlayerId,
      durationSec: MATCH_DURATION_SEC,
      remainingSec: MATCH_DURATION_SEC,
      players: new Map([[this.myPlayerId, hostPlayer]]),
      teamScores: { red: 0, blue: 0 },
      feed: [
        {
          id: randomId('ev'),
          ts: Date.now(),
          text: `🎉 ${hostPlayer.avatar} ${hostPlayer.name} 建立了 P2P 跨平台房間 ${code}！`,
          tone: 'system',
        },
      ],
    };

    this.onMessage({
      type: 'welcome',
      playerId: this.myPlayerId,
      room: this.toSnapshot(),
    });

    await this.openHostPeer(code, 2);
  }

  private async joinAsGuest(
    msg: Extract<ClientMessage, { type: 'join_room' }>,
  ): Promise<void> {
    const code = sanitizeRoomCode(msg.code);
    if (!code) {
      this.onMessage({ type: 'error', message: '房間代碼格式不正確（請輸入 4～6 碼英數）。' });
      return;
    }

    this.cleanup();
    this.role = 'guest';
    this.onStatus('connecting');

    try {
      const PeerCtor = await this.loadPeerCtor();
      const peer = new PeerCtor({ debug: 0 });
      this.peer = peer;

      const timeoutId = window.setTimeout(() => {
        if (!this.hostConn?.open) {
          this.cleanup();
          this.onMessage({
            type: 'error',
            message: `找不到房間「${code}」或連線逾時，請確認房主已建立房間且網路正常。`,
          });
        }
      }, 9000);

      peer.on('open', () => {
        const conn = peer.connect(`${PEER_PREFIX}${code}`, { reliable: true });
        this.hostConn = conn;

        conn.on('open', () => {
          window.clearTimeout(timeoutId);
          this.onStatus('connected');
          conn.send({
            type: 'join_room',
            code,
            player: {
              name: sanitizeName(msg.player.name, '水槍夥伴'),
              avatar: sanitizeAvatar(msg.player.avatar, '🍄'),
              outfit: sanitizeOutfit(msg.player.outfit),
              blaster: sanitizeBlaster(msg.player.blaster),
            },
          } satisfies ClientMessage);
        });

        conn.on('data', (raw) => {
          const safeMsg = sanitizeServerMessage(raw);
          if (!safeMsg) return;
          if (safeMsg.type === 'welcome') {
            this.myPlayerId = safeMsg.playerId;
          }
          this.onMessage(safeMsg);
        });

        conn.on('close', () => {
          window.clearTimeout(timeoutId);
          this.onStatus('disconnected');
          this.onMessage({ type: 'error', message: '與房主的連線已中斷。' });
        });
      });

      peer.on('error', () => {
        window.clearTimeout(timeoutId);
        this.cleanup();
        this.onMessage({
          type: 'error',
          message: `無法加入房間「${code}」，請確認代碼是否正確。`,
        });
      });
    } catch {
      this.cleanup();
      this.onMessage({ type: 'error', message: '瀏覽器不支援 P2P 連線，請改用現代手機瀏覽器。' });
    }
  }

  private handleGuestJoin(
    guestId: string,
    conn: DataConnection,
    msg: Extract<ClientMessage, { type: 'join_room' }>,
  ): void {
    if (!this.room) return;
    const maxPlayers = this.room.mode === 'team3v3' ? 6 : 4;
    if (this.room.players.size >= maxPlayers) {
      const firstBot = Array.from(this.room.players.values()).find((p) => p.isBot);
      if (firstBot) {
        this.room.players.delete(firstBot.id);
      } else {
        conn.send({
          type: 'error',
          message: `房間 ${this.room.code} 已滿（上限 ${maxPlayers} 人）！`,
        } satisfies ServerMessage);
        return;
      }
    }

    const player: PlayerState = {
      id: guestId,
      name: sanitizeName(msg.player?.name, '水槍夥伴'),
      avatar: sanitizeAvatar(msg.player?.avatar, '🍄'),
      team: this.pickBalancedTeam(),
      outfit: sanitizeOutfit(msg.player?.outfit),
      blaster: sanitizeBlaster(msg.player?.blaster),
      isHost: false,
      hearts: MAX_HEARTS,
      maxHearts: MAX_HEARTS,
      shield: 0,
      starUntil: 0,
      soakedUntil: 0,
      soaks: 0,
      soakedCount: 0,
      score: 0,
      ready: true,
    };

    this.room.players.set(guestId, player);
    this.guestConns.set(guestId, conn);
    this.pushFeed(`🌟 ${player.avatar} ${player.name} 加入了戰局！`, 'system');
    conn.send({
      type: 'welcome',
      playerId: guestId,
      room: this.toSnapshot(),
    } satisfies ServerMessage);
    this.broadcastRoom();
  }

  private handleGuestLeave(guestId: string): void {
    this.guestConns.delete(guestId);
    this.lastHitAt.delete(guestId);
    this.lastPowerUpAt.delete(guestId);
    if (!this.room) return;
    const leaving = this.room.players.get(guestId);
    if (!leaving) return;
    this.room.players.delete(guestId);
    this.pushFeed(`👋 ${leaving.name} 離開了水槍房間`, 'system');
    this.broadcastRoom();
  }

  private handleHostAction(actorId: string, msg: ClientMessage): void {
    const room = this.room;
    if (!room) return;
    const me = room.players.get(actorId);
    if (!me) return;

    switch (msg.type) {
      case 'update_player': {
        if (msg.outfit) me.outfit = sanitizeOutfit(msg.outfit);
        if (msg.blaster) me.blaster = sanitizeBlaster(msg.blaster);
        if (typeof msg.ready === 'boolean') me.ready = msg.ready;
        if (msg.team && room.mode === 'team3v3') {
          const team = sanitizeTeam(msg.team);
          if (team === 'red' || team === 'blue') {
            const count = Array.from(room.players.values()).filter(
              (p) => p.id !== me.id && p.team === team,
            ).length;
            if (count < 3) me.team = team;
          }
        }
        this.broadcastRoom();
        break;
      }

      case 'set_duration': {
        if (actorId !== room.hostId || room.status === 'playing') return;
        const sec = sanitizeDurationSec(msg.durationSec, room.durationSec);
        room.durationSec = sec;
        room.remainingSec = sec;
        this.broadcastRoom();
        break;
      }

      case 'fill_bots': {
        if (actorId !== room.hostId || room.status === 'playing') return;
        const maxPlayers = room.mode === 'team3v3' ? 6 : 4;
        let idx = 0;
        while (room.players.size < maxPlayers) {
          const botId = randomId('bot');
          const team = this.pickBalancedTeam();
          room.players.set(botId, {
            id: botId,
            name: BOT_NAMES[idx % BOT_NAMES.length],
            avatar: BOT_AVATARS[idx % BOT_AVATARS.length],
            team,
            outfit: this.pickUnusedOutfit(team),
            blaster: idx % 2 === 0 ? 'hydro-classic' : 'bubble-rapid',
            isBot: true,
            hearts: MAX_HEARTS,
            maxHearts: MAX_HEARTS,
            shield: 0,
            starUntil: 0,
            soakedUntil: 0,
            soaks: 0,
            soakedCount: 0,
            score: 0,
            ready: true,
          });
          idx++;
        }
        this.pushFeed('🤖 已補滿虛擬練習對手，隨時可以開打！', 'system');
        this.broadcastRoom();
        break;
      }

      case 'remove_bots': {
        if (actorId !== room.hostId || room.status === 'playing') return;
        for (const [id, p] of room.players.entries()) {
          if (p.isBot) room.players.delete(id);
        }
        this.broadcastRoom();
        break;
      }

      case 'start_match': {
        if (actorId !== room.hostId) return;
        if (room.players.size < 2) {
          this.sendToPlayer(actorId, {
            type: 'error',
            message: '至少需要 2 名玩家！可以先點「補滿虛擬練習對手」立即開玩。',
          });
          return;
        }
        this.startHostMatch();
        break;
      }

      case 'report_hit': {
        const now = Date.now();
        const prevHit = this.lastHitAt.get(actorId) || 0;
        if (now - prevHit < HIT_COOLDOWN_MS) return;
        this.lastHitAt.set(actorId, now);
        const targetId = sanitizeTargetId(msg.targetId);
        if (!targetId) return;
        const target = room.players.get(targetId);
        if (!target) return;
        // Authoritative damage based on shooter's equipped blaster (prevents damage tampering)
        const authDamage = BLASTERS[me.blaster]?.damage ?? 1;
        this.applyHit(me, target, authDamage);
        break;
      }

      case 'use_powerup': {
        if (room.status !== 'playing') return;
        const now = Date.now();
        const prevPu = this.lastPowerUpAt.get(actorId) || 0;
        if (now - prevPu < POWERUP_COOLDOWN_MS) return;
        const pUp = sanitizePowerUp(msg.powerUp);
        if (!pUp) return;
        this.lastPowerUpAt.set(actorId, now);
        const targetId = sanitizeTargetId(msg.targetId);

        if (pUp === 'rainbow-star') {
          me.starUntil = now + STAR_DURATION_MS;
          this.pushFeed(`⭐ ${me.avatar} ${me.name} 吃到了無敵彩虹星！`, 'star');
          this.broadcastRoom();
        } else if (pUp === 'bubble-shield') {
          me.shield = 2;
          this.pushFeed(`🫧 ${me.avatar} ${me.name} 張開了泡泡防護罩！`, 'powerup');
          this.broadcastRoom();
        } else if (pUp === 'cool-soda') {
          me.hearts = Math.min(me.maxHearts, me.hearts + 1);
          this.pushFeed(`🥤 ${me.avatar} ${me.name} 喝了冰涼汽水補滿活力！`, 'powerup');
          this.broadcastRoom();
        } else if (pUp === 'mega-balloon') {
          const opponents = Array.from(room.players.values()).filter((p) => {
            if (p.id === me.id || p.soakedUntil > now) return false;
            if (room.mode === 'team3v3' && p.team === me.team) return false;
            return true;
          });
          const direct = targetId ? opponents.find((o) => o.id === targetId) : undefined;
          if (direct) {
            this.applyHit(me, direct, 2);
          } else {
            opponents.slice(0, 2).forEach((o) => this.applyHit(me, o, 1));
          }
          this.pushFeed(`🎈 ${me.avatar} ${me.name} 拋出了超級大水球！`, 'powerup');
          this.broadcastRoom();
        } else if (pUp === 'soap-splatter') {
          const opponents = Array.from(room.players.values()).filter((p) => {
            if (p.id === me.id || p.isBot) return false;
            if (room.mode === 'team3v3' && p.team === me.team) return false;
            return true;
          });
          const target =
            (targetId ? opponents.find((o) => o.id === targetId) : undefined) || opponents[0];
          if (target) {
            this.sendToPlayer(target.id, {
              type: 'soap_attack',
              fromName: me.name,
              durationMs: 3200,
            });
          }
          this.pushFeed(`🐙 ${me.avatar} ${me.name} 噴出了頑皮肥皂泡！`, 'powerup');
          this.broadcastRoom();
        }
        break;
      }
    }
  }

  private startHostMatch(): void {
    const room = this.room;
    if (!room) return;
    if (this.tickTimer !== null) window.clearInterval(this.tickTimer);
    if (this.botTimer !== null) window.clearInterval(this.botTimer);

    room.status = 'playing';
    room.remainingSec = room.durationSec;
    room.teamScores = { red: 0, blue: 0 };
    room.feed = [];

    for (const p of room.players.values()) {
      p.hearts = MAX_HEARTS;
      p.maxHearts = MAX_HEARTS;
      p.shield = 0;
      p.starUntil = 0;
      p.soakedUntil = 0;
      p.soaks = 0;
      p.soakedCount = 0;
      p.score = 0;
    }

    this.pushFeed(
      room.mode === 'team3v3'
        ? '🚩 3v3 水槍團隊賽開始！紅菇隊 vs 藍星隊！'
        : '💦 4 人水槍大混戰開始！搶先噴濕對手拿高分！',
      'system',
    );
    this.broadcastRoom();

    this.tickTimer = window.setInterval(() => {
      if (!this.room) return;
      const now = Date.now();
      for (const p of this.room.players.values()) {
        if (p.soakedUntil > 0 && now >= p.soakedUntil) {
          p.soakedUntil = 0;
          p.hearts = p.maxHearts;
        }
      }
      this.room.remainingSec = Math.max(0, this.room.remainingSec - 1);
      if (this.room.remainingSec <= 0) {
        this.room.status = 'finished';
        if (this.tickTimer !== null) window.clearInterval(this.tickTimer);
        if (this.botTimer !== null) window.clearInterval(this.botTimer);
        this.tickTimer = null;
        this.botTimer = null;
        this.pushFeed('🏆 時間到！快來看看誰是水花王國冠軍！', 'star');
      }
      this.broadcastRoom();
    }, 1000);

    this.botTimer = window.setInterval(() => {
      if (!this.room || this.room.status !== 'playing') return;
      const now = Date.now();
      const bots = Array.from(this.room.players.values()).filter(
        (p) => p.isBot && p.soakedUntil <= now,
      );
      if (bots.length === 0 || Math.random() > 0.45) return;
      const shooter = bots[Math.floor(Math.random() * bots.length)];
      const targets = Array.from(this.room.players.values()).filter((t) => {
        if (t.id === shooter.id || t.soakedUntil > now) return false;
        if (this.room?.mode === 'team3v3' && t.team === shooter.team) return false;
        return true;
      });
      if (targets.length === 0) return;
      this.applyHit(shooter, targets[Math.floor(Math.random() * targets.length)], 1);
    }, 3400);
  }

  private applyHit(shooter: PlayerState, target: PlayerState, damage: number): void {
    const room = this.room;
    if (!room || room.status !== 'playing') return;
    const now = Date.now();
    if (shooter.id === target.id) return;
    if (shooter.soakedUntil > now || target.soakedUntil > now) return;
    if (room.mode === 'team3v3' && shooter.team === target.team) return;

    if (target.starUntil > now) {
      this.sendToPlayer(target.id, {
        type: 'hit_received',
        fromName: shooter.name,
        damage: 0,
        remainingHearts: target.hearts,
        soaked: false,
        blockedByStar: true,
      });
      return;
    }

    if (target.shield > 0) {
      target.shield -= 1;
      this.pushFeed(
        `🫧 ${target.avatar} ${target.name} 的泡泡護盾彈開了 ${shooter.name} 的水花！`,
        'powerup',
      );
      this.sendToPlayer(target.id, {
        type: 'hit_received',
        fromName: shooter.name,
        damage: 0,
        remainingHearts: target.hearts,
        soaked: false,
        blockedByShield: true,
      });
      this.broadcastRoom();
      return;
    }

    const mult = shooter.starUntil > now ? 2 : 1;
    target.hearts = Math.max(0, target.hearts - damage);
    shooter.score += 25 * damage * mult;

    let soaked = false;
    if (target.hearts <= 0) {
      soaked = true;
      target.soakedUntil = now + SOAKED_RESPAWN_MS;
      target.soakedCount += 1;
      shooter.soaks += 1;
      shooter.score += 100 * mult;
      if (room.mode === 'team3v3') {
        if (shooter.team === 'red') room.teamScores.red += 1;
        if (shooter.team === 'blue') room.teamScores.blue += 1;
      }
      this.pushFeed(
        `💦 ${shooter.avatar} ${shooter.name} 把 ${target.avatar} ${target.name} 噴成落湯雞！`,
        'splash',
      );
    }

    this.sendToPlayer(target.id, {
      type: 'hit_received',
      fromName: shooter.name,
      damage,
      remainingHearts: target.hearts,
      soaked,
    });
    this.broadcastRoom();
  }

  private pickBalancedTeam(): TeamId {
    if (!this.room || this.room.mode !== 'team3v3') return 'none';
    let red = 0;
    let blue = 0;
    for (const p of this.room.players.values()) {
      if (p.team === 'red') red++;
      if (p.team === 'blue') blue++;
    }
    return red <= blue ? 'red' : 'blue';
  }

  private pickUnusedOutfit(team: TeamId): OutfitColor {
    if (!this.room) return PRESET_OUTFITS[0];
    if (team === 'red') {
      const pal = [PRESET_OUTFITS[0], PRESET_OUTFITS[4], PRESET_OUTFITS[3]];
      return pal[this.room.players.size % pal.length];
    }
    if (team === 'blue') {
      const pal = [PRESET_OUTFITS[1], PRESET_OUTFITS[2], PRESET_OUTFITS[5]];
      return pal[this.room.players.size % pal.length];
    }
    const used = new Set(Array.from(this.room.players.values()).map((p) => p.outfit.id));
    return (
      PRESET_OUTFITS.find((o) => !used.has(o.id)) ||
      PRESET_OUTFITS[this.room.players.size % PRESET_OUTFITS.length]
    );
  }

  private pushFeed(text: string, tone: FeedEvent['tone']): void {
    if (!this.room) return;
    this.room.feed.unshift({ id: randomId('ev'), ts: Date.now(), text, tone });
    if (this.room.feed.length > 16) this.room.feed.length = 16;
  }

  private toSnapshot(): RoomSnapshot {
    const r = this.room!;
    return {
      code: r.code,
      mode: r.mode,
      status: r.status,
      hostId: r.hostId,
      durationSec: r.durationSec,
      remainingSec: r.remainingSec,
      players: Array.from(r.players.values()),
      teamScores: { ...r.teamScores },
      feed: r.feed.slice(0, 8),
    };
  }

  private sendToPlayer(playerId: string, msg: ServerMessage): void {
    if (playerId === this.myPlayerId) {
      this.onMessage(msg);
      return;
    }
    const conn = this.guestConns.get(playerId);
    if (conn?.open) {
      conn.send(msg);
    }
  }

  private broadcastRoom(): void {
    if (!this.room) return;
    const msg: ServerMessage = { type: 'room_state', room: this.toSnapshot() };
    this.onMessage(msg);
    for (const conn of this.guestConns.values()) {
      if (conn.open) conn.send(msg);
    }
  }
}
