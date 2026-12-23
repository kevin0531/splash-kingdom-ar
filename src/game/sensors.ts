export interface OrientationState {
  /** Horizontal heading in degrees (-180..180 relative to calibrated center) */
  yaw: number;
  /** Vertical tilt in degrees (-65..65 relative to calibrated holding angle) */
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

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function normalizeAngleDelta(deg: number): number {
  let d = (((deg + 180) % 360) + 360) % 360 - 180;
  if (d < -180) d += 360;
  return d;
}

export function needsIosMotionPermission(): boolean {
  if (typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') {
    return false;
  }
  const doe = DeviceOrientationEvent as OrientationWithPerm;
  return typeof doe.requestPermission === 'function';
}

let activePermissionPromise: Promise<'granted' | 'denied' | 'unsupported'> | null = null;

export function getActiveMotionPermissionPromise(): Promise<'granted' | 'denied' | 'unsupported'> | null {
  return activePermissionPromise;
}

export async function requestMotionPermissions(): Promise<'granted' | 'denied' | 'unsupported'> {
  if (typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') {
    return 'unsupported';
  }
  const doe = DeviceOrientationEvent as OrientationWithPerm;
  const dme =
    typeof DeviceMotionEvent !== 'undefined' ? (DeviceMotionEvent as MotionWithPerm) : undefined;

  const task = (async (): Promise<'granted' | 'denied' | 'unsupported'> => {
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
  })();

  activePermissionPromise = task;
  return task;
}

/**
 * Gimbal-lock-free 3D orientation controller.
 * Computes the real rear-camera 3D forward vector F = Rz(alpha) * Rx(beta) * Ry(gamma) * (0, 0, -1),
 * smooths it in 3D Cartesian space (zero 0/360 wrap jumps and zero vertical gimbal-lock flip),
 * and calibrates BOTH yaw and ergonomic holding pitch on startup / recenter.
 */
export class ArSensorController {
  private baseYaw: number | null = null;
  private basePitch: number | null = null;
  private smoothVec: { x: number; y: number; z: number } | null = null;
  private lastWorldYaw = 0;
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

  /** Re-attach listeners cleanly after iOS requestPermission() resolves */
  public restart(): void {
    this.stop();
    this.recenter();
    this.start();
  }

  public recenter(): void {
    this.baseYaw = null;
    this.basePitch = null;
    this.dragYaw = 0;
    this.dragPitch = 0;
  }

  public applyDragDelta(dxPx: number, dyPx: number): void {
    this.dragYaw = normalizeAngleDelta(this.dragYaw - dxPx * 0.22);
    this.dragPitch = Math.max(-55, Math.min(55, this.dragPitch + dyPx * 0.18));
  }

  public getState(): OrientationState {
    return {
      yaw: normalizeAngleDelta(this.gyroYaw + this.dragYaw),
      pitch: Math.max(-65, Math.min(65, this.gyroPitch + this.dragPitch)),
      hasGyro: this.hasGyro,
    };
  }

  private handleOrientation(e: DeviceOrientationEvent): void {
    if (e.alpha === null || e.beta === null) return;
    const rawGamma = e.gamma ?? 0;
    if (!Number.isFinite(e.alpha) || !Number.isFinite(e.beta) || !Number.isFinite(rawGamma)) return;
    // Ignore synthetic all-zero dummy event emitted by some desktop browsers without a gyroscope
    if (e.alpha === 0 && e.beta === 0 && rawGamma === 0) return;

    this.hasGyro = true;

    const a = e.alpha * DEG2RAD;
    const b = e.beta * DEG2RAD;
    const g = rawGamma * DEG2RAD;

    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const cb = Math.cos(b);
    const sb = Math.sin(b);
    const cg = Math.cos(g);
    const sg = Math.sin(g);

    // Rear camera forward unit vector in world ENU frame: Rz(a) * Rx(b) * Ry(g) * (0, 0, -1)
    const fx = -(ca * sg + sa * sb * cg);
    const fy = -sa * sg + ca * sb * cg;
    const fz = -cb * cg;

    // Low-pass filter directly in 3D vector space to avoid Euler wrap & gimbal jumps
    if (!this.smoothVec) {
      this.smoothVec = { x: fx, y: fy, z: fz };
    } else {
      const alphaLerp = 0.42;
      const sx = this.smoothVec.x + (fx - this.smoothVec.x) * alphaLerp;
      const sy = this.smoothVec.y + (fy - this.smoothVec.y) * alphaLerp;
      const sz = this.smoothVec.z + (fz - this.smoothVec.z) * alphaLerp;
      const len = Math.hypot(sx, sy, sz) || 1;
      this.smoothVec = { x: sx / len, y: sy / len, z: sz / len };
    }

    const { x, y, z } = this.smoothVec;
    const horiz = Math.hypot(x, y);
    const worldPitch = Math.atan2(z, horiz) * RAD2DEG;
    // Preserve yaw cleanly if pointing nearly straight up/down
    const worldYaw = horiz > 0.12 ? Math.atan2(x, y) * RAD2DEG : this.lastWorldYaw;
    this.lastWorldYaw = worldYaw;

    // Calibrate starting forward direction & ergonomic holding tilt on first reading / recenter
    if (this.baseYaw === null || this.basePitch === null) {
      this.baseYaw = worldYaw;
      // Clamp calibrated pitch baseline to natural holding range (-40..+30 deg)
      this.basePitch = Math.max(-40, Math.min(30, worldPitch));
    }

    this.gyroYaw = normalizeAngleDelta(worldYaw - this.baseYaw);
    this.gyroPitch = Math.max(-65, Math.min(65, worldPitch - this.basePitch));
  }

  private handleMotion(e: DeviceMotionEvent): void {
    const acc = e.accelerationIncludingGravity;
    if (!acc) return;
    const mag = Math.hypot(acc.x || 0, acc.y || 0, acc.z || 0);
    const now = Date.now();
    if (mag > 23 && now - this.lastShakeAt > 750) {
      this.lastShakeAt = now;
      this.onShake?.();
    }
  }
}
