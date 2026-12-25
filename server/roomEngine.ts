import http from 'node:http';
import os from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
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
} from '../shared/protocol.ts';
import {
  sanitizeAvatar,
  sanitizeBlaster,
  sanitizeDurationSec,
  sanitizeMode,
  sanitizeName,
  sanitizeOutfit,
  sanitizePowerUp,
  sanitizeRoomCode,
  sanitizeTargetId,
  sanitizeTeam,
} from '../shared/sanitize.ts';

const MATCH_DURATION_SEC = 60;
const MAX_HEARTS = 3;
const SOAKED_RESPAWN_MS = 3000;
const STAR_DURATION_MS = 8000;
const MAX_ROOMS = 120;
const MAX_WS_PAYLOAD_BYTES = 8192;
const HIT_COOLDOWN_MS = 110;
const POWERUP_COOLDOWN_MS = 800;

interface ConnectedClient {
  ws: WebSocket;
  playerId: string;
  roomCode: string | null;
  lastHitAt: number;
  lastPowerUpAt: number;
  isAlive: boolean;
}

interface RoomInternal {
  code: string;
  mode: 'ffa' | 'team3v3';
  status: 'lobby' | 'playing' | 'finished';
  hostId: string;
  durationSec: number;
  remainingSec: number;
  players: Map<string, PlayerState>;
  teamScores: { red: number; blue: number };
  feed: FeedEvent[];
  tickTimer?: NodeJS.Timeout;
  botTimer?: NodeJS.Timeout;
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const BOT_NAMES = ['浪花小隊員', '泡泡水手', '海星隊長', '彩虹水滴', '西瓜衝浪手', '陽光夥伴'];
const BOT_AVATARS = ['🍄', '🦖', '⭐', '🫧', '🧢', '👑'];

function randomId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

export function getLanIps(): string[] {
  const nets = os.networkInterfaces();
  const ips: string[] = [];
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const net of list) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

export function attachSplashMultiplayer(httpServer: http.Server): {
  handleApi: (req: IncomingMessage, res: ServerResponse) => boolean;
} {
  const rooms = new Map<string, RoomInternal>();
  const clients = new Map<string, ConnectedClient>();

  function generateRoomCode(): string {
    for (let tries = 0; tries < 50; tries++) {
      let code = '';
      for (let i = 0; i < 4; i++) {
        code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
      }
      if (!rooms.has(code)) return code;
    }
    return `W${Math.floor(100 + Math.random() * 900)}`;
  }

  function send(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  function pushFeed(room: RoomInternal, text: string, tone: FeedEvent['tone']): void {
    room.feed.unshift({ id: randomId('ev'), ts: Date.now(), text, tone });
    if (room.feed.length > 16) room.feed.length = 16;
  }

  function toSnapshot(room: RoomInternal): RoomSnapshot {
    return {
      code: room.code,
      mode: room.mode,
      status: room.status,
      hostId: room.hostId,
      durationSec: room.durationSec,
      remainingSec: room.remainingSec,
      players: Array.from(room.players.values()),
      teamScores: { ...room.teamScores },
      feed: room.feed.slice(0, 8),
    };
  }

  function broadcastRoom(room: RoomInternal): void {
    const snapshot = toSnapshot(room);
    for (const p of room.players.values()) {
      if (p.isBot) continue;
      const c = clients.get(p.id);
      if (c) send(c.ws, { type: 'room_state', room: snapshot });
    }
  }

  function pickBalancedTeam(room: RoomInternal): TeamId {
    if (room.mode !== 'team3v3') return 'none';
    let red = 0;
    let blue = 0;
    for (const p of room.players.values()) {
      if (p.team === 'red') red++;
      if (p.team === 'blue') blue++;
    }
    return red <= blue ? 'red' : 'blue';
  }

  function stopRoomTimers(room: RoomInternal): void {
    if (room.tickTimer) {
      clearInterval(room.tickTimer);
      room.tickTimer = undefined;
    }
    if (room.botTimer) {
      clearInterval(room.botTimer);
      room.botTimer = undefined;
    }
  }

  function applyHit(
    room: RoomInternal,
    shooter: PlayerState,
    target: PlayerState,
    damage: number,
  ): void {
    const now = Date.now();
    if (room.status !== 'playing') return;
    if (shooter.id === target.id) return;
    if (shooter.soakedUntil > now || target.soakedUntil > now) return;
    if (room.mode === 'team3v3' && shooter.team === target.team) return;

    const targetClient = !target.isBot ? clients.get(target.id) : undefined;

    if (target.starUntil > now) {
      if (targetClient) {
        send(targetClient.ws, {
          type: 'hit_received',
          fromName: shooter.name,
          damage: 0,
          remainingHearts: target.hearts,
          soaked: false,
          blockedByStar: true,
        });
      }
      return;
    }

    if (target.shield > 0) {
      target.shield -= 1;
      pushFeed(
        room,
        `🫧 ${target.avatar} ${target.name} 的泡泡護盾彈開了 ${shooter.name} 的水花！`,
        'powerup',
      );
      if (targetClient) {
        send(targetClient.ws, {
          type: 'hit_received',
          fromName: shooter.name,
          damage: 0,
          remainingHearts: target.hearts,
          soaked: false,
          blockedByShield: true,
        });
      }
      broadcastRoom(room);
      return;
    }

    const starMultiplier = shooter.starUntil > now ? 2 : 1;
    target.hearts = Math.max(0, target.hearts - damage);
    shooter.score += 25 * damage * starMultiplier;

    let soaked = false;
    if (target.hearts <= 0) {
      soaked = true;
      target.soakedUntil = now + SOAKED_RESPAWN_MS;
      target.soakedCount += 1;
      shooter.soaks += 1;
      shooter.score += 100 * starMultiplier;

      if (room.mode === 'team3v3') {
        if (shooter.team === 'red') room.teamScores.red += 1;
        if (shooter.team === 'blue') room.teamScores.blue += 1;
      }

      pushFeed(
        room,
        `💦 ${shooter.avatar} ${shooter.name} 把 ${target.avatar} ${target.name} 噴成落湯雞！`,
        'splash',
      );
    }

    if (targetClient) {
      send(targetClient.ws, {
        type: 'hit_received',
        fromName: shooter.name,
        damage,
        remainingHearts: target.hearts,
        soaked,
      });
    }

    broadcastRoom(room);
  }

  function startMatch(room: RoomInternal): void {
    stopRoomTimers(room);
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

    pushFeed(
      room,
      room.mode === 'team3v3'
        ? '🚩 3v3 水槍團隊賽開始！紅菇隊 vs 藍星隊！'
        : '💦 4 人水槍大混戰開始！搶先噴濕對手拿高分！',
      'system',
    );
    broadcastRoom(room);

    room.tickTimer = setInterval(() => {
      const now = Date.now();
      for (const p of room.players.values()) {
        if (p.soakedUntil > 0 && now >= p.soakedUntil) {
          p.soakedUntil = 0;
          p.hearts = p.maxHearts;
        }
      }

      room.remainingSec = Math.max(0, room.remainingSec - 1);
      if (room.remainingSec <= 0) {
        room.status = 'finished';
        stopRoomTimers(room);
        pushFeed(room, '🏆 時間到！快來看看誰是水花王國冠軍！', 'star');
      }
      broadcastRoom(room);
    }, 1000);

    room.botTimer = setInterval(() => {
      if (room.status !== 'playing') return;
      const now = Date.now();
      const activeBots = Array.from(room.players.values()).filter(
        (p) => p.isBot && p.soakedUntil <= now,
      );
      if (activeBots.length === 0) return;

      const shooter = activeBots[Math.floor(Math.random() * activeBots.length)];
      const validTargets = Array.from(room.players.values()).filter((t) => {
        if (t.id === shooter.id || t.soakedUntil > now) return false;
        if (room.mode === 'team3v3' && t.team === shooter.team) return false;
        return true;
      });
      if (validTargets.length === 0) return;
      if (Math.random() > 0.45) return;

      const target = validTargets[Math.floor(Math.random() * validTargets.length)];
      applyHit(room, shooter, target, 1);
    }, 3400);
  }

  function leaveRoom(client: ConnectedClient): void {
    if (!client.roomCode) return;
    const room = rooms.get(client.roomCode);
    client.roomCode = null;
    if (!room) return;

    const leaving = room.players.get(client.playerId);
    room.players.delete(client.playerId);

    const realPlayers = Array.from(room.players.values()).filter((p) => !p.isBot);
    if (realPlayers.length === 0) {
      stopRoomTimers(room);
      rooms.delete(room.code);
      return;
    }

    if (room.hostId === client.playerId) {
      room.hostId = realPlayers[0].id;
      realPlayers[0].isHost = true;
    }
    if (leaving) {
      pushFeed(room, `👋 ${leaving.name} 離開了水槍房間`, 'system');
    }
    broadcastRoom(room);
  }

  function pickUnusedOutfit(room: RoomInternal, team: TeamId): OutfitColor {
    if (team === 'red') {
      const redPalette = [PRESET_OUTFITS[0], PRESET_OUTFITS[4], PRESET_OUTFITS[3]];
      return redPalette[room.players.size % redPalette.length];
    }
    if (team === 'blue') {
      const bluePalette = [PRESET_OUTFITS[1], PRESET_OUTFITS[2], PRESET_OUTFITS[5]];
      return bluePalette[room.players.size % bluePalette.length];
    }
    const used = new Set(Array.from(room.players.values()).map((p) => p.outfit.id));
    return (
      PRESET_OUTFITS.find((o) => !used.has(o.id)) ||
      PRESET_OUTFITS[room.players.size % PRESET_OUTFITS.length]
    );
  }

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  // Heartbeat to reap sleeping/zombie mobile connections
  const heartbeat = setInterval(() => {
    for (const c of clients.values()) {
      if (!c.isAlive) {
        c.ws.terminate();
        continue;
      }
      c.isAlive = false;
      try {
        c.ws.ping();
      } catch {
        c.ws.terminate();
      }
    }
  }, 25000);

  httpServer.on('close', () => {
    clearInterval(heartbeat);
  });

  httpServer.on('upgrade', (req, socket, head) => {
    const pathname = (req.url || '').split('?')[0];
    if (pathname !== '/ws') return;
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws) => {
    const playerId = randomId('pl');
    const client: ConnectedClient = {
      ws,
      playerId,
      roomCode: null,
      lastHitAt: 0,
      lastPowerUpAt: 0,
      isAlive: true,
    };
    clients.set(playerId, client);

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('message', (raw) => {
      let msg: ClientMessage;
      try {
        const parsed = JSON.parse(raw.toString());
        if (!parsed || typeof parsed !== 'object') return;
        msg = parsed as ClientMessage;
      } catch {
        return;
      }

      if (msg.type === 'create_room') {
        if (rooms.size >= MAX_ROOMS) {
          send(ws, { type: 'error', message: '目前房間數已達上限，請稍後再試。' });
          return;
        }
        leaveRoom(client);
        const code = generateRoomCode();
        const mode = sanitizeMode(msg.mode);
        const team: TeamId = mode === 'team3v3' ? 'red' : 'none';
        const player: PlayerState = {
          id: playerId,
          name: sanitizeName(msg.player?.name, '水槍勇士'),
          avatar: sanitizeAvatar(msg.player?.avatar, '🧢'),
          team,
          outfit: sanitizeOutfit(msg.player?.outfit),
          blaster: sanitizeBlaster(msg.player?.blaster),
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
        const room: RoomInternal = {
          code,
          mode,
          status: 'lobby',
          hostId: playerId,
          durationSec: MATCH_DURATION_SEC,
          remainingSec: MATCH_DURATION_SEC,
          players: new Map([[playerId, player]]),
          teamScores: { red: 0, blue: 0 },
          feed: [],
        };
        pushFeed(room, `🎉 ${player.avatar} ${player.name} 建立了房間 ${code}！`, 'system');
        rooms.set(code, room);
        client.roomCode = code;
        send(ws, { type: 'welcome', playerId, room: toSnapshot(room) });
        return;
      }

      if (msg.type === 'join_room') {
        const code = sanitizeRoomCode(msg.code);
        if (!code) {
          send(ws, { type: 'error', message: '房間代碼格式錯誤（請輸入 4～6 碼英數）。' });
          return;
        }
        const room = rooms.get(code);
        if (!room) {
          send(ws, {
            type: 'error',
            message: `找不到房間代碼「${code}」，請確認大小寫或建立新房。`,
          });
          return;
        }
        const maxPlayers = room.mode === 'team3v3' ? 6 : 4;
        if (room.players.size >= maxPlayers) {
          const firstBot = Array.from(room.players.values()).find((p) => p.isBot);
          if (firstBot) {
            room.players.delete(firstBot.id);
          } else {
            send(ws, { type: 'error', message: `房間 ${code} 已滿（上限 ${maxPlayers} 人）！` });
            return;
          }
        }
        leaveRoom(client);
        const team = pickBalancedTeam(room);
        const player: PlayerState = {
          id: playerId,
          name: sanitizeName(msg.player?.name, '水槍夥伴'),
          avatar: sanitizeAvatar(msg.player?.avatar, '🍄'),
          team,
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
        room.players.set(playerId, player);
        client.roomCode = code;
        pushFeed(room, `🌟 ${player.avatar} ${player.name} 加入了戰局！`, 'system');
        send(ws, { type: 'welcome', playerId, room: toSnapshot(room) });
        broadcastRoom(room);
        return;
      }

      if (!client.roomCode) return;
      const room = rooms.get(client.roomCode);
      if (!room) return;
      const me = room.players.get(playerId);
      if (!me) return;

      switch (msg.type) {
        case 'update_player': {
          if (msg.outfit) me.outfit = sanitizeOutfit(msg.outfit);
          if (msg.blaster) me.blaster = sanitizeBlaster(msg.blaster);
          if (typeof msg.ready === 'boolean') me.ready = msg.ready;
          if (msg.team && room.mode === 'team3v3') {
            const team = sanitizeTeam(msg.team);
            if (team === 'red' || team === 'blue') {
              const teamCount = Array.from(room.players.values()).filter(
                (p) => p.id !== me.id && p.team === team,
              ).length;
              if (teamCount < 3) me.team = team;
            }
          }
          broadcastRoom(room);
          break;
        }
        case 'set_duration': {
          if (room.hostId !== playerId || room.status === 'playing') return;
          const sec = sanitizeDurationSec(msg.durationSec, room.durationSec);
          room.durationSec = sec;
          room.remainingSec = sec;
          broadcastRoom(room);
          break;
        }
        case 'fill_bots': {
          if (room.hostId !== playerId || room.status === 'playing') return;
          const maxPlayers = room.mode === 'team3v3' ? 6 : 4;
          let botIdx = 0;
          while (room.players.size < maxPlayers) {
            const botId = randomId('bot');
            const team = pickBalancedTeam(room);
            const outfit = pickUnusedOutfit(room, team);
            room.players.set(botId, {
              id: botId,
              name: BOT_NAMES[botIdx % BOT_NAMES.length],
              avatar: BOT_AVATARS[botIdx % BOT_AVATARS.length],
              team,
              outfit,
              blaster: botIdx % 2 === 0 ? 'hydro-classic' : 'bubble-rapid',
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
            botIdx++;
          }
          pushFeed(room, '🤖 已補滿虛擬練習對手，隨時可以開打！', 'system');
          broadcastRoom(room);
          break;
        }
        case 'remove_bots': {
          if (room.hostId !== playerId || room.status === 'playing') return;
          for (const [id, p] of room.players.entries()) {
            if (p.isBot) room.players.delete(id);
          }
          broadcastRoom(room);
          break;
        }
        case 'start_match': {
          if (room.hostId !== playerId) return;
          if (room.players.size < 2) {
            send(ws, {
              type: 'error',
              message: '至少需要 2 名玩家！可以先點「補滿虛擬練習對手」立即開玩。',
            });
            return;
          }
          startMatch(room);
          break;
        }
        case 'report_hit': {
          const now = Date.now();
          if (now - client.lastHitAt < HIT_COOLDOWN_MS) return;
          client.lastHitAt = now;
          const targetId = sanitizeTargetId(msg.targetId);
          if (!targetId) return;
          const target = room.players.get(targetId);
          if (!target) return;
          const authDamage = BLASTERS[me.blaster]?.damage ?? 1;
          applyHit(room, me, target, authDamage);
          break;
        }
        case 'use_powerup': {
          if (room.status !== 'playing') return;
          const now = Date.now();
          if (now - client.lastPowerUpAt < POWERUP_COOLDOWN_MS) return;
          const pUp = sanitizePowerUp(msg.powerUp);
          if (!pUp) return;
          client.lastPowerUpAt = now;
          const targetId = sanitizeTargetId(msg.targetId);

          if (pUp === 'rainbow-star') {
            me.starUntil = now + STAR_DURATION_MS;
            pushFeed(room, `⭐ ${me.avatar} ${me.name} 吃到了無敵彩虹星！`, 'star');
            broadcastRoom(room);
          } else if (pUp === 'bubble-shield') {
            me.shield = 2;
            pushFeed(room, `🫧 ${me.avatar} ${me.name} 張開了泡泡防護罩！`, 'powerup');
            broadcastRoom(room);
          } else if (pUp === 'cool-soda') {
            me.hearts = Math.min(me.maxHearts, me.hearts + 1);
            pushFeed(room, `🥤 ${me.avatar} ${me.name} 喝了冰涼汽水補滿活力！`, 'powerup');
            broadcastRoom(room);
          } else if (pUp === 'mega-balloon') {
            const opponents = Array.from(room.players.values()).filter((p) => {
              if (p.id === me.id || p.soakedUntil > now) return false;
              if (room.mode === 'team3v3' && p.team === me.team) return false;
              return true;
            });
            if (targetId) {
              const direct = opponents.find((o) => o.id === targetId);
              if (direct) applyHit(room, me, direct, 2);
            } else {
              for (const opp of opponents.slice(0, 2)) {
                applyHit(room, me, opp, 1);
              }
            }
            pushFeed(room, `🎈 ${me.avatar} ${me.name} 拋出了超級大水球！`, 'powerup');
            broadcastRoom(room);
          } else if (pUp === 'soap-splatter') {
            const opponents = Array.from(room.players.values()).filter((p) => {
              if (p.id === me.id || p.isBot) return false;
              if (room.mode === 'team3v3' && p.team === me.team) return false;
              return true;
            });
            const target =
              (targetId ? opponents.find((o) => o.id === targetId) : undefined) ||
              opponents[0];
            if (target) {
              const tc = clients.get(target.id);
              if (tc) {
                send(tc.ws, {
                  type: 'soap_attack',
                  fromName: me.name,
                  durationMs: 3200,
                });
              }
            }
            pushFeed(room, `🐙 ${me.avatar} ${me.name} 噴出了頑皮肥皂泡！`, 'powerup');
            broadcastRoom(room);
          }
          break;
        }
        case 'leave_room': {
          leaveRoom(client);
          break;
        }
      }
    });

    ws.on('close', () => {
      leaveRoom(client);
      clients.delete(playerId);
    });
  });

  function handleApi(req: IncomingMessage, res: ServerResponse): boolean {
    if (req.url === '/api/network') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ips: getLanIps(), activeRooms: rooms.size }));
      return true;
    }
    if (req.url === '/api/health') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
      return true;
    }
    return false;
  }

  return { handleApi };
}
