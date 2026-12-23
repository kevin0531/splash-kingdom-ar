import {
  BLASTERS,
  BlasterId,
  POWERUPS,
  PlayerState,
  PowerUpType,
} from '../../shared/protocol';
import { normalizeAngleDelta, OrientationState } from './sensors';
import { DetectedRealTarget } from './vision';

export interface ArDrone {
  id: string;
  kind: 'scout' | 'spiny' | 'boss';
  yaw: number;
  pitch: number;
  dist: number;
  yawSpeed: number;
  bobPhase: number;
  hp: number;
  maxHp: number;
  hitFlash: number;
  fireCooldown: number;
}

export interface ArQuestionBlock {
  id: string;
  yaw: number;
  pitch: number;
  dist: number;
  powerUp: PowerUpType;
  bobPhase: number;
  hp: number;
}

export interface ArBotPuppet {
  playerId: string;
  yaw: number;
  pitch: number;
  dist: number;
  yawSpeed: number;
  bobPhase: number;
  hitFlash: number;
}

export interface IncomingBalloon {
  id: string;
  yaw: number;
  pitch: number;
  progress: number; // 0 (at drone) -> 1 (hits player)
  color: string;
}

export interface WaterStream {
  id: string;
  targetX: number;
  targetY: number;
  color: string;
  rainbow: boolean;
  life: number;
  maxLife: number;
  thick: number;
}

export interface SplashParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  color: string;
  life: number;
  maxLife: number;
  kind: 'drop' | 'bubble' | 'star' | 'ring';
}

export interface FloatingPopText {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
  scale: number;
}

export interface LensDroplet {
  x: number;
  y: number;
  r: number;
  vy: number;
  trailLen: number;
  life: number;
  maxLife: number;
  tint: string;
}

export interface ProjectedPoint {
  x: number;
  y: number;
  scale: number;
  visible: boolean;
  angleRad: number;
}

export const CROSSHAIR_Y_RATIO = 0.46;

/**
 * Aspect-ratio-aware FOV matching typical mobile cameras (~26-28mm focal length).
 * Portrait phones have narrower horizontal FOV and taller vertical FOV.
 */
export function getCameraFov(width: number, height: number): { fovX: number; fovY: number } {
  const aspect = width / Math.max(1, height);
  if (aspect < 1) {
    const fovY = 64;
    const fovX = Math.max(42, Math.min(62, fovY * aspect * 1.25));
    return { fovX, fovY };
  }
  const fovX = 68;
  const fovY = Math.max(44, Math.min(62, fovX / aspect));
  return { fovX, fovY };
}

export function projectSpherical(
  targetYaw: number,
  targetPitch: number,
  dist: number,
  view: OrientationState,
  width: number,
  height: number,
  bobOffsetPx = 0,
): ProjectedPoint {
  const { fovX, fovY } = getCameraFov(width, height);
  const dyaw = normalizeAngleDelta(targetYaw - view.yaw);
  const dpitch = targetPitch - view.pitch;

  const nx = dyaw / (fovX * 0.5);
  const ny = -dpitch / (fovY * 0.5);

  const cx = width * 0.5;
  const cy = height * CROSSHAIR_Y_RATIO;

  const x = cx + nx * (width * 0.5);
  const y = cy + ny * (height * 0.5) + bobOffsetPx;
  const scale = Math.max(0.6, Math.min(1.55, 2.5 / Math.max(1.25, dist)));
  const visible =
    Math.abs(dyaw) < fovX * 0.62 &&
    Math.abs(dpitch) < fovY * 0.62 &&
    x > -70 &&
    x < width + 70 &&
    y > -70 &&
    y < height + 70;
  const angleRad = Math.atan2(ny, nx);

  return { x, y, scale, visible, angleRad };
}

