import type { BlasterId } from '../../shared/protocol';

class ArcadeAudioEngine {
  private ctx: AudioContext | null = null;
  private muted = false;

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(m: boolean): void {
    this.muted = m;
  }

  public unlock(): void {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctor) {
        this.ctx = new Ctor();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  private tone(
    freq: number,
    endFreq: number,
    duration: number,
    type: OscillatorType = 'triangle',
    gainPeak = 0.16,
    delay = 0,
  ): void {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx) return;

    const now = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + duration);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  public playWaterSquirt(blaster: BlasterId): void {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx) return;

    if (blaster === 'bubble-rapid') {
      this.tone(420, 920, 0.09, 'sine', 0.14);
      this.tone(680, 1180, 0.06, 'triangle', 0.08, 0.02);
      return;
    }

    if (blaster === 'pipe-cannon') {
      this.tone(240, 95, 0.2, 'sawtooth', 0.14);
      this.tone(520, 180, 0.16, 'sine', 0.16, 0.03);
      return;
    }

    // Classic hydro squirt: bubbly sweep + short noise splash
    this.tone(360, 740, 0.11, 'sine', 0.14);
    const bufferSize = Math.floor(this.ctx.sampleRate * 0.09);
    const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
    }
    const noise = this.ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1400, this.ctx.currentTime);
    filter.Q.setValueAtTime(2.5, this.ctx.currentTime);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.11, this.ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.09);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    noise.start();
  }

  public playCoin(): void {
    // Classic bright two-note coin pickup
    this.tone(987.77, 987.77, 0.08, 'square', 0.11, 0);
    this.tone(1318.51, 1318.51, 0.24, 'square', 0.11, 0.075);
  }

  public playSplashHit(big = false): void {
    this.tone(big ? 520 : 660, big ? 1140 : 990, 0.12, 'triangle', 0.16);
    this.tone(880, 1320, 0.1, 'sine', 0.12, 0.05);
  }

  public playBlockPowerUp(): void {
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5];
    notes.forEach((n, i) => {
      this.tone(n, n * 1.02, 0.09, 'square', 0.1, i * 0.055);
    });
  }

  public playBubblePop(): void {
    this.tone(360, 980, 0.07, 'sine', 0.16);
  }

  public playShieldBlock(): void {
    this.tone(300, 760, 0.16, 'sine', 0.18);
    this.tone(760, 520, 0.12, 'triangle', 0.12, 0.1);
  }

  public playSoaked(): void {
    // Playful cartoon downward slide (never scary or violent)
    this.tone(760, 260, 0.34, 'sine', 0.18, 0);
    this.tone(420, 190, 0.24, 'triangle', 0.12, 0.14);
  }

  public playGotHit(): void {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx) return;

    // Distinct wet water-balloon "SPLASH-BLOOP!" impact sound
    this.tone(320, 120, 0.19, 'sawtooth', 0.16, 0);
    this.tone(540, 210, 0.22, 'sine', 0.2, 0.03);

    const bufferSize = Math.floor(this.ctx.sampleRate * 0.18);
    const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / bufferSize, 1.4);
    }
    const noise = this.ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1800, this.ctx.currentTime);
    filter.frequency.exponentialRampToValueAtTime(320, this.ctx.currentTime + 0.18);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.24, this.ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.18);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    noise.start();
  }

  public playStarJingle(): void {
    const seq = [587.3, 587.3, 659.25, 783.99, 880, 1046.5, 1174.66];
    seq.forEach((n, i) => {
      this.tone(n, n, 0.08, 'square', 0.09, i * 0.065);
    });
  }

  public playVictory(): void {
    const seq = [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5];
    const times = [0, 0.1, 0.2, 0.32, 0.48, 0.6];
    seq.forEach((n, i) => {
      this.tone(n, n, i === seq.length - 1 ? 0.38 : 0.12, 'triangle', 0.15, times[i]);
    });
  }
}

export const arcadeAudio = new ArcadeAudioEngine();
