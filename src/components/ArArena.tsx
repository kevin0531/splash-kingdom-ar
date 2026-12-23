import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Compass,
  LogOut,
  RotateCcw,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  BLASTERS,
  GameMode,
  POWERUPS,
  PowerUpType,
  RoomSnapshot,
} from '../../shared/protocol';
import { arcadeAudio } from '../game/audio';
import {
  ArBotPuppet,
  ArDrone,
  ArQuestionBlock,
  FloatingPopText,
  IncomingBalloon,
  SplashParticle,
  WaterStream,
  drawBotPuppet,
  drawCrosshair,
  drawDrone,
  drawIncomingBalloon,
  drawOffscreenRadarArrow,
  drawQuestionBlock,
  drawRealPersonTarget,
  drawVirtualParkBackdrop,
  drawWaterBlaster,
  drawWaterStream,
  projectSpherical,
} from '../game/arRenderer';
import {
  ArSensorController,
  normalizeAngleDelta,
  requestMotionPermissions,
} from '../game/sensors';
import { PlayerProfile } from '../game/storage';
import { DetectedRealTarget, VisionEngine, VisionStatus } from '../game/vision';

export interface MatchSummaryData {
  mode: GameMode;
  score: number;
  soaks: number;
  waveReached: number;
  coinsEarned: number;
  shotsFired: number;
  shotsHit: number;
  room?: RoomSnapshot | null;
  myPlayerId?: string;
}

interface SoapBubbleOverlay {
  id: string;
  xPct: number;
  yPct: number;
  size: number;
  hue: number;
}

interface ArArenaProps {
  mode: GameMode;
  profile: PlayerProfile;
  room: RoomSnapshot | null;
  myPlayerId: string;
  lastIncomingHit: {
    id: number;
    fromName: string;
    soaked: boolean;
    blockedByShield?: boolean;
    blockedByStar?: boolean;
  } | null;
  lastSoapAttack: { id: number; fromName: string; durationMs: number } | null;
  onReportHit: (targetId: string, damage: number, weapon: 'mega-balloon' | PlayerProfile['blaster']) => void;
  onUseMultiplayerPowerUp: (powerUp: PowerUpType, targetId?: string) => void;
  onExit: (summary?: MatchSummaryData) => void;
  onToggleMute: () => void;
  muted: boolean;
}

const POWERUP_POOL: PowerUpType[] = [
  'rainbow-star',
  'bubble-shield',
  'mega-balloon',
  'cool-soda',
  'soap-splatter',
];

const SOLO_POWERUP_POOL: PowerUpType[] = [
  'rainbow-star',
  'bubble-shield',
  'mega-balloon',
  'cool-soda',
];

function randomId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
}