export function drawVirtualParkBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  view: OrientationState,
  timeSec: number,
): void {
  const horizonY = h * 0.56 + (view.pitch / 55) * (h * 0.34);

  const sky = ctx.createLinearGradient(0, 0, 0, Math.max(100, horizonY));
  sky.addColorStop(0, '#1D8CFF');
  sky.addColorStop(0.55, '#59C6FF');
  sky.addColorStop(1, '#BCEBFF');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  const yawOffset = (view.yaw / 360) * w * 3.2;
  for (let i = 0; i < 6; i++) {
    const cx =
      (((i * 280 - yawOffset + timeSec * 10) % (w + 300)) + (w + 300)) % (w + 300) - 150;
    const cy = horizonY * (0.22 + (i % 3) * 0.18);
    drawCloud(ctx, cx, cy, 0.72 + (i % 2) * 0.25);
  }

  const hillColors = ['#5AE068', '#33C759', '#1FB24E'];
  hillColors.forEach((col, layer) => {
    const parallax = 0.5 + layer * 0.35;
    const shift = (view.yaw / 360) * w * 2.4 * parallax;
    ctx.fillStyle = col;
    ctx.strokeStyle = '#146B33';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-20, h);
    const hillW = 190 + layer * 45;
    for (let x = -hillW; x <= w + hillW * 2; x += hillW) {
      const px = x - (((shift % hillW) + hillW) % hillW);
      const peakH = 65 + layer * 24 + Math.sin(x * 0.02 + layer) * 16;
      ctx.quadraticCurveTo(
        px + hillW * 0.5,
        horizonY - peakH + layer * 26,
        px + hillW,
        horizonY + layer * 26,
      );
    }
    ctx.lineTo(w + 40, h);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  });

  const ground = ctx.createLinearGradient(0, horizonY + 20, 0, h);
  ground.addColorStop(0, '#4EE374');
  ground.addColorStop(1, '#1BA64B');
  ctx.fillStyle = ground;
  ctx.fillRect(0, horizonY + 34, w, h - horizonY);

  for (let i = 0; i < 3; i++) {
    const px =
      (((i * 420 - yawOffset * 1.15) % (w + 360)) + (w + 360)) % (w + 360) - 180;
    drawWarpPipe(ctx, px, horizonY + 52, 42, 62);
  }
}

