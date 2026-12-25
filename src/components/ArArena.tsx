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
  DEFAULT_MAX_HEARTS,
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
  CROSSHAIR_Y_RATIO,
  FloatingPopText,
  IncomingBalloon,
  LensDroplet,
  SplashParticle,
  WaterStream,
  drawBotPuppet,
  drawCrosshair,
  drawDrone,
  drawIncomingBalloon,
  drawLensDroplets,
  drawOffscreenRadarArrow,
  drawQuestionBlock,
  drawRealPersonTarget,
  drawTargetLockRing,
  drawVirtualParkBackdrop,
  drawWaterBlaster,
  drawWaterStream,
  projectSpherical,
} from '../game/arRenderer';
import {
  ArSensorController,
  getActiveMotionPermissionPromise,
  needsIosMotionPermission,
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
  soloVictory?: boolean;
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
  durationSec: number;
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
  durationSec,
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
  const SOLO_TOTAL_WAVES = 3;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sensorRef = useRef<ArSensorController | null>(null);
  const visionRef = useRef<VisionEngine | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [useVirtualBackdrop, setUseVirtualBackdrop] = useState(false);
  const [gyroActive, setGyroActive] = useState(false);
  const [gyroPromptNeeded, setGyroPromptNeeded] = useState(false);
  const [visionStatus, setVisionStatus] = useState<VisionStatus>('idle');

  const [pressure, setPressure] = useState(100);
  const [soloHearts, setSoloHearts] = useState(DEFAULT_MAX_HEARTS);
  const [soloShield, setSoloShield] = useState(0);
  const [soloWave, setSoloWave] = useState(1);
  const [soloRemainingSec, setSoloRemainingSec] = useState(durationSec);
  const [soloScore, setSoloScore] = useState(0);
  const [soloSoaks, setSoloSoaks] = useState(0);
  const [starRemainingSec, setStarRemainingSec] = useState(0);
  const [heldPowerUp, setHeldPowerUp] = useState<PowerUpType | null>('bubble-shield');
  const [splashFlash, setSplashFlash] = useState(0);
  const [hitShake, setHitShake] = useState(false);
  const [heartHitPulse, setHeartHitPulse] = useState(false);
  const [impactCallout, setImpactCallout] = useState<{ text: string; tone: 'hit' | 'shield' | 'star' } | null>(null);
  const [bannerMsg, setBannerMsg] = useState<string | null>(
    mode === 'solo'
      ? '🚁 無人機就在前方！轉動手機瞄準，或直接點畫面上的無人機／方塊噴水！'
      : '💦 對準同房間對手或問號方塊，按下噴射或直接點擊目標！',
  );
  const [soapBubbles, setSoapBubbles] = useState<SoapBubbleOverlay[]>([]);
  const [isHoldingFire, setIsHoldingFire] = useState(false);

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
    lensDroplets: [] as LensDroplet[],
    popTexts: [] as FloatingPopText[],
    realTargets: [] as DetectedRealTarget[],
    pressure: 100,
    recoil: 0,
    lastShotAt: 0,
    soloHearts: DEFAULT_MAX_HEARTS,
    soloShield: 0,
    soloStarUntil: 0,
    soloWave: 1,
    soloRemainingSec: durationSec,
    soloScore: 0,
    soloSoaks: 0,
    shotsFired: 0,
    shotsHit: 0,
    finished: false,
    nextBlockAt: Date.now() + 7500,
    noVisibleDronesSec: 0,
    lockedKind: 'none' as 'none' | 'enemy' | 'teammate' | 'block',
    lockedTargetId: null as string | null,
    timeSec: 0,
  });

  const showBanner = useCallback((text: string) => {
    setBannerMsg(text);
  }, []);

  const hitTimersRef = useRef<{ shake?: number; heart?: number; callout?: number; defeat?: number }>({});

  useEffect(() => {
    const timers = hitTimersRef.current;
    const stopHolding = () => setIsHoldingFire(false);
    const onVisibility = () => {
      if (document.hidden) setIsHoldingFire(false);
    };
    window.addEventListener('blur', stopHolding);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('blur', stopHolding);
      document.removeEventListener('visibilitychange', onVisibility);
      if (timers.shake) window.clearTimeout(timers.shake);
      if (timers.heart) window.clearTimeout(timers.heart);
      if (timers.callout) window.clearTimeout(timers.callout);
      if (timers.defeat) window.clearTimeout(timers.defeat);
    };
  }, []);

  // Juicy, unmistakable cartoon water-splash hit feedback (zero violence!)
  const triggerHitFeedback = useCallback(
    (kind: 'hit' | 'soaked' | 'shield' | 'star', customText?: string) => {
      const sim = simRef.current;
      const canvas = canvasRef.current;
      const w = canvas?.clientWidth || window.innerWidth;
      const h = canvas?.clientHeight || window.innerHeight;
      const timers = hitTimersRef.current;

      if (kind === 'shield') {
        arcadeAudio.playShieldBlock();
        setImpactCallout({ text: customText || '🫧 泡泡護盾彈開水花！', tone: 'shield' });
        if (timers.callout) window.clearTimeout(timers.callout);
        timers.callout = window.setTimeout(() => setImpactCallout(null), 950);
        return;
      }

      if (kind === 'star') {
        arcadeAudio.playStarJingle();
        setImpactCallout({ text: customText || '⭐ 無敵彩虹星反彈！', tone: 'star' });
        if (timers.callout) window.clearTimeout(timers.callout);
        timers.callout = window.setTimeout(() => setImpactCallout(null), 950);
        return;
      }

      // 1) Distinct wet splash audio
      if (kind === 'soaked') {
        arcadeAudio.playSoaked();
      } else {
        arcadeAudio.playGotHit();
      }

      // 2) Tactile phone vibration (Android / supported mobile browsers)
      try {
        navigator.vibrate?.(kind === 'soaked' ? [90, 40, 140, 40, 100] : [70, 30, 90]);
      } catch {
        // ignore unsupported vibrate
      }

      // 3) Screen shake + bright cyan water border flash + HUD heart bounce
      setSplashFlash(1);
      setHitShake(false);
      requestAnimationFrame(() => setHitShake(true));
      setHeartHitPulse(true);
      if (timers.shake) window.clearTimeout(timers.shake);
      if (timers.heart) window.clearTimeout(timers.heart);
      timers.shake = window.setTimeout(() => setHitShake(false), 360);
      timers.heart = window.setTimeout(() => setHeartHitPulse(false), 520);

      // 4) Center comic impact badge
      setImpactCallout({
        text: customText || (kind === 'soaked' ? '🐥 變成落湯雞！' : '💦 潑到了！ -1 ❤️'),
        tone: 'hit',
      });
      if (timers.callout) window.clearTimeout(timers.callout);
      timers.callout = window.setTimeout(() => setImpactCallout(null), 1050);

      // 5) Spawn 12 glossy water splats running down the camera lens!
      const dropletCount = kind === 'soaked' ? 18 : 12;
      const tints = [
        'rgba(56, 189, 248, 0.85)',
        'rgba(44, 166, 255, 0.82)',
        'rgba(125, 249, 255, 0.84)',
      ];
      for (let i = 0; i < dropletCount; i++) {
        sim.lensDroplets.push({
          x: w * (0.08 + Math.random() * 0.84),
          y: h * (0.14 + Math.random() * 0.58),
          r: 12 + Math.random() * 20,
          vy: 38 + Math.random() * 68,
          trailLen: 0,
          life: 1.45 + Math.random() * 0.55,
          maxLife: 2.0,
          tint: tints[i % tints.length],
        });
      }
      if (sim.lensDroplets.length > 28) {
        sim.lensDroplets.splice(0, sim.lensDroplets.length - 28);
      }

      // Also burst sparkling edge water drops inward
      for (let i = 0; i < 16; i++) {
        const ang = (Math.PI * 2 * i) / 16 + Math.random() * 0.25;
        sim.particles.push({
          x: w * 0.5 + Math.cos(ang) * (w * 0.42),
          y: h * 0.46 + Math.sin(ang) * (h * 0.36),
          vx: -Math.cos(ang) * (140 + Math.random() * 140),
          vy: -Math.sin(ang) * (140 + Math.random() * 140),
          r: 6 + Math.random() * 7,
          color: i % 2 === 0 ? '#38BDF8' : '#FFFFFF',
          life: 0.48,
          maxLife: 0.48,
          kind: 'drop',
        });
      }
      if (sim.particles.length > 140) {
        sim.particles.splice(0, sim.particles.length - 140);
      }
    },
    [],
  );

  useEffect(() => {
    if (!bannerMsg) return;
    const t = window.setTimeout(() => setBannerMsg(null), 3500);
    return () => window.clearTimeout(t);
  }, [bannerMsg]);

  // Spawn snappy 3-wave Solo progression (45-60s quick party match!)
  const spawnSoloWave = useCallback(
    (waveNum: number) => {
      const view = sensorRef.current?.getState() || { yaw: 0, pitch: 0 };
      const drones: ArDrone[] = [];
      const isBossWave = waveNum >= SOLO_TOTAL_WAVES;
      const count = isBossWave ? 2 : waveNum === 1 ? 3 : 4;

      const frontOffsets = [-12, 14, -34, 36];

      for (let i = 0; i < count; i++) {
        const offset = frontOffsets[i % frontOffsets.length] + (Math.random() * 8 - 4);
        const isSpiny = waveNum >= 2 && i % 2 === 1;
        drones.push({
          id: randomId('dr'),
          kind: isSpiny ? 'spiny' : 'scout',
          yaw: normalizeAngleDelta(view.yaw + offset),
          pitch: Math.max(-14, Math.min(18, view.pitch + (Math.random() * 14 - 5))),
          dist: 1.9 + Math.random() * 0.85,
          yawSpeed: (i % 2 === 0 ? 1 : -1) * Math.min(16, 7.5 + waveNum * 1.5),
          bobPhase: Math.random() * Math.PI * 2,
          hp: isSpiny ? 2 : 2,
          maxHp: 2,
          hitFlash: 0,
          fireCooldown: 2.2 + Math.random() * 2.2,
        });
      }

      if (isBossWave) {
        drones.push({
          id: randomId('boss'),
          kind: 'boss',
          yaw: view.yaw,
          pitch: Math.max(-6, Math.min(14, view.pitch + 6)),
          dist: 2.2,
          yawSpeed: 9,
          bobPhase: 0,
          hp: 7,
          maxHp: 7,
          hitFlash: 0,
          fireCooldown: 2.0,
        });
        showBanner(`👑 最終波（第 ${waveNum}/${SOLO_TOTAL_WAVES} 波）：擊落飛行船 Boss 立即通關！`);
      } else {
        showBanner(`🚁 第 ${waveNum}/${SOLO_TOTAL_WAVES} 波無人機群出動！`);
      }

      simRef.current.drones = drones;
      simRef.current.soloWave = waveNum;
      simRef.current.noVisibleDronesSec = 0;
      setSoloWave(waveNum);
    },
    [showBanner],
  );

  // Spawn ? Question Block right near the player's front field of view
  const spawnQuestionBlock = useCallback(() => {
    const sim = simRef.current;
    if (sim.blocks.length >= 2) return;
    const pool = mode === 'solo' ? SOLO_POWERUP_POOL : POWERUP_POOL;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    const view = sensorRef.current?.getState() || { yaw: 0, pitch: 0 };
    const side = sim.blocks.length % 2 === 0 ? 1 : -1;
    // Spawn within ±10°..±24° so it is immediately visible on portrait phones!
    const offsetYaw = side * (10 + Math.random() * 14);
    sim.blocks.push({
      id: randomId('qb'),
      yaw: normalizeAngleDelta(view.yaw + offsetYaw),
      pitch: Math.max(-12, Math.min(16, view.pitch + (Math.random() * 12 - 3))),
      dist: 1.95 + Math.random() * 0.4,
      powerUp: pick,
      bobPhase: Math.random() * Math.PI * 2,
      hp: 1,
    });
  }, [mode]);

  // Recenter AR view AND gently bring far-off targets back into front arc
  const handleRecenter = useCallback(() => {
    sensorRef.current?.recenter();
    const sim = simRef.current;
    // Pull drones & blocks cleanly in front of the newly calibrated center (0, 0)
    sim.drones.forEach((d, idx) => {
      const spread = (idx - (sim.drones.length - 1) / 2) * 18;
      d.yaw = normalizeAngleDelta(Math.max(-55, Math.min(55, spread)));
      d.pitch = Math.max(-10, Math.min(14, (idx % 3 - 1) * 7));
    });
    sim.blocks.forEach((b, idx) => {
      b.yaw = idx === 0 ? 14 : -14;
      b.pitch = 6;
    });
    sim.noVisibleDronesSec = 0;
    arcadeAudio.playBubblePop();
    showBanner('🎯 已重新置中！無人機與問號方塊已召喚回你正前方！');
  }, [showBanner]);

  // Initialize camera, sensors, vision AI, and initial wave
  useEffect(() => {
    let stream: MediaStream | null = null;
    let mounted = true;

    const sensor = new ArSensorController(() => {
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

    if (needsIosMotionPermission()) {
      const pendingPerm = getActiveMotionPermissionPromise();
      if (pendingPerm) {
        void pendingPerm.then((res) => {
          if (!mounted) return;
          if (res === 'granted') {
            sensor.restart();
            setGyroPromptNeeded(false);
          } else {
            setGyroPromptNeeded(true);
          }
        });
      } else {
        setGyroPromptNeeded(true);
      }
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

    // Spawn the first ? Question Block immediately in front!
    spawnQuestionBlock();

    return () => {
      mounted = false;
      sensor.stop();
      stream?.getTracks().forEach((t) => t.stop());
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };
  }, [mode, spawnQuestionBlock, spawnSoloWave, showBanner]);

  // Background vision AI polling at ~7 Hz in multiplayer with exact cover-crop alignment
  useEffect(() => {
    if (mode === 'solo') return;
    const interval = window.setInterval(() => {
      const r = roomRef.current;
      const vision = visionRef.current;
      const canvas = canvasRef.current;
      if (!r || !vision || !cameraActive || useVirtualBackdrop || !canvas) return;
      const me = r.players.find((p) => p.id === myPlayerId);
      const others = r.players.filter((p) => p.id !== myPlayerId);
      void vision
        .detectFrame(videoRef.current, others, me?.team || 'none', canvas.clientWidth, canvas.clientHeight)
        .then((targets) => {
          simRef.current.realTargets = targets;
        });
    }, 150);
    return () => window.clearInterval(interval);
  }, [mode, cameraActive, useVirtualBackdrop, myPlayerId]);

  // Solo mode match countdown timer so rounds never drag on (pauses while app is backgrounded)
  useEffect(() => {
    if (mode !== 'solo') return;
    const t = window.setInterval(() => {
      const sim = simRef.current;
      if (sim.finished || document.hidden) return;
      sim.soloRemainingSec = Math.max(0, sim.soloRemainingSec - 1);
      setSoloRemainingSec(sim.soloRemainingSec);
      if (sim.soloRemainingSec <= 0) {
        sim.finished = true;
        arcadeAudio.playVictory();
        onExit({
          mode: 'solo',
          score: sim.soloScore,
          soaks: sim.soloSoaks,
          waveReached: sim.soloWave,
          soloVictory: false,
          coinsEarned: Math.max(12, Math.round(sim.soloScore / 14) + sim.soloWave * 8),
          shotsFired: sim.shotsFired,
          shotsHit: sim.shotsHit,
        });
      }
    }, 1000);
    return () => window.clearInterval(t);
  }, [mode, onExit]);

  useEffect(() => {
    if (!lastIncomingHit) return;
    if (lastIncomingHit.blockedByStar) {
      triggerHitFeedback('star', `⭐ 無敵彈開 ${lastIncomingHit.fromName}！`);
    } else if (lastIncomingHit.blockedByShield) {
      triggerHitFeedback('shield', `🫧 護盾擋住 ${lastIncomingHit.fromName}！`);
    } else if (lastIncomingHit.soaked) {
      triggerHitFeedback('soaked', `🐥 被 ${lastIncomingHit.fromName} 噴成落湯雞！`);
      showBanner(`🐥 被 ${lastIncomingHit.fromName} 噴成落湯雞！擦乾 3 秒後復活！`);
    } else {
      triggerHitFeedback('hit', `💦 被 ${lastIncomingHit.fromName} 潑到了！ -1 ❤️`);
    }
  }, [lastIncomingHit, showBanner, triggerHitFeedback]);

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
      if (sim.particles.length > 140) {
        sim.particles.splice(0, sim.particles.length - 140);
      }
    },
    [],
  );

  const pushPopText = useCallback(
    (x: number, y: number, text: string, color = '#FFD400', scale = 1) => {
      const list = simRef.current.popTexts;
      list.push({
        x,
        y,
        text,
        color,
        life: 0.85,
        maxLife: 0.85,
        scale,
      });
      if (list.length > 16) {
        list.splice(0, list.length - 16);
      }
    },
    [],
  );

  // Fire at crosshair OR directly at a tapped (aimX, aimY) point on the screen!
  const triggerFire = useCallback(
    (aimX?: number, aimY?: number) => {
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
        mode === 'solo' ? sim.soloStarUntil > now : (myMpPlayer?.starUntil || 0) > now;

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
      const tx = typeof aimX === 'number' ? aimX : w * 0.5;
      const ty = typeof aimY === 'number' ? aimY : h * CROSSHAIR_Y_RATIO;
      const view = sensorRef.current?.getState() || { yaw: 0, pitch: 0, hasGyro: false };
      const timeSec = sim.timeSec;
      const assistBonus = 24;

      let hitX = tx;
      let hitY = ty;
      let hitSomething = false;

      // 1) Check ? Question Blocks first (using exact bobbed screen position!)
      for (let i = sim.blocks.length - 1; i >= 0; i--) {
        const b = sim.blocks[i];
        const bob = Math.sin(timeSec * 4 + b.bobPhase) * 8;
        const proj = projectSpherical(b.yaw, b.pitch, b.dist, view, w, h, bob);
        const hitR = 54 * proj.scale + blaster.splashRadius * 0.5 + assistBonus;
        if (proj.visible && Math.hypot(proj.x - tx, proj.y - ty) < hitR) {
          sim.blocks.splice(i, 1);
          setHeldPowerUp(b.powerUp);
          arcadeAudio.playBlockPowerUp();
          hitX = proj.x;
          hitY = proj.y;
          spawnSplashBurst(proj.x, proj.y, '#FFD400', 18);
          const pSpec = POWERUPS[b.powerUp];
          pushPopText(proj.x, proj.y - 24, `${pSpec.emoji} 獲得 ${pSpec.name}！`, '#FFD400', 1.15);
          showBanner(`🎁 擊中問號方塊！拿到【${pSpec.emoji} ${pSpec.name}】`);
          sim.shotsHit += 1;
          hitSomething = true;
          break;
        }
      }

      // 2) Solo Mode: incoming water balloons & drones
      if (mode === 'solo' && !hitSomething) {
        for (let i = sim.balloons.length - 1; i >= 0; i--) {
          const bal = sim.balloons[i];
          const proj = projectSpherical(bal.yaw, bal.pitch, 2.5 - bal.progress * 1.4, view, w, h);
          if (proj.visible && Math.hypot(proj.x - tx, proj.y - ty) < 52 + blaster.splashRadius * 0.5 + assistBonus) {
            sim.balloons.splice(i, 1);
            sim.soloScore += 30;
            setSoloScore(sim.soloScore);
            sim.shotsHit += 1;
            hitX = proj.x;
            hitY = proj.y;
            arcadeAudio.playBubblePop();
            spawnSplashBurst(proj.x, proj.y, bal.color, 12);
            pushPopText(proj.x, proj.y, '攔截水球 +30', '#7DF9FF');
            hitSomething = true;
            break;
          }
        }

        if (!hitSomething) {
          // Pick closest drone within magnetic hit radius
          let bestIdx = -1;
          let bestDist = Infinity;
          let bestProj = null as ReturnType<typeof projectSpherical> | null;

          for (let i = 0; i < sim.drones.length; i++) {
            const d = sim.drones[i];
            const bob = Math.sin(timeSec * 3.6 + d.bobPhase) * 9;
            const proj = projectSpherical(d.yaw, d.pitch, d.dist, view, w, h, bob);
            const hitRadius =
              (d.kind === 'boss' ? 70 : 48) * proj.scale + blaster.splashRadius * 0.5 + assistBonus;
            const distPx = Math.hypot(proj.x - tx, proj.y - ty);
            if (proj.visible && distPx < hitRadius && distPx < bestDist) {
              bestDist = distPx;
              bestIdx = i;
              bestProj = proj;
            }
          }

          if (bestIdx >= 0 && bestProj) {
            const d = sim.drones[bestIdx];
            const dmg = blaster.damage * (isStar ? 2 : 1);
            d.hp -= dmg;
            d.hitFlash = 0.16;
            sim.shotsHit += 1;
            hitX = bestProj.x;
            hitY = bestProj.y;
            hitSomething = true;

            if (d.hp <= 0) {
              sim.drones.splice(bestIdx, 1);
              const pts =
                (d.kind === 'boss' ? 300 : d.kind === 'spiny' ? 120 : 80) * (isStar ? 2 : 1);
              sim.soloScore += pts;
              sim.soloSoaks += 1;
              setSoloScore(sim.soloScore);
              setSoloSoaks(sim.soloSoaks);
              arcadeAudio.playCoin();
              spawnSplashBurst(bestProj.x, bestProj.y, '#38BDF8', 22);
              pushPopText(
                bestProj.x,
                bestProj.y - 12,
                d.kind === 'boss' ? `🏆 Boss 落湯！+${pts}` : `💦 噴落！+${pts}`,
                '#FFD400',
                d.kind === 'boss' ? 1.35 : 1.05,
              );
            } else {
              arcadeAudio.playSplashHit(blaster.id === 'pipe-cannon');
              spawnSplashBurst(bestProj.x, bestProj.y, '#38BDF8', 10);
              pushPopText(bestProj.x, bestProj.y - 16, `💦 -${dmg}`, '#FFFFFF');
            }
          }
        }
      }

      // 3) Multiplayer: AI Real Person targets + Virtual Practice Bots
      if (mode !== 'solo' && roomRef.current && !hitSomething) {
        const r = roomRef.current;
        const me = r.players.find((p) => p.id === myPlayerId);

        for (const rt of sim.realTargets) {
          const rx = rt.x * w;
          const ry = rt.y * h;
          const rw = rt.w * w;
          const rh = rt.h * h;
          const pad = blaster.splashRadius * 0.55 + assistBonus;
          if (tx >= rx - pad && tx <= rx + rw + pad && ty >= ry - pad && ty <= ry + rh + pad) {
            if (rt.isTeammate) {
              arcadeAudio.playBubblePop();
              pushPopText(tx, ty - 28, '🛡️ 隊友！別噴錯人', '#2BD968');
              hitSomething = true;
              break;
            }
            if (rt.player.soakedUntil <= now) {
              sim.shotsHit += 1;
              onReportHit(rt.player.id, blaster.damage, blaster.id);
              arcadeAudio.playSplashHit(true);
              hitX = rx + rw * 0.5;
              hitY = ry + rh * 0.4;
              spawnSplashBurst(hitX, hitY, '#38BDF8', 18);
              pushPopText(hitX, hitY - 20, `💦 命中 ${rt.player.name}！`, '#FFD400', 1.15);
              hitSomething = true;
              break;
            }
          }
        }

        if (!hitSomething) {
          for (const p of r.players) {
            if (!p.isBot || p.id === myPlayerId) continue;
            const puppet = sim.botPuppets.get(p.id);
            if (!puppet) continue;
            const bob = Math.sin(timeSec * 3.4 + puppet.bobPhase) * 8;
            const proj = projectSpherical(puppet.yaw, puppet.pitch, puppet.dist, view, w, h, bob);
            const hitR = 52 * proj.scale + blaster.splashRadius * 0.5 + assistBonus;
            if (proj.visible && Math.hypot(proj.x - tx, proj.y - ty) < hitR) {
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
                hitX = proj.x;
                hitY = proj.y;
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

      sim.streams.push({
        id: randomId('st'),
        targetX: hitX,
        targetY: hitY,
        color: blaster.id === 'pipe-cannon' ? '#2BD968' : '#38BDF8',
        rainbow: isStar,
        life: 0.17,
        maxLife: 0.17,
        thick: blaster.id === 'pipe-cannon' ? 22 : blaster.id === 'bubble-rapid' ? 11 : 15,
      });
      if (sim.streams.length > 12) {
        sim.streams.splice(0, sim.streams.length - 12);
      }

      if (!hitSomething) {
        spawnSplashBurst(tx, ty, '#7DF9FF', 6, false);
      }
    },
    [mode, myPlayerId, onReportHit, pushPopText, showBanner, spawnSplashBurst],
  );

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
        sim.soloHearts = Math.min(DEFAULT_MAX_HEARTS, sim.soloHearts + 1);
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
      sim.timeSec = timeSec;
      const view = sensorRef.current?.getState() || { yaw: 0, pitch: 0, hasGyro: false };

      if (now - sim.lastShotAt > 360 && sim.pressure < 100) {
        sim.pressure = Math.min(100, sim.pressure + dt * 26);
      }
      sim.recoil = Math.max(0, sim.recoil - dt * 6);

      if (now > sim.nextBlockAt) {
        spawnQuestionBlock();
        sim.nextBlockAt = now + (mode === 'solo' ? 10000 : 12000);
      }

      if (useVirtualBackdrop || !cameraActive) {
        drawVirtualParkBackdrop(ctx, w, h, view, timeSec);
      }

      let lockedKind: 'none' | 'enemy' | 'teammate' | 'block' = 'none';
      let lockedTargetId: string | null = null;
      let lockHighlight: { x: number; y: number; r: number; color: string; label: string } | null = null;

      const cx = w * 0.5;
      const cy = h * CROSSHAIR_Y_RATIO;
      const blaster = BLASTERS[profileRef.current.blaster];
      const lockPad = blaster.splashRadius * 0.5 + 24;

      // Update & draw ? Question Blocks
      for (const b of sim.blocks) {
        const bob = Math.sin(timeSec * 4 + b.bobPhase) * 8;
        const proj = projectSpherical(b.yaw, b.pitch, b.dist, view, w, h, bob);
        if (proj.visible) {
          drawQuestionBlock(ctx, b, proj, timeSec);
          if (Math.hypot(proj.x - cx, proj.y - cy) < 54 * proj.scale + lockPad) {
            lockedKind = 'block';
            lockHighlight = {
              x: proj.x,
              y: proj.y,
              r: 44 * proj.scale,
              color: '#FFD400',
              label: '🎁 鎖定道具！',
            };
          }
        } else {
          drawOffscreenRadarArrow(ctx, proj.angleRad, '#FFD400', '?', w, h);
        }
      }

      // Solo Mode simulation & drawing
      if (mode === 'solo' && !sim.finished) {
        if (sim.drones.length === 0) {
          if (sim.soloWave >= SOLO_TOTAL_WAVES) {
            sim.finished = true;
            sim.soloScore += 200;
            setSoloScore(sim.soloScore);
            arcadeAudio.playVictory();
            onExit({
              mode: 'solo',
              score: sim.soloScore,
              soaks: sim.soloSoaks,
              waveReached: SOLO_TOTAL_WAVES,
              soloVictory: true,
              coinsEarned: Math.max(30, Math.round(sim.soloScore / 12) + 25),
              shotsFired: sim.shotsFired,
              shotsHit: sim.shotsHit,
            });
          } else {
            spawnSoloWave(sim.soloWave + 1);
          }
        }

        let visibleDroneCount = 0;

        for (const d of sim.drones) {
          // Keep drones orbiting gently within a fun playable front-side arc (±75° around player)
          const relYaw = normalizeAngleDelta(d.yaw - view.yaw);
          if (Math.abs(relYaw) > 85) {
            // Gently steer back toward the player's side so seated players can still catch them!
            d.yaw = normalizeAngleDelta(d.yaw - Math.sign(relYaw) * Math.abs(d.yawSpeed) * 0.8 * dt);
          } else {
            d.yaw = normalizeAngleDelta(d.yaw + d.yawSpeed * dt);
          }
          d.hitFlash = Math.max(0, d.hitFlash - dt);
          d.fireCooldown -= dt;

          const bob = Math.sin(timeSec * 3.6 + d.bobPhase) * 9;
          const proj = projectSpherical(d.yaw, d.pitch, d.dist, view, w, h, bob);

          if (d.fireCooldown <= 0) {
            d.fireCooldown = d.kind === 'boss' ? 2.6 : 4.6 + Math.random() * 2.4;
            // Only shoot at player if drone is reasonably in front/visible so hits feel fair!
            if (Math.abs(normalizeAngleDelta(d.yaw - view.yaw)) < 65) {
              sim.balloons.push({
                id: randomId('bal'),
                yaw: d.yaw,
                pitch: d.pitch,
                progress: 0,
                color: d.kind === 'boss' ? '#FFD400' : '#38BDF8',
              });
            }
          }

          if (proj.visible) {
            visibleDroneCount++;
            drawDrone(ctx, d, proj, timeSec);
            const hitR = (d.kind === 'boss' ? 70 : 48) * proj.scale + lockPad;
            if (Math.hypot(proj.x - cx, proj.y - cy) < hitR && lockedKind !== 'block') {
              lockedKind = 'enemy';
              lockHighlight = {
                x: proj.x,
                y: proj.y,
                r: (d.kind === 'boss' ? 68 : 44) * proj.scale,
                color: '#FF3B30',
                label: '💦 鎖定！噴射',
              };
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

        // Soft-leash: if player sees zero drones for > 3s, smoothly pull nearest drone into front view
        if (visibleDroneCount === 0 && sim.drones.length > 0) {
          sim.noVisibleDronesSec += dt;
          if (sim.noVisibleDronesSec > 3.0) {
            const first = sim.drones[0];
            const diffYaw = normalizeAngleDelta(view.yaw - first.yaw);
            first.yaw = normalizeAngleDelta(first.yaw + Math.sign(diffYaw) * Math.min(Math.abs(diffYaw), 55 * dt));
            first.pitch += (view.pitch - first.pitch) * Math.min(1, dt * 2.2);
          }
        } else {
          sim.noVisibleDronesSec = 0;
        }

        // Update incoming water balloons
        for (let i = sim.balloons.length - 1; i >= 0; i--) {
          const bal = sim.balloons[i];
          bal.progress += dt * 0.42;
          const proj = projectSpherical(bal.yaw, bal.pitch, 2.5 - bal.progress * 1.4, view, w, h);
          if (proj.visible) {
            drawIncomingBalloon(ctx, bal, proj, timeSec);
          }
          if (bal.progress >= 1) {
            sim.balloons.splice(i, 1);
            if (sim.soloStarUntil > now) {
              triggerHitFeedback('star', '⭐ 無敵星彈開水球！');
            } else if (sim.soloShield > 0) {
              sim.soloShield -= 1;
              setSoloShield(sim.soloShield);
              triggerHitFeedback('shield', '🫧 泡泡護盾擋住了！');
            } else {
              sim.soloHearts = Math.max(0, sim.soloHearts - 1);
              setSoloHearts(sim.soloHearts);
              triggerHitFeedback(
                sim.soloHearts <= 0 ? 'soaked' : 'hit',
                sim.soloHearts <= 0 ? '🐥 全身濕透！落湯雞！' : '💦 被水球砸中！ -1 ❤️',
              );
              if (sim.soloHearts <= 0 && !sim.finished) {
                sim.finished = true;
                hitTimersRef.current.defeat = window.setTimeout(() => {
                  arcadeAudio.playVictory();
                  onExit({
                    mode: 'solo',
                    score: sim.soloScore,
                    soaks: sim.soloSoaks,
                    waveReached: sim.soloWave,
                    soloVictory: false,
                    coinsEarned: Math.max(10, Math.round(sim.soloScore / 15) + sim.soloWave * 8),
                    shotsFired: sim.shotsFired,
                    shotsHit: sim.shotsHit,
                  });
                }, 700);
              }
            }
          }
        }
      }

      // Multiplayer Mode: real AI targets + virtual practice bots
      if (mode !== 'solo' && roomRef.current) {
        const r = roomRef.current;
        const me = r.players.find((p) => p.id === myPlayerId);

        for (const rt of sim.realTargets) {
          drawRealPersonTarget(ctx, rt, w, h);
          const rx = rt.x * w;
          const ry = rt.y * h;
          const rw = rt.w * w;
          const rh = rt.h * h;
          if (cx >= rx - 16 && cx <= rx + rw + 16 && cy >= ry - 16 && cy <= ry + rh + 16) {
            lockedKind = rt.isTeammate ? 'teammate' : 'enemy';
            if (!rt.isTeammate) lockedTargetId = rt.player.id;
          }
        }

        const activeBotIds = new Set(r.players.filter((p) => p.isBot).map((p) => p.id));
        for (const id of sim.botPuppets.keys()) {
          if (!activeBotIds.has(id)) sim.botPuppets.delete(id);
        }

        for (const p of r.players) {
          if (!p.isBot || p.id === myPlayerId) continue;
          let puppet = sim.botPuppets.get(p.id);
          if (!puppet) {
            const idx = sim.botPuppets.size;
            const spread = (idx - 1.5) * 26;
            puppet = {
              playerId: p.id,
              yaw: normalizeAngleDelta(view.yaw + spread),
              pitch: (idx % 3 - 1) * 7,
              dist: 2.0 + (idx % 3) * 0.3,
              yawSpeed: (idx % 2 === 0 ? 1 : -1) * (9 + idx * 1.8),
              bobPhase: idx * 1.4,
              hitFlash: 0,
            };
            sim.botPuppets.set(p.id, puppet);
          }
          const relYaw = normalizeAngleDelta(puppet.yaw - view.yaw);
          if (Math.abs(relYaw) > 85) {
            puppet.yawSpeed = -Math.sign(relYaw) * Math.abs(puppet.yawSpeed);
          }
          puppet.yaw = normalizeAngleDelta(puppet.yaw + puppet.yawSpeed * dt);
          puppet.hitFlash = Math.max(0, puppet.hitFlash - dt);

          const isTeammate = r.mode === 'team3v3' && me?.team === p.team;
          const bob = Math.sin(timeSec * 3.4 + puppet.bobPhase) * 8;
          const proj = projectSpherical(puppet.yaw, puppet.pitch, puppet.dist, view, w, h, bob);
          if (proj.visible) {
            drawBotPuppet(ctx, p, puppet, proj, isTeammate);
            if (Math.hypot(proj.x - cx, proj.y - cy) < 52 * proj.scale + lockPad) {
              lockedKind = isTeammate ? 'teammate' : 'enemy';
              if (!isTeammate) {
                lockedTargetId = p.id;
                lockHighlight = {
                  x: proj.x,
                  y: proj.y,
                  r: 48 * proj.scale,
                  color: '#FF3B30',
                  label: `💦 鎖定 ${p.name}`,
                };
              }
            }
          } else if (!isTeammate && p.soakedUntil <= now) {
            drawOffscreenRadarArrow(ctx, proj.angleRad, p.outfit.hex, p.avatar, w, h);
          }
        }
      }

      if (lockHighlight) {
        drawTargetLockRing(
          ctx,
          lockHighlight.x,
          lockHighlight.y,
          lockHighlight.r,
          lockHighlight.color,
          lockHighlight.label,
          timeSec,
        );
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

      // Floating comic pop texts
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

      const myMpPlayer = roomRef.current?.players.find((p) => p.id === myPlayerId);
      const isStar =
        mode === 'solo' ? sim.soloStarUntil > now : (myMpPlayer?.starUntil || 0) > now;

      drawCrosshair(ctx, w, h, lockedKind, timeSec);
      drawWaterBlaster(ctx, w, h, profileRef.current.blaster, sim.recoil, isStar, timeSec);

      // Update & draw lens water splatter droplets dripping down the glass
      for (let i = sim.lensDroplets.length - 1; i >= 0; i--) {
        const d = sim.lensDroplets[i];
        d.life -= dt;
        if (d.life <= 0) {
          sim.lensDroplets.splice(i, 1);
          continue;
        }
        d.y += d.vy * dt;
        d.trailLen = Math.min(82, d.trailLen + d.vy * dt * 0.9);
      }
      if (sim.lensDroplets.length > 0) {
        drawLensDroplets(ctx, sim.lensDroplets);
      }

      ctx.restore();

      hudSyncAcc += dt;
      if (hudSyncAcc > 0.1) {
        hudSyncAcc = 0;
        setPressure(Math.round(sim.pressure));
        if (view.hasGyro) {
          setGyroActive(true);
          setGyroPromptNeeded(false);
        }
        const starEnd = mode === 'solo' ? sim.soloStarUntil : myMpPlayer?.starUntil || 0;
        setStarRemainingSec(Math.max(0, Math.ceil((starEnd - now) / 1000)));
        setSplashFlash((prev) => Math.max(0, prev - 0.08));
      }

      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [
    cameraActive,
    mode,
    myPlayerId,
    onExit,
    pushPopText,
    spawnQuestionBlock,
    spawnSoloWave,
    triggerHitFeedback,
    useVirtualBackdrop,
  ]);

  // Pointer drag aiming + direct Tap-to-Splash on any target!
  const dragStateRef = useRef<{
    active: boolean;
    x: number;
    y: number;
    startX: number;
    startY: number;
    moved: boolean;
  }>({
    active: false,
    x: 0,
    y: 0,
    startX: 0,
    startY: 0,
    moved: false,
  });

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    arcadeAudio.unlock();
    dragStateRef.current = {
      active: true,
      x: e.clientX,
      y: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const ds = dragStateRef.current;
    if (!ds.active) return;
    const dx = e.clientX - ds.x;
    const dy = e.clientY - ds.y;
    if (Math.hypot(e.clientX - ds.startX, e.clientY - ds.startY) > 10) {
      ds.moved = true;
    }
    ds.x = e.clientX;
    ds.y = e.clientY;
    if (ds.moved) {
      sensorRef.current?.applyDragDelta(dx, dy);
    }
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const wasTap = dragStateRef.current.active && !dragStateRef.current.moved;
    dragStateRef.current.active = false;
    if (wasTap) {
      const rect = e.currentTarget.getBoundingClientRect();
      triggerFire(e.clientX - rect.left, e.clientY - rect.top);
    }
  };

  const myMp = room?.players.find((p) => p.id === myPlayerId);
  const hearts = mode === 'solo' ? soloHearts : myMp?.hearts ?? DEFAULT_MAX_HEARTS;
  const maxHearts = DEFAULT_MAX_HEARTS;
  const shield = mode === 'solo' ? soloShield : myMp?.shield ?? 0;
  const remainingSec = mode === 'solo' ? soloRemainingSec : room?.remainingSec ?? 0;
  const soakedRemainingSec =
    mode !== 'solo' && myMp && myMp.soakedUntil > Date.now()
      ? Math.ceil((myMp.soakedUntil - Date.now()) / 1000)
      : 0;

  return (
    <div
      className={`ar-stage ${starRemainingSec > 0 ? 'star-glow-border' : ''} ${hitShake ? 'hit-shake' : ''}`}
    >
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
        onPointerCancel={() => {
          dragStateRef.current.active = false;
        }}
      />

      {splashFlash > 0.04 && (
        <div className="water-hit-overlay" style={{ opacity: splashFlash }} />
      )}

      {impactCallout && (
        <div className={`impact-callout tone-${impactCallout.tone}`} role="status">
          {impactCallout.text}
        </div>
      )}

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
          <div className={`hud-pill hud-hearts ${heartHitPulse ? 'heart-hit' : ''}`}>
            {Array.from({ length: maxHearts }).map((_, i) => (
              <span key={i} className={`heart-icon ${i < hearts ? 'full' : 'empty'}`}>
                {i < hearts ? '❤️' : '💧'}
              </span>
            ))}
            {shield > 0 && <span className="shield-chip">🫧 ×{shield}</span>}
          </div>

          <div className={`hud-pill hud-status-mini ${remainingSec <= 10 ? 'timer-urgent' : ''}`}>
            {mode === 'solo' ? (
              <span>
                🌊 {soloWave}/{SOLO_TOTAL_WAVES} 波 ・ ⭐ {soloScore} 分 ・ ⏱️ {soloRemainingSec} 秒
              </span>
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
                ? '🤖 AI 追蹤'
                : visionStatus === 'loading'
                  ? '⏳ AI 載入'
                  : '🎨 色塊'}
            </span>
          )}
          <button
            type="button"
            className="hud-icon-btn"
            onClick={() => setUseVirtualBackdrop((v) => !v)}
            title="切換真實相機／陽光草地背景"
          >
            <Camera size={18} />
          </button>
          <button
            type="button"
            className="hud-icon-btn"
            onClick={handleRecenter}
            title="重新置中（把目標拉回正前方）"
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

      {/* iOS Gyro Permission Pill (only shown if iOS still needs tap permission) */}
      {gyroPromptNeeded && !gyroActive && (
        <button
          type="button"
          className="gyro-enable-pill"
          onClick={async () => {
            const perm = await requestMotionPermissions();
            setGyroPromptNeeded(false);
            if (perm === 'granted') {
              sensorRef.current?.restart();
              showBanner('🧭 體感陀螺儀已啟動！轉動手機即可 360° 瞄準！');
            } else {
              showBanner('👆 未授權陀螺儀，可用手指拖曳視野或直接點目標射擊！');
            }
          }}
        >
          <Compass size={16} /> 點此開啟手機體感 360° 瞄準
        </button>
      )}

      {bannerMsg && <div className="ar-banner-toast">{bannerMsg}</div>}

      {mode !== 'solo' && room && room.feed.length > 0 && (
        <div className="ar-feed-strip">
          {room.feed.slice(0, 2).map((ev) => (
            <div key={ev.id} className={`feed-pill tone-${ev.tone}`}>
              {ev.text}
            </div>
          ))}
        </div>
      )}

      {starRemainingSec > 0 && (
        <div className="star-active-pill">
          <Sparkles size={16} /> 無敵彩虹星 {starRemainingSec} 秒！
        </div>
      )}

      {soakedRemainingSec > 0 && (
        <div className="soaked-overlay">
          <div className="soaked-card">
            <div className="soaked-duck">🐥</div>
            <h2>變成落湯雞啦！</h2>
            <p>快甩一甩毛巾擦乾，{soakedRemainingSec} 秒後滿血回歸！</p>
          </div>
        </div>
      )}

      {/* Bottom Controls */}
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
            {gyroActive ? '🧭 體感追蹤中・可點目標射擊' : '👆 拖曳視野・直接點目標射擊'}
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
