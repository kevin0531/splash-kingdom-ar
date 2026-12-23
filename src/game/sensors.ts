export interface OrientationState {
  /** Horizontal heading in degrees (-180..180 relative to initial center) */
  yaw: number;
  /** Vertical tilt in degrees (-60..60, 0 = holding phone upright) */
  pitch: number;
  /** Whether hardware gyroscope events have arrived */
  hasGyro: boolean;
}

type OrientationWithPerm = typeof DeviceOrientationEvent & {
  requestPermission?: () => Promise<'granted' | 'denied'>;
};

type MotionWithPerm = typeof DeviceMotionEvent & {
  requestPermission?: () => Promise<'granted' | 'denied'>;
};

export function normalizeAngleDelta(deg: number): number {
  let d = ((deg + 180) % 360 + 360) % 360 - 180;
  if (d < -180) d += 360;
  return d;
}

export async function requestMotionPermissions(): Promise<'granted' | 'denied' | 'unsupported'> {
  if (typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') {
    return 'unsupported';
  }
  const doe = DeviceOrientationEvent as OrientationWithPerm;
  const dme =
    typeof DeviceMotionEvent !== 'undefined' ? (DeviceMotionEvent as MotionWithPerm) : undefined;

  try {
    if (typeof doe.requestPermission === 'function') {
      const res = await doe.requestPermission();
      if (dme && typeof dme.requestPermission === 'function') {
        await dme.requestPermission().catch(() => undefined);
      }
      return res;
    }
    return 'granted';
  } catch {
    return 'denied';
  }
}

export class ArSensorController {
  private baseAlpha: number | null = null;
  private gyroYaw = 0;
  private gyroPitch = 0;
  private dragYaw = 0;
  private dragPitch = 0;
  private hasGyro = false;
  private lastShakeAt = 0;
  private onShake?: () => void;

  private boundOrientation: (e: DeviceOrientationEvent) => void;
  private boundMotion: (e: DeviceMotionEvent) => void;

  constructor(onShake?: () => void) {
    this.onShake = onShake;
    this.boundOrientation = this.handleOrientation.bind(this);
    this.boundMotion = this.handleMotion.bind(this);
  }

  public start(): void {
    window.addEventListener('deviceorientation', this.boundOrientation, true);
    window.addEventListener('devicemotion', this.boundMotion, true);
  }

  public stop(): void {
    window.removeEventListener('deviceorientation', this.boundOrientation, true);
    window.removeEventListener('devicemotion', this.boundMotion, true);
  }

  public recenter(): void {
    this.baseAlpha = null;
    this.dragYaw = 0;
    this.dragPitch = 0;
  }

  public applyDragDelta(dxPx: number, dyPx: number): void {
    this.dragYaw = normalizeAngleDelta(this.dragYaw - dxPx * 0.24);
    this.dragPitch = Math.max(-55, Math.min(55, this.dragPitch + dyPx * 0.18));
  }

  public getState(): OrientationState {
    return {
      yaw: normalizeAngleDelta(this.gyroYaw + this.dragYaw),
      pitch: Math.max(-60, Math.min(60, this.gyroPitch + this.dragPitch)),
      hasGyro: this.hasGyro,
    };
  }

  private handleOrientation(e: DeviceOrientationEvent): void {
    if (e.alpha === null || e.beta === null) return;
    this.hasGyro = true;
    if (this.baseAlpha === null) {
      this.baseAlpha = e.alpha;
    }
    // Turning phone right decreases compass alpha; invert so turning right increases yaw
    const rawYaw = normalizeAngleDelta(-(e.alpha - this.baseAlpha));
    // Holding phone upright puts beta around 80-90 deg
    const rawPitch = Math.max(-55, Math.min(55, (e.beta ?? 85) - 85));

    // Smooth low-pass filter to reduce jitter
    const deltaYaw = normalizeAngleDelta(rawYaw - this.gyroYaw);
    this.gyroYaw = normalizeAngleDelta(this.gyroYaw + deltaYaw * 0.35);
    this.gyroPitch = this.gyroPitch + (rawPitch - this.gyroPitch) * 0.35;
  }

  private handleMotion(e: DeviceMotionEvent): void {
    const acc = e.accelerationIncludingGravity;
    if (!acc) return;
    const mag = Math.hypot(acc.x || 0, acc.y || 0, acc.z || 0);
    const now = Date.now();
    if (mag > 22 && now - this.lastShakeAt > 700) {
      this.lastShakeAt = now;
      this.onShake?.();
    }
  }
}