function drawCloud(ctx: CanvasRenderingContext2D, x: number, y: number, s: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.fillStyle = '#FFFFFF';
  ctx.strokeStyle = '#1B254B';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(-28, 6, 20, Math.PI * 0.5, Math.PI * 1.5);
  ctx.arc(-6, -10, 26, Math.PI, Math.PI * 2);
  ctx.arc(24, 4, 22, Math.PI * 1.5, Math.PI * 0.5);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#1B254B';
  ctx.beginPath();
  ctx.ellipse(-8, 2, 3.2, 6, 0, 0, Math.PI * 2);
  ctx.ellipse(8, 2, 3.2, 6, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawWarpPipe(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  ctx.save();
  ctx.strokeStyle = '#1B254B';
  ctx.lineWidth = 3;
  ctx.fillStyle = '#2BD968';
  ctx.fillRect(x - w * 0.42, y - h + 16, w * 0.84, h - 16);
  ctx.strokeRect(x - w * 0.42, y - h + 16, w * 0.84, h - 16);
  ctx.fillStyle = '#7BFF9E';
  ctx.fillRect(x - w * 0.3, y - h + 18, w * 0.14, h - 20);
  ctx.fillStyle = '#2BD968';
  ctx.fillRect(x - w * 0.54, y - h, w * 1.08, 18);
  ctx.strokeRect(x - w * 0.54, y - h, w * 1.08, 18);
  ctx.restore();
}

export function drawTargetLockRing(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: string,
  label: string,
  timeSec: number,
): void {
  const pulse = 1 + Math.sin(timeSec * 12) * 0.07;
  const r = radius * pulse;

  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = color;
  ctx.lineWidth = 3.5;
  ctx.setLineDash([10, 7]);
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.font = '900 12px "Noto Sans TC", sans-serif';
  const tw = Math.max(66, ctx.measureText(label).width + 18);
  roundRectPath(ctx, -tw / 2, r + 8, tw, 22, 11);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = '#1B254B';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = '#1B254B';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 0, r + 19);
  ctx.restore();
}

export function drawQuestionBlock(
  ctx: CanvasRenderingContext2D,
  block: ArQuestionBlock,
  proj: ProjectedPoint,
  _timeSec: number,
): void {
  const size = 62 * proj.scale;
  const x = proj.x;
  const y = proj.y;

  ctx.save();
  ctx.translate(x, y);

  const glow = ctx.createRadialGradient(0, 0, size * 0.2, 0, 0, size * 1.05);
  glow.addColorStop(0, 'rgba(255, 224, 66, 0.65)');
  glow.addColorStop(1, 'rgba(255, 224, 66, 0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(0, 0, size * 1.05, 0, Math.PI * 2);
  ctx.fill();

  roundRectPath(ctx, -size / 2, -size / 2 + 5, size, size, 12 * proj.scale);
  ctx.fillStyle = '#C97B00';
  ctx.fill();

  roundRectPath(ctx, -size / 2, -size / 2, size, size, 12 * proj.scale);
  const grad = ctx.createLinearGradient(-size / 2, -size / 2, size / 2, size / 2);
  grad.addColorStop(0, '#FFE84D');
  grad.addColorStop(1, '#FFA800');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.lineWidth = Math.max(2.5, 3.5 * proj.scale);
  ctx.strokeStyle = '#1B254B';
  ctx.stroke();

  const boltOffset = size * 0.34;
  ctx.fillStyle = '#9C5700';
  for (const bx of [-boltOffset, boltOffset]) {
    for (const by of [-boltOffset, boltOffset]) {
      ctx.beginPath();
      ctx.arc(bx, by, 3 * proj.scale, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.font = `900 ${Math.round(size * 0.62)}px "Fredoka", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 4 * proj.scale;
  ctx.strokeStyle = '#1B254B';
  ctx.strokeText('?', 0, 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText('?', 0, 2);

  const spec = POWERUPS[block.powerUp];
  ctx.font = `800 ${Math.max(11, Math.round(12 * proj.scale))}px "Noto Sans TC", sans-serif`;
  const tag = `${spec.emoji} 點擊或射擊`;
  const pillW = Math.max(96, ctx.measureText(tag).width + 18);
  ctx.fillStyle = 'rgba(27, 37, 75, 0.88)';
  roundRectPath(ctx, -pillW / 2, size * 0.62, pillW, 22 * proj.scale, 11 * proj.scale);
  ctx.fill();
  ctx.fillStyle = '#FFFBF0';
  ctx.fillText(tag, 0, size * 0.62 + 11 * proj.scale);

  ctx.restore();
}

export function drawDrone(
  ctx: CanvasRenderingContext2D,
  drone: ArDrone,
  proj: ProjectedPoint,
  timeSec: number,
): void {
  const r = (drone.kind === 'boss' ? 58 : drone.kind === 'spiny' ? 37 : 34) * proj.scale;
  const x = proj.x;
  const y = proj.y;

  ctx.save();
  ctx.translate(x, y);

  const bladeW = Math.max(10, Math.abs(Math.cos(timeSec * 22 + drone.bobPhase)) * r * 1.45);
  ctx.fillStyle = '#FFD400';
  ctx.strokeStyle = '#1B254B';
  ctx.lineWidth = 2.5;
  ctx.fillRect(-3, -r - 12 * proj.scale, 6, 14 * proj.scale);
  ctx.beginPath();
  ctx.ellipse(0, -r - 12 * proj.scale, bladeW, 5 * proj.scale, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  if (drone.kind === 'boss') {
    ctx.fillStyle = drone.hitFlash > 0 ? '#FFFFFF' : '#26B857';
    ctx.strokeStyle = '#1B254B';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.ellipse(0, 4, r * 1.15, r * 0.85, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#FFD400';
    roundRectPath(ctx, -r * 0.72, -r * 0.92, r * 1.44, r * 0.34, 10);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.ellipse(-r * 0.3, -4, r * 0.22, r * 0.25, 0, 0, Math.PI * 2);
    ctx.ellipse(r * 0.3, -4, r * 0.22, r * 0.25, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#1B254B';
    ctx.beginPath();
    ctx.arc(-r * 0.26, -2, r * 0.09, 0, Math.PI * 2);
    ctx.arc(r * 0.26, -2, r * 0.09, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#FF3B30';
    ctx.lineWidth = 5 * proj.scale;
    ctx.beginPath();
    ctx.moveTo(-r * 0.55, -r * 0.28);
    ctx.lineTo(-r * 0.1, -r * 0.14);
    ctx.moveTo(r * 0.55, -r * 0.28);
    ctx.lineTo(r * 0.1, -r * 0.14);
    ctx.stroke();

    ctx.fillStyle = '#2CA6FF';
    ctx.strokeStyle = '#1B254B';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(0, r * 0.34, r * 0.22, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else {
    const mainColor =
      drone.hitFlash > 0
        ? '#FFFFFF'
        : drone.kind === 'spiny'
          ? '#A855F7'
          : '#FF3B30';
    ctx.fillStyle = mainColor;
    ctx.strokeStyle = '#1B254B';
    ctx.lineWidth = Math.max(2.5, 3.5 * proj.scale);
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.beginPath();
    ctx.ellipse(-r * 0.36, -r * 0.36, r * 0.26, r * 0.15, -0.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#FFFBF0';
    ctx.beginPath();
    ctx.ellipse(0, 2, r * 0.64, r * 0.42, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#1B254B';
    ctx.beginPath();
    ctx.arc(-r * 0.22, 1, r * 0.12, 0, Math.PI * 2);
    ctx.arc(r * 0.22, 1, r * 0.12, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#FF9EBB';
    ctx.beginPath();
    ctx.arc(-r * 0.42, 8 * proj.scale, r * 0.11, 0, Math.PI * 2);
    ctx.arc(r * 0.42, 8 * proj.scale, r * 0.11, 0, Math.PI * 2);
    ctx.fill();
  }

  const barW = r * 1.9;
  const barH = 9 * proj.scale;
  const ratio = Math.max(0, drone.hp / drone.maxHp);
  roundRectPath(ctx, -barW / 2, -r - 28 * proj.scale, barW, barH, 5);
  ctx.fillStyle = '#1B254B';
  ctx.fill();
  if (ratio > 0) {
    roundRectPath(
      ctx,
      -barW / 2 + 2,
      -r - 28 * proj.scale + 2,
      (barW - 4) * ratio,
      barH - 4,
      4,
    );
    ctx.fillStyle = drone.kind === 'boss' ? '#FFD400' : '#38BDF8';
    ctx.fill();
  }

  ctx.restore();
}

export function drawBotPuppet(
  ctx: CanvasRenderingContext2D,
  bot: PlayerState,
  puppet: ArBotPuppet,
  proj: ProjectedPoint,
  isTeammate: boolean,
): void {
  const r = 40 * proj.scale;
  const x = proj.x;
  const y = proj.y;
  const now = Date.now();
  const isSoaked = bot.soakedUntil > now;

  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha = isSoaked ? 0.45 : 1;

  ctx.fillStyle = puppet.hitFlash > 0 ? '#FFFFFF' : bot.outfit.hex;
  ctx.strokeStyle = isTeammate ? '#2BD968' : '#1B254B';
  ctx.lineWidth = Math.max(3, 4 * proj.scale);
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#FFFBF0';
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.68, 0, Math.PI * 2);
  ctx.fill();

  ctx.font = `${Math.round(r * 0.9)}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(isSoaked ? '🐥' : bot.avatar, 0, 2);

  const label = isSoaked
    ? `${bot.name}（擦乾中）`
    : isTeammate
      ? `🛡️ 隊友 ${bot.name}`
      : `${bot.name} ${'❤️'.repeat(Math.max(0, bot.hearts))}`;
  ctx.font = `700 ${Math.max(11, Math.round(13 * proj.scale))}px "Noto Sans TC", sans-serif`;
  const textW = Math.max(96, ctx.measureText(label).width + 20);
  roundRectPath(ctx, -textW / 2, -r - 30 * proj.scale, textW, 24 * proj.scale, 12);
  ctx.fillStyle = isTeammate ? '#15803D' : '#1B254B';
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(label, 0, -r - 18 * proj.scale);

  ctx.restore();
}

export function drawRealPersonTarget(
  ctx: CanvasRenderingContext2D,
  target: DetectedRealTarget,
  w: number,
  h: number,
): void {
  const x = target.x * w;
  const y = target.y * h;
  const bw = target.w * w;
  const bh = target.h * h;
  const now = Date.now();
  const isSoaked = target.player.soakedUntil > now;
  const color = target.isTeammate ? '#2BD968' : isSoaked ? '#94A3B8' : '#FFD400';

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 4;
  const corner = Math.min(26, bw * 0.25, bh * 0.25);

  const corners: [number, number, number, number][] = [
    [x, y, 1, 1],
    [x + bw, y, -1, 1],
    [x, y + bh, 1, -1],
    [x + bw, y + bh, -1, -1],
  ];
  for (const [cx, cy, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx, cy + dy * corner);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx + dx * corner, cy);
    ctx.stroke();
  }

  const label = target.isTeammate
    ? `🛡️ 隊友 ${target.player.name}`
    : isSoaked
      ? `🐥 ${target.player.name} 落湯雞`
      : `${target.player.avatar} ${target.player.name} ${'❤️'.repeat(Math.max(0, target.player.hearts))}`;

  ctx.font = '700 13px "Noto Sans TC", sans-serif';
  const tw = Math.max(110, ctx.measureText(label).width + 22);
  const px = Math.max(8, Math.min(w - tw - 8, x + bw / 2 - tw / 2));
  const py = Math.max(58, y - 34);

  roundRectPath(ctx, px, py, tw, 26, 13);
  ctx.fillStyle = target.isTeammate ? 'rgba(21,128,61,0.92)' : 'rgba(27,37,75,0.9)';
  ctx.fill();
  ctx.strokeStyle = target.player.outfit.hex;
  ctx.lineWidth = 2.5;
  ctx.stroke();

  ctx.fillStyle = '#FFFBF0';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, px + tw / 2, py + 13);
  ctx.restore();
}

export function drawIncomingBalloon(
  ctx: CanvasRenderingContext2D,
  b: IncomingBalloon,
  proj: ProjectedPoint,
  timeSec = 0,
): void {
  const r = (14 + b.progress * 38) * proj.scale;
  ctx.save();
  ctx.translate(proj.x, proj.y);

  // Pulsing warning ring when approaching player's face!
  if (b.progress > 0.4) {
    const warnPulse = 1 + Math.sin(timeSec * 24) * 0.14;
    ctx.strokeStyle = b.progress > 0.72 ? '#FF3B30' : '#FFD400';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(0, 0, (r + 10) * warnPulse, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.fillStyle = b.color;
  ctx.strokeStyle = '#1B254B';
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.beginPath();
  ctx.ellipse(-r * 0.3, -r * 0.3, r * 0.25, r * 0.14, -0.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export function drawLensDroplets(
  ctx: CanvasRenderingContext2D,
  droplets: LensDroplet[],
): void {
  for (const d of droplets) {
    const alpha = Math.min(1, (d.life / d.maxLife) * 1.45);
    ctx.save();
    ctx.globalAlpha = alpha;

    // Translucent water drip trail running down the phone screen
    if (d.trailLen > 4) {
      const grad = ctx.createLinearGradient(d.x, d.y - d.trailLen, d.x, d.y);
      grad.addColorStop(0, 'rgba(125, 249, 255, 0)');
      grad.addColorStop(1, 'rgba(56, 189, 248, 0.52)');
      ctx.strokeStyle = grad;
      ctx.lineWidth = d.r * 0.72;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(d.x, d.y - d.trailLen);
      ctx.lineTo(d.x, d.y);
      ctx.stroke();
    }

    // Glossy cartoon water splat droplet on camera lens
    const dropGrad = ctx.createRadialGradient(
      d.x - d.r * 0.28,
      d.y - d.r * 0.28,
      d.r * 0.12,
      d.x,
      d.y,
      d.r,
    );
    dropGrad.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
    dropGrad.addColorStop(0.45, d.tint);
    dropGrad.addColorStop(1, 'rgba(14, 116, 214, 0.78)');

    ctx.fillStyle = dropGrad;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(d.x, d.y, d.r, d.r * 1.15, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Specular shine spot
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.beginPath();
    ctx.ellipse(d.x - d.r * 0.32, d.y - d.r * 0.34, d.r * 0.28, d.r * 0.16, -0.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }
}

export function drawOffscreenRadarArrow(
  ctx: CanvasRenderingContext2D,
  angleRad: number,
  color: string,
  emoji: string,
  w: number,
  h: number,
): void {
  const cx = w * 0.5;
  const cy = h * CROSSHAIR_Y_RATIO;
  const rawX = cx + Math.cos(angleRad) * (w * 0.43);
  const rawY = cy + Math.sin(angleRad) * (h * 0.34);

  // Clamp cleanly inside safe HUD viewport margins
  const x = Math.max(36, Math.min(w - 36, rawX));
  const y = Math.max(122, Math.min(h - 154, rawY));

  ctx.save();
  ctx.translate(x, y);

  ctx.fillStyle = color;
  ctx.strokeStyle = '#1B254B';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(0, 0, 19, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.font = '15px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(emoji, 0, 1);

  ctx.rotate(angleRad);
  ctx.fillStyle = '#FFD400';
  ctx.beginPath();
  ctx.moveTo(28, 0);
  ctx.lineTo(19, -7);
  ctx.lineTo(19, 7);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.restore();
}

export function drawWaterBlaster(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  blasterId: BlasterId,
  recoil: number,
  rainbowActive: boolean,
  timeSec: number,
): void {
  const spec = BLASTERS[blasterId];
  const bx = w * 0.5 + Math.sin(timeSec * 3.2) * 3;
  const by = h - 122 + recoil * 18;

  ctx.save();
  ctx.translate(bx, by);

  const mainFill = rainbowActive
    ? `hsl(${(timeSec * 280) % 360}, 95%, 58%)`
    : spec.color;

  ctx.strokeStyle = '#1B254B';
  ctx.lineWidth = 4;

  ctx.fillStyle = 'rgba(115, 224, 255, 0.88)';
  ctx.beginPath();
  ctx.ellipse(0, -68, 28, 22, 0, Math.PI, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  if (blasterId === 'pipe-cannon') {
    ctx.fillStyle = mainFill;
    roundRectPath(ctx, -38, -92, 76, 86, 16);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = spec.accent;
    roundRectPath(ctx, -46, -104, 92, 22, 10);
    ctx.fill();
    ctx.stroke();
  } else if (blasterId === 'bubble-rapid') {
    ctx.fillStyle = mainFill;
    roundRectPath(ctx, -34, -84, 68, 80, 22);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = spec.accent;
    ctx.beginPath();
    ctx.arc(-16, -92, 13, 0, Math.PI * 2);
    ctx.arc(16, -92, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else {
    ctx.fillStyle = mainFill;
    roundRectPath(ctx, -32, -88, 64, 86, 20);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = spec.accent;
    roundRectPath(ctx, -18, -104, 36, 20, 9);
    ctx.fill();
    ctx.stroke();
  }

  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  roundRectPath(ctx, -20, -76, 10, 44, 5);
  ctx.fill();

  ctx.restore();
}

export function drawWaterStream(
  ctx: CanvasRenderingContext2D,
  stream: WaterStream,
  w: number,
  h: number,
  timeSec: number,
): void {
  const t = 1 - stream.life / stream.maxLife;
  const startX = w * 0.5;
  const startY = h - 208;
  const ctrlX = (startX + stream.targetX) * 0.5 + Math.sin(timeSec * 30 + t * 8) * 14;
  const ctrlY = Math.min(startY, stream.targetY) - 42;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.globalAlpha = Math.max(0, 1 - t * 0.85);

  const strokeCol = stream.rainbow
    ? `hsl(${(timeSec * 360 + t * 180) % 360}, 95%, 60%)`
    : stream.color;

  ctx.strokeStyle = strokeCol;
  ctx.lineWidth = stream.thick * (1 - t * 0.45);
  ctx.beginPath();
  ctx.moveTo(startX, startY);
  ctx.quadraticCurveTo(ctrlX, ctrlY, stream.targetX, stream.targetY);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.lineWidth = Math.max(2, stream.thick * 0.36 * (1 - t * 0.5));
  ctx.beginPath();
  ctx.moveTo(startX, startY);
  ctx.quadraticCurveTo(ctrlX, ctrlY, stream.targetX, stream.targetY);
  ctx.stroke();

  ctx.restore();
}

export function drawCrosshair(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  locked: 'none' | 'enemy' | 'teammate' | 'block',
  timeSec: number,
): void {
  const cx = w * 0.5;
  const cy = h * CROSSHAIR_Y_RATIO;
  const pulse = locked !== 'none' ? 1 + Math.sin(timeSec * 14) * 0.08 : 1;
  const r = 30 * pulse;

  const col =
    locked === 'enemy'
      ? '#FF3B30'
      : locked === 'teammate'
        ? '#2BD968'
        : locked === 'block'
          ? '#FFD400'
          : '#FFFFFF';

  ctx.save();
  ctx.translate(cx, cy);

  ctx.strokeStyle = '#1B254B';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = col;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.stroke();

  for (let i = 0; i < 4; i++) {
    ctx.rotate(Math.PI / 2);
    ctx.beginPath();
    ctx.moveTo(r + 4, 0);
    ctx.lineTo(r + 13, 0);
    ctx.stroke();
  }

  ctx.fillStyle = col;
  ctx.beginPath();
  ctx.arc(0, 0, 4.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}