export const ArArena: React.FC<ArArenaProps> = ({
  mode,
  profile,
  room,
  myPlayerId,
  lastIncomingHit,
  lastSoapAttack,
  onReportHit,
  onUseMultiplayerPowerUp,
  onExit,
  onToggleMute,
  muted,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sensorRef = useRef<ArSensorController | null>(null);
  const visionRef = useRef<VisionEngine | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [useVirtualBackdrop, setUseVirtualBackdrop] = useState(false);
  const [gyroPromptNeeded, setGyroPromptNeeded] = useState(false);
  const [visionStatus, setVisionStatus] = useState<VisionStatus>('idle');

  // HUD state synced lightly from simulation loop
  const [pressure, setPressure] = useState(100);
  const [soloHearts, setSoloHearts] = useState(4);
  const [soloShield, setSoloShield] = useState(0);
  const [soloWave, setSoloWave] = useState(1);
  const [soloScore, setSoloScore] = useState(0);
  const [soloSoaks, setSoloSoaks] = useState(0);
  const [starRemainingSec, setStarRemainingSec] = useState(0);
  const [heldPowerUp, setHeldPowerUp] = useState<PowerUpType | null>('bubble-shield');
  const [splashFlash, setSplashFlash] = useState(0);
  const [bannerMsg, setBannerMsg] = useState<string | null>(
    mode === 'solo'
      ? '🚁 第 1 波無人機出現！轉動手機或拖曳畫面瞄準噴水！'
      : '💦 對準同房間對手或問號方塊，按下噴射！',
  );
  const [soapBubbles, setSoapBubbles] = useState<SoapBubbleOverlay[]>([]);
  const [isHoldingFire, setIsHoldingFire] = useState(false);

  // Refs for high-frequency 60fps simulation
  const roomRef = useRef<RoomSnapshot | null>(room);
  roomRef.current = room;
  const profileRef = useRef(profile);
  profileRef.current = profile;

  const simRef = useRef({
    drones: [] as ArDrone[],
    blocks: [] as ArQuestionBlock[],
    botPuppets: new Map<string, ArBotPuppet>(),
    balloons: [] as IncomingBalloon[],
    streams: [] as WaterStream[],
    particles: [] as SplashParticle[],
    popTexts: [] as FloatingPopText[],
    realTargets: [] as DetectedRealTarget[],
    pressure: 100,
    recoil: 0,
    lastShotAt: 0,
    soloHearts: 4,
    soloShield: 0,
    soloStarUntil: 0,
    soloWave: 1,
    soloScore: 0,
    soloSoaks: 0,
    shotsFired: 0,
    shotsHit: 0,
    finished: false,
    nextBlockAt: Date.now() + 4500,
    lockedKind: 'none' as 'none' | 'enemy' | 'teammate' | 'block',
    lockedTargetId: null as string | null,
  });

  const showBanner = useCallback((text: string) => {
    setBannerMsg(text);
  }, []);

  useEffect(() => {
    if (!bannerMsg) return;
    const t = window.setTimeout(() => setBannerMsg(null), 3200);
    return () => window.clearTimeout(t);
  }, [bannerMsg]);

  // Spawn a wave of cartoon drones for Solo Mode
  const spawnSoloWave = useCallback((waveNum: number) => {
    const drones: ArDrone[] = [];
    const isBossWave = waveNum % 3 === 0;
    const count = isBossWave ? 2 + Math.floor(waveNum / 3) : Math.min(7, 3 + waveNum);

    for (let i = 0; i < count; i++) {
      const spreadYaw = ((i / count) * 260 - 130) + (Math.random() * 24 - 12);
      const isSpiny = waveNum >= 2 && i % 3 === 1;
      drones.push({
        id: randomId('dr'),
        kind: isSpiny ? 'spiny' : 'scout',
        yaw: normalizeAngleDelta(spreadYaw),
        pitch: Math.random() * 24 - 8,
        dist: 2.1 + Math.random() * 1.4,
        yawSpeed: (Math.random() > 0.5 ? 1 : -1) * (14 + waveNum * 2.5),
        bobPhase: Math.random() * Math.PI * 2,
        hp: isSpiny ? 3 : 2,
        maxHp: isSpiny ? 3 : 2,
        hitFlash: 0,
        fireCooldown: 2.6 + Math.random() * 3.5,
      });
    }

    if (isBossWave) {
      drones.push({
        id: randomId('boss'),
        kind: 'boss',
        yaw: 0,
        pitch: 8,
        dist: 2.6,
        yawSpeed: 12 + waveNum,
        bobPhase: 0,
        hp: 8 + waveNum * 2,
        maxHp: 8 + waveNum * 2,
        hitFlash: 0,
        fireCooldown: 2.2,
      });
      showBanner(`👑 第 ${waveNum} 波：巨大泡泡飛行船 Boss 來襲！`);
    } else {
      showBanner(`🚁 第 ${waveNum} 波無人機群出動！`);
    }

    simRef.current.drones = drones;
    simRef.current.soloWave = waveNum;
    setSoloWave(waveNum);
  }, [showBanner]);

  const spawnQuestionBlock = useCallback(() => {
    const sim = simRef.current;
    if (sim.blocks.length >= 2) return;
    const pool = mode === 'solo' ? SOLO_POWERUP_POOL : POWERUP_POOL;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    const view = sensorRef.current?.getState() || { yaw: 0, pitch: 0 };
    const offsetYaw = (Math.random() > 0.5 ? 1 : -1) * (25 + Math.random() * 70);
    sim.blocks.push({
      id: randomId('qb'),
      yaw: normalizeAngleDelta(view.yaw + offsetYaw),
      pitch: Math.random() * 18 - 4,
      dist: 2.2 + Math.random() * 0.6,
      powerUp: pick,
      bobPhase: Math.random() * Math.PI * 2,
      hp: 1,
    });
  }, [mode]);

  // Initialize camera, sensors, vision AI, and initial wave
  useEffect(() => {
    let stream: MediaStream | null = null;
    let mounted = true;

    const sensor = new ArSensorController(() => {
      // Shake phone to pop soap bubbles & cool down water tank!
      setSoapBubbles((prev) => {
        if (prev.length > 0) {
          arcadeAudio.playBubblePop();
          showBanner('✨ 搖一搖把肥皂泡泡甩光了！');
          return [];
        }
        return prev;
      });
      simRef.current.pressure = Math.min(100, simRef.current.pressure + 35);
      setPressure(Math.round(simRef.current.pressure));
    });
    sensorRef.current = sensor;
    sensor.start();

    // Check if iOS requires explicit gesture to grant gyro permission
    const doe = DeviceOrientationEvent as typeof DeviceOrientationEvent & {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof doe !== 'undefined' && typeof doe.requestPermission === 'function') {
      setGyroPromptNeeded(true);
    }

    async function initCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraActive(false);
        setUseVirtualBackdrop(true);
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        if (!mounted) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
          setCameraActive(true);
          setUseVirtualBackdrop(false);
        }
      } catch {
        if (mounted) {
          setCameraActive(false);
          setUseVirtualBackdrop(true);
        }
      }
    }

    void initCamera();

    // Load AI person detection in multiplayer modes
    if (mode !== 'solo') {
      const vision = new VisionEngine();
      visionRef.current = vision;
      setVisionStatus('loading');
      void vision.loadAiModel().then((st) => {
        if (mounted) setVisionStatus(st);
      });
    } else {
      spawnSoloWave(1);
    }

    // Spawn an early ? block right away so players discover power-ups immediately
    window.setTimeout(() => {
      if (mounted) spawnQuestionBlock();
    }, 1500);

    return () => {
      mounted = false;
      sensor.stop();
      stream?.getTracks().forEach((t) => t.stop());
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };
  }, [mode, spawnQuestionBlock, spawnSoloWave, showBanner]);

  // Background vision AI polling at ~8 Hz in multiplayer
  useEffect(() => {
    if (mode === 'solo') return;
    const interval = window.setInterval(() => {
      const r = roomRef.current;
      const vision = visionRef.current;
      if (!r || !vision || !cameraActive || useVirtualBackdrop) return;
      const me = r.players.find((p) => p.id === myPlayerId);
      const others = r.players.filter((p) => p.id !== myPlayerId);
      void vision
        .detectFrame(videoRef.current, others, me?.team || 'none')
        .then((targets) => {
          simRef.current.realTargets = targets;
        });
    }, 140);
    return () => window.clearInterval(interval);
  }, [mode, cameraActive, useVirtualBackdrop, myPlayerId]);

  // Handle incoming multiplayer hit feedback
  useEffect(() => {
    if (!lastIncomingHit) return;
    if (lastIncomingHit.blockedByStar) {
      arcadeAudio.playStarJingle();
      showBanner(`⭐ 無敵彩虹星彈開了 ${lastIncomingHit.fromName} 的水柱！`);
    } else if (lastIncomingHit.blockedByShield) {
      arcadeAudio.playShieldBlock();
      showBanner(`🫧 泡泡護盾擋住了 ${lastIncomingHit.fromName} 的水花！`);
    } else if (lastIncomingHit.soaked) {
      arcadeAudio.playSoaked();
      setSplashFlash(1);
      showBanner(`🐥 被 ${lastIncomingHit.fromName} 噴成落湯雞！擦乾 4 秒後復活！`);
    } else {
      arcadeAudio.playSplashHit(false);
      setSplashFlash(0.8);
      showBanner(`💦 被 ${lastIncomingHit.fromName} 噴到了！快躲開！`);
    }
  }, [lastIncomingHit, showBanner]);

  // Handle incoming soap bubble screen splatter
  useEffect(() => {
    if (!lastSoapAttack) return;
    arcadeAudio.playBubblePop();
    showBanner(`🐙 ${lastSoapAttack.fromName} 噴了頑皮肥皂泡！點擊或搖手機戳破！`);
    const bubbles: SoapBubbleOverlay[] = Array.from({ length: 8 }).map((_, i) => ({
      id: `${lastSoapAttack.id}_${i}`,
      xPct: 14 + Math.random() * 72,
      yPct: 16 + Math.random() * 62,
      size: 74 + Math.random() * 54,
      hue: (i * 48 + Math.random() * 30) % 360,
    }));
    setSoapBubbles(bubbles);
    const t = window.setTimeout(() => setSoapBubbles([]), lastSoapAttack.durationMs);
    return () => window.clearTimeout(t);
  }, [lastSoapAttack, showBanner]);

  // Watch multiplayer match end
  useEffect(() => {
    if (mode !== 'solo' && room && room.status === 'finished' && !simRef.current.finished) {
      simRef.current.finished = true;
      arcadeAudio.playVictory();
      const me = room.players.find((p) => p.id === myPlayerId);
      const score = me?.score || 0;
      const soaks = me?.soaks || 0;
      onExit({
        mode,
        score,
        soaks,
        waveReached: 0,
        coinsEarned: Math.max(15, Math.round(score / 12) + soaks * 10),
        shotsFired: simRef.current.shotsFired,
        shotsHit: simRef.current.shotsHit,
        room,
        myPlayerId,
      });
    }
  }, [mode, room, myPlayerId, onExit]);

  const spawnSplashBurst = useCallback(
    (x: number, y: number, color: string, count = 14, includeRing = true) => {
      const sim = simRef.current;
      if (includeRing) {
        sim.particles.push({
          x,
          y,
          vx: 0,
          vy: 0,
          r: 12,
          color,
          life: 0.34,
          maxLife: 0.34,
          kind: 'ring',
        });
      }
      for (let i = 0; i < count; i++) {
        const ang = (Math.PI * 2 * i) / count + Math.random() * 0.4;
        const spd = 90 + Math.random() * 210;
        sim.particles.push({
          x,
          y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd - 50,
          r: 4 + Math.random() * 6,
          color: i % 3 === 0 ? '#FFFFFF' : color,
          life: 0.42 + Math.random() * 0.25,
          maxLife: 0.65,
          kind: i % 4 === 0 ? 'bubble' : 'drop',
        });
      }
    },
    [],
  );

  const pushPopText = useCallback((x: number, y: number, text: string, color = '#FFD400', scale = 1) => {
    simRef.current.popTexts.push({
      x,
      y,
      text,
      color,
      life: 0.85,
      maxLife: 0.85,
      scale,
    });
  }, []);

  const triggerFire = useCallback(() => {
    const sim = simRef.current;
    const canvas = canvasRef.current;
    if (!canvas || sim.finished) return;

    const now = Date.now();
    const myMpPlayer = roomRef.current?.players.find((p) => p.id === myPlayerId);
    if (mode !== 'solo' && myMpPlayer && myMpPlayer.soakedUntil > now) {
      return;
    }

    const blaster = BLASTERS[profileRef.current.blaster];
    if (now - sim.lastShotAt < blaster.fireRateMs) return;

    const isStar =
      mode === 'solo'
        ? sim.soloStarUntil > now
        : (myMpPlayer?.starUntil || 0) > now;

    if (!isStar && sim.pressure < blaster.pressureCost) {
      showBanner('🫧 水壓不足！停頓 1 秒或搖手機快速補壓！');
      return;
    }

    sim.lastShotAt = now;
    sim.shotsFired += 1;
    sim.recoil = 1;
    if (!isStar) {
      sim.pressure = Math.max(0, sim.pressure - blaster.pressureCost);
      setPressure(Math.round(sim.pressure));
    }

    arcadeAudio.playWaterSquirt(blaster.id);

    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const cx = w * 0.5;
    const cy = h * 0.46;

    sim.streams.push({
      id: randomId('st'),
      targetX: cx,
      targetY: cy,
      color: blaster.id === 'pipe-cannon' ? '#2BD968' : '#38BDF8',
      rainbow: isStar,
      life: 0.16,
      maxLife: 0.16,
      thick: blaster.id === 'pipe-cannon' ? 22 : blaster.id === 'bubble-rapid' ? 11 : 15,
    });

    const view = sensorRef.current?.getState() || { yaw: 0, pitch: 0, hasGyro: false };
    let hitSomething = false;

    // 1) Check ? Question Blocks first!
    for (let i = sim.blocks.length - 1; i >= 0; i--) {
      const b = sim.blocks[i];
      const proj = projectSpherical(b.yaw, b.pitch, b.dist, view, w, h);
      if (proj.visible && Math.hypot(proj.x - cx, proj.y - cy) < 52 * proj.scale + blaster.splashRadius * 0.45) {
        sim.blocks.splice(i, 1);
        setHeldPowerUp(b.powerUp);
        arcadeAudio.playBlockPowerUp();
        spawnSplashBurst(proj.x, proj.y, '#FFD400', 18);
        const pSpec = POWERUPS[b.powerUp];
        pushPopText(proj.x, proj.y - 24, `${pSpec.emoji} 獲得 ${pSpec.name}！`, '#FFD400', 1.15);
        showBanner(`🎁 擊中問號方塊！拿到【${pSpec.emoji} ${pSpec.name}】`);
        sim.shotsHit += 1;
        hitSomething = true;
        break;
      }
    }

    // 2) Solo Mode: check incoming balloons & drones
    if (mode === 'solo' && !hitSomething) {
      // Shoot down incoming water balloons!
      for (let i = sim.balloons.length - 1; i >= 0; i--) {
        const bal = sim.balloons[i];
        const proj = projectSpherical(bal.yaw, bal.pitch, 2.5 - bal.progress * 1.4, view, w, h);
        if (proj.visible && Math.hypot(proj.x - cx, proj.y - cy) < 46 + blaster.splashRadius * 0.4) {
          sim.balloons.splice(i, 1);
          sim.soloScore += 30;
          setSoloScore(sim.soloScore);
          sim.shotsHit += 1;
          arcadeAudio.playBubblePop();
          spawnSplashBurst(proj.x, proj.y, bal.color, 12);
          pushPopText(proj.x, proj.y, '攔截水球 +30', '#7DF9FF');
          hitSomething = true;
          break;
        }
      }

      if (!hitSomething) {
        for (let i = sim.drones.length - 1; i >= 0; i--) {
          const d = sim.drones[i];
          const proj = projectSpherical(d.yaw, d.pitch, d.dist, view, w, h);
          const hitRadius = (d.kind === 'boss' ? 68 : 42) * proj.scale + blaster.splashRadius * 0.45;
          if (proj.visible && Math.hypot(proj.x - cx, proj.y - cy) < hitRadius) {
            const dmg = blaster.damage * (isStar ? 2 : 1);
            d.hp -= dmg;
            d.hitFlash = 0.16;
            sim.shotsHit += 1;
            hitSomething = true;

            if (d.hp <= 0) {
              sim.drones.splice(i, 1);
              const pts = (d.kind === 'boss' ? 300 : d.kind === 'spiny' ? 120 : 80) * (isStar ? 2 : 1);
              sim.soloScore += pts;
              sim.soloSoaks += 1;
              setSoloScore(sim.soloScore);
              setSoloSoaks(sim.soloSoaks);
              arcadeAudio.playCoin();
              spawnSplashBurst(proj.x, proj.y, '#38BDF8', 22);
              pushPopText(
                proj.x,
                proj.y - 12,
                d.kind === 'boss' ? `🏆 Boss 落湯！+${pts}` : `💦 噴落！+${pts}`,
                '#FFD400',
                d.kind === 'boss' ? 1.35 : 1.05,
              );
            } else {
              arcadeAudio.playSplashHit(blaster.id === 'pipe-cannon');
              spawnSplashBurst(proj.x, proj.y, '#38BDF8', 10);
              pushPopText(proj.x, proj.y - 16, `💦 -${dmg}`, '#FFFFFF');
            }
            break;
          }
        }
      }
    }

    // 3) Multiplayer: check AI Real Person targets + Virtual Practice Bots
    if (mode !== 'solo' && roomRef.current && !hitSomething) {
      const r = roomRef.current;
      const me = r.players.find((p) => p.id === myPlayerId);

      // 3a) Real human targets detected by Camera AI / Color Blob
      for (const rt of sim.realTargets) {
        const rx = rt.x * w;
        const ry = rt.y * h;
        const rw = rt.w * w;
        const rh = rt.h * h;
        const pad = blaster.splashRadius * 0.45;
        if (cx >= rx - pad && cx <= rx + rw + pad && cy >= ry - pad && cy <= ry + rh + pad) {
          if (rt.isTeammate) {
            arcadeAudio.playBubblePop();
            pushPopText(cx, cy - 28, '🛡️ 隊友！別噴錯人', '#2BD968');
            hitSomething = true;
            break;
          }
          if (rt.player.soakedUntil <= now) {
            sim.shotsHit += 1;
            onReportHit(rt.player.id, blaster.damage, blaster.id);
            arcadeAudio.playSplashHit(true);
            spawnSplashBurst(cx, cy, '#38BDF8', 18);
            pushPopText(cx, cy - 20, `💦 命中 ${rt.player.name}！`, '#FFD400', 1.15);
            hitSomething = true;
            break;
          }
        }
      }

      // 3b) Virtual practice bot puppets
      if (!hitSomething) {
        for (const p of r.players) {
          if (!p.isBot || p.id === myPlayerId) continue;
          const puppet = sim.botPuppets.get(p.id);
          if (!puppet) continue;
          const proj = projectSpherical(puppet.yaw, puppet.pitch, puppet.dist, view, w, h);
          if (proj.visible && Math.hypot(proj.x - cx, proj.y - cy) < 48 * proj.scale + blaster.splashRadius * 0.45) {
            const isTeammate = r.mode === 'team3v3' && me?.team === p.team;
            if (isTeammate) {
              arcadeAudio.playBubblePop();
              pushPopText(proj.x, proj.y - 24, '🛡️ 同隊好夥伴！', '#2BD968');
              hitSomething = true;
              break;
            }
            if (p.soakedUntil <= now) {
              puppet.hitFlash = 0.16;
              sim.shotsHit += 1;
              onReportHit(p.id, blaster.damage, blaster.id);
              arcadeAudio.playSplashHit(p.hearts <= blaster.damage);
              spawnSplashBurst(proj.x, proj.y, p.outfit.hex, 18);
              pushPopText(
                proj.x,
                proj.y - 20,
                p.hearts <= blaster.damage ? `🐥 ${p.name} 落湯雞！` : `💦 命中 ${p.name}`,
                '#FFD400',
                1.1,
              );
              hitSomething = true;
              break;
            }
          }
        }
      }
    }

    if (!hitSomething) {
      spawnSplashBurst(cx, cy, '#7DF9FF', 6, false);
    }
  }, [mode, myPlayerId, onReportHit, pushPopText, showBanner, spawnSplashBurst]);

  // Trigger held Mario Power-Up!
  const handleUsePowerUp = useCallback(() => {
    if (!heldPowerUp) return;
    const item = heldPowerUp;
    setHeldPowerUp(null);
    const sim = simRef.current;
    const canvas = canvasRef.current;
    const w = canvas?.clientWidth || window.innerWidth;
    const h = canvas?.clientHeight || window.innerHeight;

    if (item === 'rainbow-star') {
      arcadeAudio.playStarJingle();
      sim.pressure = 100;
      setPressure(100);
      if (mode === 'solo') {
        sim.soloStarUntil = Date.now() + 8000;
      } else {
        onUseMultiplayerPowerUp(item);
      }
      spawnSplashBurst(w * 0.5, h * 0.5, '#FFD400', 26);
      showBanner('⭐ 無敵彩虹星啟動！8 秒無限水壓＋雙倍分數！');
    } else if (item === 'bubble-shield') {
      arcadeAudio.playShieldBlock();
      if (mode === 'solo') {
        sim.soloShield = 2;
        setSoloShield(2);
      } else {
        onUseMultiplayerPowerUp(item);
      }
      showBanner('🫧 泡泡防護罩啟動！可抵擋 2 次水花！');
    } else if (item === 'cool-soda') {
      arcadeAudio.playCoin();
      sim.pressure = 100;
      setPressure(100);
      if (mode === 'solo') {
        sim.soloHearts = Math.min(4, sim.soloHearts + 1);
        setSoloHearts(sim.soloHearts);
      } else {
        onUseMultiplayerPowerUp(item);
      }
      showBanner('🥤 喝下冰涼汽水！水壓 100% 並恢復 1 顆愛心！');
    } else if (item === 'mega-balloon') {
      arcadeAudio.playSplashHit(true);
      spawnSplashBurst(w * 0.5, h * 0.45, '#38BDF8', 32);
      if (mode === 'solo') {
        let cleared = 0;
        for (let i = sim.drones.length - 1; i >= 0; i--) {
          sim.drones[i].hp -= 4;
          sim.drones[i].hitFlash = 0.25;
          if (sim.drones[i].hp <= 0) {
            sim.drones.splice(i, 1);
            sim.soloScore += 100;
            sim.soloSoaks += 1;
            cleared++;
          }
        }
        sim.balloons = [];
        setSoloScore(sim.soloScore);
        setSoloSoaks(sim.soloSoaks);
        showBanner(`🎈 超級大水球爆開！一次淋濕 ${cleared} 架無人機！`);
      } else {
        onUseMultiplayerPowerUp(item, sim.lockedTargetId || undefined);
        showBanner('🎈 拋出超級大水球！大範圍水花噴射！');
      }
    } else if (item === 'soap-splatter') {
      arcadeAudio.playBubblePop();
      onUseMultiplayerPowerUp(item, sim.lockedTargetId || undefined);
      showBanner('🐙 噴出頑皮肥皂泡！讓對手畫面糊滿泡泡！');
    }
  }, [heldPowerUp, mode, onUseMultiplayerPowerUp, showBanner, spawnSplashBurst]);

  // Hold-to-spray interval & keyboard Space support
  useEffect(() => {
    if (!isHoldingFire) return;
    triggerFire();
    const t = window.setInterval(() => {
      triggerFire();
    }, 110);
    return () => window.clearInterval(t);
  }, [isHoldingFire, triggerFire]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        e.preventDefault();
        triggerFire();
      } else if (e.code === 'KeyE') {
        handleUsePowerUp();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [triggerFire, handleUsePowerUp]);

  // Main 60 FPS AR Animation & Physics Loop
  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();
    let hudSyncAcc = 0;

    const loop = (nowTs: number) => {
      const dt = Math.min(0.05, (nowTs - lastTs) / 1000);
      lastTs = nowTs;
      const timeSec = nowTs / 1000;
      const now = Date.now();

      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) {
        rafId = requestAnimationFrame(loop);
        return;
      }

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      const sim = simRef.current;
      const view = sensorRef.current?.getState() || { yaw: 0, pitch: 0, hasGyro: false };

      // Auto-refill water pressure smoothly
      if (now - sim.lastShotAt > 360 && sim.pressure < 100) {
        sim.pressure = Math.min(100, sim.pressure + dt * 26);
      }
      sim.recoil = Math.max(0, sim.recoil - dt * 6);

      // Periodic ? Question Block spawning
      if (now > sim.nextBlockAt) {
        spawnQuestionBlock();
        sim.nextBlockAt = now + (mode === 'solo' ? 11500 : 13000);
      }

      // Draw virtual Mario park backdrop if camera unavailable or toggled
      if (useVirtualBackdrop || !cameraActive) {
        drawVirtualParkBackdrop(ctx, w, h, view, timeSec);
      }

      let lockedKind: 'none' | 'enemy' | 'teammate' | 'block' = 'none';
      let lockedTargetId: string | null = null;
      const cx = w * 0.5;
      const cy = h * 0.46;

      // Update & draw ? Question Blocks
      for (const b of sim.blocks) {
        const proj = projectSpherical(b.yaw, b.pitch, b.dist, view, w, h);
        if (proj.visible) {
          drawQuestionBlock(ctx, b, proj, timeSec);
          if (Math.hypot(proj.x - cx, proj.y - cy) < 55 * proj.scale) {
            lockedKind = 'block';
          }
        } else {
          drawOffscreenRadarArrow(ctx, proj.angleRad, '#FFD400', '?', w, h);
        }
      }

      // Solo Mode simulation & drawing
      if (mode === 'solo' && !sim.finished) {
        if (sim.drones.length === 0) {
          spawnSoloWave(sim.soloWave + 1);
        }

        for (const d of sim.drones) {
          d.yaw = normalizeAngleDelta(d.yaw + d.yawSpeed * dt);
          d.hitFlash = Math.max(0, d.hitFlash - dt);
          d.fireCooldown -= dt;

          if (d.fireCooldown <= 0) {
            d.fireCooldown = d.kind === 'boss' ? 2.4 : 4.2 + Math.random() * 2.4;
            sim.balloons.push({
              id: randomId('bal'),
              yaw: d.yaw,
              pitch: d.pitch,
              progress: 0,
              color: d.kind === 'boss' ? '#FFD400' : '#38BDF8',
            });
          }

          const proj = projectSpherical(d.yaw, d.pitch, d.dist, view, w, h);
          if (proj.visible) {
            drawDrone(ctx, d, proj, timeSec);
            if (Math.hypot(proj.x - cx, proj.y - cy) < (d.kind === 'boss' ? 68 : 44) * proj.scale) {
              lockedKind = 'enemy';
            }
          } else {
            drawOffscreenRadarArrow(
              ctx,
              proj.angleRad,
              d.kind === 'boss' ? '#2BD968' : '#FF3B30',
              d.kind === 'boss' ? '👑' : '🚁',
              w,
              h,
            );
          }
        }

        // Update incoming drone water balloons
        for (let i = sim.balloons.length - 1; i >= 0; i--) {
          const bal = sim.balloons[i];
          bal.progress += dt * 0.42;
          const proj = projectSpherical(bal.yaw, bal.pitch, 2.5 - bal.progress * 1.4, view, w, h);
          if (proj.visible) {
            drawIncomingBalloon(ctx, bal, proj);
          }
          if (bal.progress >= 1) {
            sim.balloons.splice(i, 1);
            if (sim.soloStarUntil > now) {
              arcadeAudio.playStarJingle();
              pushPopText(cx, cy - 30, '⭐ 無敵彈開！', '#FFD400');
            } else if (sim.soloShield > 0) {
              sim.soloShield -= 1;
              setSoloShield(sim.soloShield);
              arcadeAudio.playShieldBlock();
              pushPopText(cx, cy - 30, '🫧 泡泡擋住了！', '#38BDF8');
            } else {
              sim.soloHearts = Math.max(0, sim.soloHearts - 1);
              setSoloHearts(sim.soloHearts);
              setSplashFlash(0.9);
              arcadeAudio.playSoaked();
              if (sim.soloHearts <= 0 && !sim.finished) {
                sim.finished = true;
                arcadeAudio.playVictory();
                onExit({
                  mode: 'solo',
                  score: sim.soloScore,
                  soaks: sim.soloSoaks,
                  waveReached: sim.soloWave,
                  coinsEarned: Math.max(10, Math.round(sim.soloScore / 15) + sim.soloWave * 8),
                  shotsFired: sim.shotsFired,
                  shotsHit: sim.shotsHit,
                });
              }
            }
          }
        }
      }

      // Multiplayer Mode: draw real AI targets + virtual practice bots
      if (mode !== 'solo' && roomRef.current) {
        const r = roomRef.current;
        const me = r.players.find((p) => p.id === myPlayerId);

        // Draw real humans tracked by AI/Color
        for (const rt of sim.realTargets) {
          drawRealPersonTarget(ctx, rt, w, h);
          const rx = rt.x * w;
          const ry = rt.y * h;
          const rw = rt.w * w;
          const rh = rt.h * h;
          if (cx >= rx && cx <= rx + rw && cy >= ry && cy <= ry + rh) {
            lockedKind = rt.isTeammate ? 'teammate' : 'enemy';
            if (!rt.isTeammate) lockedTargetId = rt.player.id;
          }
        }

        // Prune bot puppets that left the room
        const activeBotIds = new Set(r.players.filter((p) => p.isBot).map((p) => p.id));
        for (const id of sim.botPuppets.keys()) {
          if (!activeBotIds.has(id)) sim.botPuppets.delete(id);
        }

        // Sync & draw bot puppets
        for (const p of r.players) {
          if (!p.isBot || p.id === myPlayerId) continue;
          let puppet = sim.botPuppets.get(p.id);
          if (!puppet) {
            const idx = sim.botPuppets.size;
            puppet = {
              playerId: p.id,
              yaw: normalizeAngleDelta(-90 + idx * 55),
              pitch: (idx % 3 - 1) * 8,
              dist: 2.2 + (idx % 3) * 0.35,
              yawSpeed: (idx % 2 === 0 ? 1 : -1) * (12 + idx * 2.5),
              bobPhase: idx * 1.4,
              hitFlash: 0,
            };
            sim.botPuppets.set(p.id, puppet);
          }
          puppet.yaw = normalizeAngleDelta(puppet.yaw + puppet.yawSpeed * dt);
          puppet.hitFlash = Math.max(0, puppet.hitFlash - dt);

          const isTeammate = r.mode === 'team3v3' && me?.team === p.team;
          const proj = projectSpherical(puppet.yaw, puppet.pitch, puppet.dist, view, w, h);
          if (proj.visible) {
            drawBotPuppet(ctx, p, puppet, proj, isTeammate, timeSec);
            if (Math.hypot(proj.x - cx, proj.y - cy) < 52 * proj.scale) {
              lockedKind = isTeammate ? 'teammate' : 'enemy';
              if (!isTeammate) lockedTargetId = p.id;
            }
          } else if (!isTeammate && p.soakedUntil <= now) {
            drawOffscreenRadarArrow(ctx, proj.angleRad, p.outfit.hex, p.avatar, w, h);
          }
        }
      }

      sim.lockedKind = lockedKind;
      sim.lockedTargetId = lockedTargetId;

      // Water streams
      for (let i = sim.streams.length - 1; i >= 0; i--) {
        const st = sim.streams[i];
        st.life -= dt;
        if (st.life <= 0) {
          sim.streams.splice(i, 1);
          continue;
        }
        drawWaterStream(ctx, st, w, h, timeSec);
      }

      // Splash particles
      for (let i = sim.particles.length - 1; i >= 0; i--) {
        const pt = sim.particles[i];
        pt.life -= dt;
        if (pt.life <= 0) {
          sim.particles.splice(i, 1);
          continue;
        }
        const alpha = Math.max(0, pt.life / pt.maxLife);
        ctx.save();
        ctx.globalAlpha = alpha;
        if (pt.kind === 'ring') {
          pt.r += dt * 165;
          ctx.strokeStyle = pt.color;
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          pt.x += pt.vx * dt;
          pt.y += pt.vy * dt;
          pt.vy += 260 * dt;
          ctx.fillStyle = pt.color;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
          ctx.fill();
          if (pt.kind === 'bubble') {
            ctx.strokeStyle = '#1B254B';
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }
        }
        ctx.restore();
      }

      // Floating Mario comic pop texts
      for (let i = sim.popTexts.length - 1; i >= 0; i--) {
        const pop = sim.popTexts[i];
        pop.life -= dt;
        pop.y -= dt * 44;
        if (pop.life <= 0) {
          sim.popTexts.splice(i, 1);
          continue;
        }
        ctx.save();
        ctx.globalAlpha = Math.min(1, (pop.life / pop.maxLife) * 1.4);
        ctx.font = `900 ${Math.round(18 * pop.scale)}px "Noto Sans TC", "Fredoka", sans-serif`;
        ctx.textAlign = 'center';
        ctx.lineWidth = 5;
        ctx.strokeStyle = '#1B254B';
        ctx.strokeText(pop.text, pop.x, pop.y);
        ctx.fillStyle = pop.color;
        ctx.fillText(pop.text, pop.x, pop.y);
        ctx.restore();
      }

      // Crosshair & First-Person Water Gun
      const myMpPlayer = roomRef.current?.players.find((p) => p.id === myPlayerId);
      const isStar =
        mode === 'solo' ? sim.soloStarUntil > now : (myMpPlayer?.starUntil || 0) > now;

      drawCrosshair(ctx, w, h, lockedKind, timeSec);
      drawWaterBlaster(ctx, w, h, profileRef.current.blaster, sim.recoil, isStar, timeSec);

      ctx.restore();

      // Throttle lightweight React HUD updates (~10Hz)
      hudSyncAcc += dt;
      if (hudSyncAcc > 0.1) {
        hudSyncAcc = 0;
        setPressure(Math.round(sim.pressure));
        const starEnd = mode === 'solo' ? sim.soloStarUntil : myMpPlayer?.starUntil || 0;
        setStarRemainingSec(Math.max(0, Math.ceil((starEnd - now) / 1000)));
        setSplashFlash((prev) => Math.max(0, prev - 0.12));
      }

      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [cameraActive, mode, myPlayerId, onExit, pushPopText, spawnQuestionBlock, spawnSoloWave, useVirtualBackdrop]);

  // Pointer drag aiming on canvas (for desktop or comfortable phone panning)
  const dragStateRef = useRef<{ active: boolean; x: number; y: number; moved: boolean }>({
    active: false,
    x: 0,
    y: 0,
    moved: false,
  });

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    arcadeAudio.unlock();
    dragStateRef.current = { active: true, x: e.clientX, y: e.clientY, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const ds = dragStateRef.current;
    if (!ds.active) return;
    const dx = e.clientX - ds.x;
    const dy = e.clientY - ds.y;
    if (Math.hypot(dx, dy) > 4) ds.moved = true;
    ds.x = e.clientX;
    ds.y = e.clientY;
    sensorRef.current?.applyDragDelta(dx, dy);
  };

  const handleCanvasPointerUp = () => {
    const wasTap = dragStateRef.current.active && !dragStateRef.current.moved;
    dragStateRef.current.active = false;
    if (wasTap) {
      triggerFire();
    }
  };

  const myMp = room?.players.find((p) => p.id === myPlayerId);
  const hearts = mode === 'solo' ? soloHearts : myMp?.hearts ?? 4;
  const maxHearts = 4;
  const shield = mode === 'solo' ? soloShield : myMp?.shield ?? 0;
  const soakedRemainingSec =
    mode !== 'solo' && myMp && myMp.soakedUntil > Date.now()
      ? Math.ceil((myMp.soakedUntil - Date.now()) / 1000)
      : 0;

  return (
    <div className={`ar-stage ${starRemainingSec > 0 ? 'star-glow-border' : ''}`}>
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        className={`ar-camera-video ${cameraActive && !useVirtualBackdrop ? 'visible' : 'hidden'}`}
      />

      <canvas
        ref={canvasRef}
        className="ar-canvas"
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={handleCanvasPointerUp}
        onPointerCancel={handleCanvasPointerUp}
      />

      {/* Water Splash Screen Flash */}
      {splashFlash > 0.05 && (
        <div className="water-hit-overlay" style={{ opacity: splashFlash }} />
      )}

      {/* Interactive Soap Bubbles from Soap Splatter Power-Up */}
      {soapBubbles.length > 0 && (
        <div className="soap-layer">
          {soapBubbles.map((b) => (
            <button
              key={b.id}
              type="button"
              className="soap-bubble"
              style={{
                left: `${b.xPct}%`,
                top: `${b.yPct}%`,
                width: `${b.size}px`,
                height: `${b.size}px`,
                background: `radial-gradient(circle at 30% 30%, rgba(255,255,255,0.92), hsla(${b.hue}, 90%, 70%, 0.72))`,
              }}
              onClick={() => {
                arcadeAudio.playBubblePop();
                setSoapBubbles((prev) => prev.filter((item) => item.id !== b.id));
              }}
              aria-label="戳破泡泡"
            >
              🫧
            </button>
          ))}
        </div>
      )}

      {/* Top HUD */}
      <div className="ar-top-hud">
        <div className="hud-left">
          <div className="hud-pill hud-hearts">
            {Array.from({ length: maxHearts }).map((_, i) => (
              <span key={i} className={`heart-icon ${i < hearts ? 'full' : 'empty'}`}>
                {i < hearts ? '❤️' : '💧'}
              </span>
            ))}
            {shield > 0 && <span className="shield-chip">🫧 ×{shield}</span>}
          </div>

          <div className="hud-pill hud-status-mini">
            {mode === 'solo' ? (
              <span>🌊 第 {soloWave} 波 ・ ⭐ {soloScore} 分</span>
            ) : room?.mode === 'team3v3' ? (
              <span>
                🍄 紅 {room.teamScores.red} : {room.teamScores.blue} 藍 ⭐ ・ ⏱️ {room.remainingSec} 秒
              </span>
            ) : (
              <span>
                🏆 {myMp?.score ?? 0} 分 ・ ⏱️ {room?.remainingSec ?? 0} 秒
              </span>
            )}
          </div>
        </div>

        <div className="hud-right">
          {mode !== 'solo' && (
            <span className={`ai-badge ${visionStatus === 'ai-ready' ? 'ready' : ''}`}>
              {visionStatus === 'ai-ready'
                ? '🤖 AI 真人追蹤'
                : visionStatus === 'loading'
                  ? '⏳ 載入 AI 中'
                  : '🎨 色塊追蹤'}
            </span>
          )}
          <button
            type="button"
            className="hud-icon-btn"
            onClick={() => setUseVirtualBackdrop((v) => !v)}
            title="切換真實相機／瑪利歐草地背景"
          >
            <Camera size={18} />
          </button>
          <button
            type="button"
            className="hud-icon-btn"
            onClick={() => sensorRef.current?.recenter()}
            title="校正視野中心"
          >
            <RotateCcw size={18} />
          </button>
          <button type="button" className="hud-icon-btn" onClick={onToggleMute} title="音效開關">
            {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
          </button>
          <button
            type="button"
            className="hud-icon-btn hud-exit"
            onClick={() => {
              if (mode === 'solo') {
                onExit({
                  mode: 'solo',
                  score: simRef.current.soloScore,
                  soaks: simRef.current.soloSoaks,
                  waveReached: simRef.current.soloWave,
                  coinsEarned: Math.max(5, Math.round(simRef.current.soloScore / 18)),
                  shotsFired: simRef.current.shotsFired,
                  shotsHit: simRef.current.shotsHit,
                });
              } else {
                onExit();
              }
            }}
            title="離開戰場"
          >
            <LogOut size={18} />
          </button>
        </div>
      </div>

      {/* iOS Gyro Permission Pill */}
      {gyroPromptNeeded && (
        <button
          type="button"
          className="gyro-enable-pill"
          onClick={async () => {
            const perm = await requestMotionPermissions();
            setGyroPromptNeeded(false);
            if (perm === 'granted') {
              showBanner('🧭 動作感測已開啟！轉動手機即可 360° 瞄準！');
            } else {
              showBanner('👆 陀螺儀未授權，可改用手指拖曳畫面 360° 瞄準！');
            }
          }}
        >
          <Compass size={16} /> 點此開啟手機陀螺儀 360° 瞄準
        </button>
      )}

      {/* Cheerful Event Banner */}
      {bannerMsg && <div className="ar-banner-toast">{bannerMsg}</div>}

      {/* Multiplayer Live Feed */}
      {mode !== 'solo' && room && room.feed.length > 0 && (
        <div className="ar-feed-strip">
          {room.feed.slice(0, 2).map((ev) => (
            <div key={ev.id} className={`feed-pill tone-${ev.tone}`}>
              {ev.text}
            </div>
          ))}
        </div>
      )}

      {/* Rainbow Star Active Countdown */}
      {starRemainingSec > 0 && (
        <div className="star-active-pill">
          <Sparkles size={16} /> 無敵彩虹星 {starRemainingSec} 秒！
        </div>
      )}

      {/* Soaked (Dry-off Respawn) Non-Violent Overlay */}
      {soakedRemainingSec > 0 && (
        <div className="soaked-overlay">
          <div className="soaked-card">
            <div className="soaked-duck">🐥</div>
            <h2>變成落湯雞啦！</h2>
            <p>快甩一甩毛巾擦乾，{soakedRemainingSec} 秒後滿血回歸！</p>
          </div>
        </div>
      )}

      {/* Bottom Controls: Water Pressure + Spray Trigger + Mario Item Box */}
      <div className="ar-bottom-controls">
        <div className="pressure-widget">
          <div className="pressure-label">
            <span>💧 水箱壓力</span>
            <span>{starRemainingSec > 0 ? '∞' : `${pressure}%`}</span>
          </div>
          <div className="pressure-track">
            <div
              className={`pressure-fill ${starRemainingSec > 0 ? 'rainbow' : pressure < 25 ? 'low' : ''}`}
              style={{ width: `${starRemainingSec > 0 ? 100 : pressure}%` }}
            />
          </div>
          <div className="aim-hint">
            {cameraActive && !useVirtualBackdrop ? '實景 AR 運作中・可拖曳微調' : '可拖曳畫面 360° 轉動瞄準'}
          </div>
        </div>

        <button
          type="button"
          className={`spray-trigger-btn ${isHoldingFire ? 'pressed' : ''}`}
          onPointerDown={(e) => {
            e.preventDefault();
            arcadeAudio.unlock();
            setIsHoldingFire(true);
          }}
          onPointerUp={() => setIsHoldingFire(false)}
          onPointerLeave={() => setIsHoldingFire(false)}
          onPointerCancel={() => setIsHoldingFire(false)}
        >
          <span className="spray-emoji">💦</span>
          <span className="spray-text">噴射！</span>
        </button>

        <button
          type="button"
          className={`item-box-btn ${heldPowerUp ? 'has-item' : 'empty'}`}
          onClick={handleUsePowerUp}
          disabled={!heldPowerUp}
          title={heldPowerUp ? POWERUPS[heldPowerUp].shortDesc : '射擊空中 ? 方塊拿道具'}
        >
          {heldPowerUp ? (
            <>
              <span className="item-emoji">{POWERUPS[heldPowerUp].emoji}</span>
              <span className="item-name">{POWERUPS[heldPowerUp].name}</span>
            </>
          ) : (
            <>
              <span className="item-q">?</span>
              <span className="item-name">打方塊拿道具</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
};
