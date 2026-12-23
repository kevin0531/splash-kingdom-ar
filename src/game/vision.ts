import { OutfitColor, PRESET_OUTFITS, PlayerState } from '../../shared/protocol';

export interface DetectedRealTarget {
  player: PlayerState;
  /** Normalized 0..1 coordinates in the displayed video/canvas viewport */
  x: number;
  y: number;
  w: number;
  h: number;
  confidence: number;
  isTeammate: boolean;
  source: 'ai-person' | 'color-blob';
}

export type VisionStatus = 'idle' | 'loading' | 'ai-ready' | 'color-fallback';

interface CocoPrediction {
  bbox: [number, number, number, number];
  class: string;
  score: number;
}

interface CocoModel {
  detect: (
    img: HTMLCanvasElement | HTMLVideoElement,
    maxNumBoxes?: number,
    minScore?: number,
  ) => Promise<CocoPrediction[]>;
}

export function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h = Math.round(h * 60);
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : Math.round((d / max) * 100);
  const v = Math.round(max * 100);
  return { h, s, v };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

export function outfitColorDistance(
  a: { h: number; s: number; v: number },
  b: { h: number; s: number; v: number },
): number {
  const aNeutral = a.s < 20 || a.v < 24;
  const bNeutral = b.s < 20 || b.v < 24;
  if (aNeutral || bNeutral) {
    // Compare lightness + saturation for white/gray/black shirts
    const ds = Math.abs(a.s - b.s);
    const dv = Math.abs(a.v - b.v);
    return ds * 0.75 + dv * 1.1;
  }
  const rawHueDiff = Math.abs(a.h - b.h);
  const hueDiff = Math.min(rawHueDiff, 360 - rawHueDiff);
  const ds = Math.abs(a.s - b.s);
  const dv = Math.abs(a.v - b.v);
  return hueDiff * 1.35 + ds * 0.35 + dv * 0.25;
}

export function findClosestPresetLabel(hsv: { h: number; s: number; v: number }): string {
  let best = PRESET_OUTFITS[0];
  let bestDist = Infinity;
  for (const preset of PRESET_OUTFITS) {
    const d = outfitColorDistance(hsv, preset);
    if (d < bestDist) {
      bestDist = d;
      best = preset;
    }
  }
  return `自訂（近似${best.label}）`;
}

let sampleScratchCanvas: HTMLCanvasElement | null = null;
let sampleScratchCtx: CanvasRenderingContext2D | null = null;

/**
 * Sample the center patch of a live camera video element to scan a player's shirt color.
 */
export function sampleCenterOutfitColor(video: HTMLVideoElement): OutfitColor | null {
  if (!video.videoWidth || !video.videoHeight) return null;
  if (!sampleScratchCanvas) {
    sampleScratchCanvas = document.createElement('canvas');
    sampleScratchCanvas.width = 64;
    sampleScratchCanvas.height = 64;
    sampleScratchCtx = sampleScratchCanvas.getContext('2d', { willReadFrequently: true });
  }
  const ctx = sampleScratchCtx;
  if (!ctx) return null;

  const size = Math.min(video.videoWidth, video.videoHeight) * 0.24;
  const sx = (video.videoWidth - size) / 2;
  const sy = (video.videoHeight - size) / 2;
  ctx.drawImage(video, sx, sy, size, size, 0, 0, 64, 64);

  const img = ctx.getImageData(0, 0, 64, 64).data;
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;
  for (let i = 0; i < img.length; i += 16) {
    rSum += img[i];
    gSum += img[i + 1];
    bSum += img[i + 2];
    count++;
  }
  if (count === 0) return null;
  const r = Math.round(rSum / count);
  const g = Math.round(gSum / count);
  const b = Math.round(bSum / count);
  const hsv = rgbToHsv(r, g, b);
  return {
    id: `scan-${Date.now()}`,
    label: findClosestPresetLabel(hsv),
    hex: rgbToHex(r, g, b),
    ...hsv,
  };
}

export class VisionEngine {
  private model: CocoModel | null = null;
  private status: VisionStatus = 'idle';
  private offscreen: HTMLCanvasElement;
  private offCtx: CanvasRenderingContext2D | null;
  private busy = false;
  private lastTargets: DetectedRealTarget[] = [];

  constructor() {
    this.offscreen = document.createElement('canvas');
    this.offscreen.width = 256;
    this.offscreen.height = 192;
    this.offCtx = this.offscreen.getContext('2d', { willReadFrequently: true });
  }

  public getStatus(): VisionStatus {
    return this.status;
  }

  public getLastTargets(): DetectedRealTarget[] {
    return this.lastTargets;
  }

  public async loadAiModel(): Promise<VisionStatus> {
    if (this.model) return 'ai-ready';
    if (this.status === 'loading') return 'loading';
    this.status = 'loading';
    try {
      const tf = await import('@tensorflow/tfjs');
      await tf.ready();
      const cocoSsd = await import('@tensorflow-models/coco-ssd');
      this.model = (await cocoSsd.load({ base: 'lite_mobilenet_v2' })) as unknown as CocoModel;
      this.status = 'ai-ready';
      return 'ai-ready';
    } catch {
      this.status = 'color-fallback';
      return 'color-fallback';
    }
  }

  /**
   * Run non-blocking detection pass on current camera video frame.
   * Mirrors the exact CSS `object-fit: cover` crop so bounding boxes align 1:1 on portrait phones.
   */
  public async detectFrame(
    video: HTMLVideoElement | null,
    otherPlayers: PlayerState[],
    myTeam: string,
    displayW = 0,
    displayH = 0,
  ): Promise<DetectedRealTarget[]> {
    if (!video || video.readyState < 2 || !video.videoWidth || !this.offCtx || this.busy) {
      return this.lastTargets;
    }
    const realCandidates = otherPlayers.filter((p) => !p.isBot);
    if (realCandidates.length === 0) {
      this.lastTargets = [];
      return [];
    }

    this.busy = true;
    try {
      const w = this.offscreen.width;
      const h = this.offscreen.height;
      const vw = video.videoWidth;
      const vh = video.videoHeight;

      // Compute exact object-fit: cover crop rectangle
      let sx = 0;
      let sy = 0;
      let sw = vw;
      let sh = vh;
      if (displayW > 0 && displayH > 0) {
        const videoAspect = vw / vh;
        const viewAspect = displayW / displayH;
        if (videoAspect > viewAspect) {
          sw = vh * viewAspect;
          sx = (vw - sw) * 0.5;
        } else if (videoAspect < viewAspect) {
          sh = vw / viewAspect;
          sy = (vh - sh) * 0.5;
        }
      }

      this.offCtx.drawImage(video, sx, sy, sw, sh, 0, 0, w, h);

      if (this.model) {
        const predictions = await this.model.detect(this.offscreen, 6, 0.42);
        const persons = predictions.filter((p) => p.class === 'person');
        const results: DetectedRealTarget[] = [];

        for (const p of persons) {
          const [bx, by, bw, bh] = p.bbox;
          // Sample upper torso region for shirt color matching
          const tx = Math.max(0, Math.floor(bx + bw * 0.25));
          const ty = Math.max(0, Math.floor(by + bh * 0.2));
          const tw = Math.max(4, Math.min(w - tx, Math.floor(bw * 0.5)));
          const th = Math.max(4, Math.min(h - ty, Math.floor(bh * 0.38)));

          const torsoHsv = this.averageHsvInRect(tx, ty, tw, th);
          if (!torsoHsv) continue;

          let bestPlayer: PlayerState | null = null;
          let bestDist = Infinity;
          for (const candidate of realCandidates) {
            const dist = outfitColorDistance(torsoHsv, candidate.outfit);
            if (dist < bestDist) {
              bestDist = dist;
              bestPlayer = candidate;
            }
          }

          // Match threshold generous enough for indoor lighting variance
          if (bestPlayer && bestDist < 82) {
            results.push({
              player: bestPlayer,
              x: bx / w,
              y: by / h,
              w: bw / w,
              h: bh / h,
              confidence: p.score,
              isTeammate: myTeam !== 'none' && bestPlayer.team === myTeam,
              source: 'ai-person',
            });
          }
        }

        this.lastTargets = results;
        return results;
      }

      // Lightweight HSV Color-Blob fallback when AI model is loading or offline
      const blobs = this.detectColorBlobs(realCandidates, myTeam);
      this.lastTargets = blobs;
      return blobs;
    } catch {
      return this.lastTargets;
    } finally {
      this.busy = false;
    }
  }

  private averageHsvInRect(
    x: number,
    y: number,
    w: number,
    h: number,
  ): { h: number; s: number; v: number } | null {
    if (!this.offCtx || w <= 0 || h <= 0) return null;
    const data = this.offCtx.getImageData(x, y, w, h).data;
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (let i = 0; i < data.length; i += 16) {
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      n++;
    }
    if (n === 0) return null;
    return rgbToHsv(r / n, g / n, b / n);
  }

  private detectColorBlobs(candidates: PlayerState[], myTeam: string): DetectedRealTarget[] {
    if (!this.offCtx) return [];
    const w = this.offscreen.width;
    const h = this.offscreen.height;
    const data = this.offCtx.getImageData(0, 0, w, h).data;
    const results: DetectedRealTarget[] = [];

    for (const player of candidates) {
      let minX = w;
      let minY = h;
      let maxX = 0;
      let maxY = 0;
      let hits = 0;

      for (let py = 12; py < h - 12; py += 6) {
        for (let px = 12; px < w - 12; px += 6) {
          const idx = (py * w + px) * 4;
          const hsv = rgbToHsv(data[idx], data[idx + 1], data[idx + 2]);
          if (outfitColorDistance(hsv, player.outfit) < 42) {
            hits++;
            if (px < minX) minX = px;
            if (px > maxX) maxX = px;
            if (py < minY) minY = py;
            if (py > maxY) maxY = py;
          }
        }
      }

      if (hits >= 14 && maxX > minX + 12 && maxY > minY + 12) {
        results.push({
          player,
          x: minX / w,
          y: minY / h,
          w: (maxX - minX) / w,
          h: (maxY - minY) / h,
          confidence: Math.min(0.92, hits / 60),
          isTeammate: myTeam !== 'none' && player.team === myTeam,
          source: 'color-blob',
        });
      }
    }

    return results;
  }
}
