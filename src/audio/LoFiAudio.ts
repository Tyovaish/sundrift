import type { GameEvent } from '../core/types';

type SfxKind = NonNullable<GameEvent['sfx']>;

// Warm Rhodes chord voicings: Fmaj7 -> Em7 -> Dm9 -> Cmaj7
const CHORD_PROGRESSION: readonly (readonly number[])[] = [
  [174.61, 220.0, 261.63, 329.63], // Fmaj7 (F3 A3 C4 E4)
  [164.81, 246.94, 293.66, 392.0], // Em7   (E3 B3 D4 G4)
  [146.83, 220.0, 261.63, 329.63, 349.23], // Dm9 (D3 A3 C4 E4 F4)
  [130.81, 196.0, 246.94, 329.63], // Cmaj7 (C3 G3 B3 E4)
];

const CHORD_INTERVAL_MS = 3200;
const LASER_RATE_LIMIT_MS = 85;

export class LoFiAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private lfoOsc: OscillatorNode | null = null;
  private vinylSource: AudioBufferSourceNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private chordTimerId: number | null = null;
  private chordIndex = 0;
  private lastLaserMs = 0;
  private muted = false;
  private musicVol = 1;
  private sfxVol = 1;
  private vinylOn = true;
  private vinylNode: GainNode | null = null;

  constructor() {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('sundrift_audio_prefs_v1') : null;
      if (raw) {
        const p = JSON.parse(raw);
        if (typeof p.muted === 'boolean') this.muted = p.muted;
        if (typeof p.musicVol === 'number') this.musicVol = Math.max(0, Math.min(1, p.musicVol));
        if (typeof p.sfxVol === 'number') this.sfxVol = Math.max(0, Math.min(1, p.sfxVol));
        if (typeof p.vinylOn === 'boolean') this.vinylOn = p.vinylOn;
      }
    } catch {
      /* ignore */
    }
  }

  private savePrefs(): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(
          'sundrift_audio_prefs_v1',
          JSON.stringify({ muted: this.muted, musicVol: this.musicVol, sfxVol: this.sfxVol, vinylOn: this.vinylOn }),
        );
      }
    } catch {
      /* ignore */
    }
  }

  getMusicVolume(): number { return this.musicVol; }
  getSfxVolume(): number { return this.sfxVol; }
  isVinylOn(): boolean { return this.vinylOn; }

  setMusicVolume(v: number): void {
    this.musicVol = Math.max(0, Math.min(1, v));
    if (this.ctx && this.musicBus) this.musicBus.gain.setTargetAtTime(0.42 * this.musicVol, this.ctx.currentTime, 0.03);
    this.savePrefs();
  }

  setSfxVolume(v: number): void {
    this.sfxVol = Math.max(0, Math.min(1, v));
    if (this.ctx && this.sfxBus) this.sfxBus.gain.setTargetAtTime(0.75 * this.sfxVol, this.ctx.currentTime, 0.03);
    this.savePrefs();
  }

  setVinyl(on: boolean): void {
    this.vinylOn = on;
    if (this.ctx && this.vinylNode) this.vinylNode.gain.setTargetAtTime(on ? 0.24 : 0, this.ctx.currentTime, 0.05);
    this.savePrefs();
  }
  private disposed = false;

  unlock(): void {
    if (this.disposed) return;

    if (!this.ctx) {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;

      const ctx = new AudioCtor();
      this.ctx = ctx;
      this.buildGraph(ctx);
      this.startAmbientLoop();
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  private buildGraph(ctx: AudioContext): void {
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -16;
    compressor.knee.value = 18;
    compressor.ratio.value = 3;
    compressor.attack.value = 0.01;
    compressor.release.value = 0.2;
    compressor.connect(ctx.destination);

    const masterGain = ctx.createGain();
    masterGain.gain.value = this.muted ? 0 : 0.85;
    masterGain.connect(compressor);
    this.masterGain = masterGain;

    // Warm low-pass music bus (~900Hz) with slow shimmer LFO
    const musicFilter = ctx.createBiquadFilter();
    musicFilter.type = 'lowpass';
    musicFilter.frequency.value = 900;
    musicFilter.Q.value = 0.75;
    musicFilter.connect(masterGain);

    const musicBus = ctx.createGain();
    musicBus.gain.value = 0.42 * this.musicVol;
    musicBus.connect(musicFilter);
    this.musicBus = musicBus;

    const lfoOsc = ctx.createOscillator();
    lfoOsc.type = 'sine';
    lfoOsc.frequency.value = 0.22;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 150;
    lfoOsc.connect(lfoGain);
    lfoGain.connect(musicFilter.frequency);
    lfoOsc.start();
    this.lfoOsc = lfoOsc;

    // SFX bus
    const sfxBus = ctx.createGain();
    sfxBus.gain.value = 0.75 * this.sfxVol;
    sfxBus.connect(masterGain);
    this.sfxBus = sfxBus;

    // Reusable noise buffer (2.5 seconds) for explosions, warp whoosh, and vinyl bed
    const length = Math.floor(ctx.sampleRate * 2.5);
    const noiseBuffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      // Soft pink/brownian warmth
      lastOut = (lastOut + 0.04 * white) / 1.04;
      data[i] = lastOut * 2.6;
    }
    this.noiseBuffer = noiseBuffer;

    // Whisper-quiet vinyl crackle & warmth bed
    const vinylBuffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const vData = vinylBuffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      let sample = (Math.random() * 2 - 1) * 0.008;
      if (Math.random() < 0.00055) {
        sample += (Math.random() * 2 - 1) * 0.042;
      }
      vData[i] = sample;
    }

    const vinylSource = ctx.createBufferSource();
    vinylSource.buffer = vinylBuffer;
    vinylSource.loop = true;

    const vinylHp = ctx.createBiquadFilter();
    vinylHp.type = 'highpass';
    vinylHp.frequency.value = 420;

    const vinylGain = ctx.createGain();
    vinylGain.gain.value = this.vinylOn ? 0.24 : 0;
    this.vinylNode = vinylGain;

    vinylSource.connect(vinylHp);
    vinylHp.connect(vinylGain);
    vinylGain.connect(musicBus);
    vinylSource.start();
    this.vinylSource = vinylSource;
  }

  private startAmbientLoop(): void {
    if (this.chordTimerId !== null) {
      window.clearInterval(this.chordTimerId);
    }

    this.scheduleNextChord();
    this.chordTimerId = window.setInterval(() => {
      if (this.disposed || this.muted || !this.ctx || this.ctx.state !== 'running') {
        return;
      }
      this.scheduleNextChord();
    }, CHORD_INTERVAL_MS);
  }

  private scheduleNextChord(): void {
    if (!this.ctx || !this.musicBus || this.ctx.state !== 'running') return;

    const chord = CHORD_PROGRESSION[this.chordIndex % CHORD_PROGRESSION.length];
    this.chordIndex = (this.chordIndex + 1) % CHORD_PROGRESSION.length;

    const baseTime = this.ctx.currentTime + 0.04;
    const perNoteGain = 0.14 / Math.sqrt(chord.length);

    chord.forEach((freq, idx) => {
      this.playRhodesNote(freq, baseTime + idx * 0.045, 3.05, perNoteGain);
    });
  }

  private playRhodesNote(freq: number, startTime: number, duration: number, peakGain: number): void {
    if (!this.ctx || !this.musicBus) return;
    const ctx = this.ctx;

    const noteGain = ctx.createGain();
    noteGain.gain.setValueAtTime(0.0001, startTime);
    noteGain.gain.linearRampToValueAtTime(peakGain, startTime + 0.05);
    noteGain.gain.exponentialRampToValueAtTime(peakGain * 0.55, startTime + duration * 0.45);
    noteGain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
    noteGain.connect(this.musicBus);

    // Warm fundamental sine
    const oscA = ctx.createOscillator();
    oscA.type = 'sine';
    oscA.frequency.setValueAtTime(freq, startTime);
    oscA.detune.setValueAtTime(-3.5, startTime);
    oscA.connect(noteGain);

    // Soft detuned triangle body
    const oscB = ctx.createOscillator();
    oscB.type = 'triangle';
    oscB.frequency.setValueAtTime(freq, startTime);
    oscB.detune.setValueAtTime(3.5, startTime);
    const bodyGain = ctx.createGain();
    bodyGain.gain.value = 0.35;
    oscB.connect(bodyGain);
    bodyGain.connect(noteGain);

    // Gentle Rhodes tine transient
    const tineOsc = ctx.createOscillator();
    tineOsc.type = 'sine';
    tineOsc.frequency.setValueAtTime(freq * 2, startTime);
    const tineGain = ctx.createGain();
    tineGain.gain.setValueAtTime(0.0001, startTime);
    tineGain.gain.linearRampToValueAtTime(peakGain * 0.22, startTime + 0.008);
    tineGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.16);
    tineOsc.connect(tineGain);
    tineGain.connect(this.musicBus);

    oscA.start(startTime);
    oscB.start(startTime);
    tineOsc.start(startTime);

    const stopTime = startTime + duration + 0.05;
    oscA.stop(stopTime);
    oscB.stop(stopTime);
    tineOsc.stop(startTime + 0.2);
  }

  playSfx(kind: SfxKind): void {
    if (this.disposed || this.muted || !this.ctx || !this.sfxBus) return;
    if (this.ctx.state !== 'running') return;

    const ctx = this.ctx;
    const now = ctx.currentTime;

    switch (kind) {
      case 'laser': {
        const nowMs = performance.now();
        if (nowMs - this.lastLaserMs < LASER_RATE_LIMIT_MS) return;
        this.lastLaserMs = nowMs;

        const osc = ctx.createOscillator();
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(620, now);
        osc.frequency.exponentialRampToValueAtTime(220, now + 0.075);

        filter.type = 'lowpass';
        filter.frequency.value = 1350;

        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.085, now + 0.005);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);

        osc.connect(filter);
        filter.connect(gain);
        gain.connect(this.sfxBus);

        osc.start(now);
        osc.stop(now + 0.095);
        break;
      }

      case 'hit': {
        const osc = ctx.createOscillator();
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(145, now);
        osc.frequency.exponentialRampToValueAtTime(52, now + 0.11);

        filter.type = 'lowpass';
        filter.frequency.value = 460;

        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.16, now + 0.006);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);

        osc.connect(filter);
        filter.connect(gain);
        gain.connect(this.sfxBus);

        osc.start(now);
        osc.stop(now + 0.13);
        break;
      }

      case 'explode': {
        // Low sub drop
        const subOsc = ctx.createOscillator();
        const subGain = ctx.createGain();
        subOsc.type = 'sine';
        subOsc.frequency.setValueAtTime(112, now);
        subOsc.frequency.exponentialRampToValueAtTime(32, now + 0.36);
        subGain.gain.setValueAtTime(0.001, now);
        subGain.gain.linearRampToValueAtTime(0.24, now + 0.012);
        subGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.38);
        subOsc.connect(subGain);
        subGain.connect(this.sfxBus);
        subOsc.start(now);
        subOsc.stop(now + 0.4);

        // Filtered noise burst
        if (this.noiseBuffer) {
          const noise = ctx.createBufferSource();
          noise.buffer = this.noiseBuffer;

          const filter = ctx.createBiquadFilter();
          filter.type = 'lowpass';
          filter.frequency.setValueAtTime(950, now);
          filter.frequency.exponentialRampToValueAtTime(140, now + 0.42);

          const gain = ctx.createGain();
          gain.gain.setValueAtTime(0.001, now);
          gain.gain.linearRampToValueAtTime(0.22, now + 0.015);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.44);

          noise.connect(filter);
          filter.connect(gain);
          gain.connect(this.sfxBus);
          noise.start(now);
          noise.stop(now + 0.46);
        }
        break;
      }

      case 'probe': {
        const freqs = [523.25, 783.99, 1046.5];
        const weights = [0.13, 0.06, 0.025];
        freqs.forEach((f, idx) => {
          const osc = ctx.createOscillator();
          const filter = ctx.createBiquadFilter();
          const gain = ctx.createGain();

          osc.type = 'sine';
          osc.frequency.setValueAtTime(f, now);

          filter.type = 'lowpass';
          filter.frequency.value = 1750;

          gain.gain.setValueAtTime(0.0001, now);
          gain.gain.linearRampToValueAtTime(weights[idx], now + 0.022);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.78);

          osc.connect(filter);
          filter.connect(gain);
          gain.connect(this.sfxBus!);

          osc.start(now);
          osc.stop(now + 0.8);
        });
        break;
      }

      case 'extract': {
        const notes = [392.0, 523.25];
        notes.forEach((f, idx) => {
          const t = now + idx * 0.055;
          const osc = ctx.createOscillator();
          const filter = ctx.createBiquadFilter();
          const gain = ctx.createGain();

          osc.type = 'sine';
          osc.frequency.setValueAtTime(f, t);

          filter.type = 'lowpass';
          filter.frequency.value = 1200;

          gain.gain.setValueAtTime(0.0001, t);
          gain.gain.linearRampToValueAtTime(0.11, t + 0.004);
          gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.095);

          osc.connect(filter);
          filter.connect(gain);
          gain.connect(this.sfxBus!);

          osc.start(t);
          osc.stop(t + 0.11);
        });
        break;
      }

      case 'loot': {
        const notes = [523.25, 659.25, 783.99]; // C5 E5 G5 pentatonic chime
        notes.forEach((f, idx) => {
          const t = now + idx * 0.065;
          const osc = ctx.createOscillator();
          const filter = ctx.createBiquadFilter();
          const gain = ctx.createGain();

          osc.type = 'sine';
          osc.frequency.setValueAtTime(f, t);

          filter.type = 'lowpass';
          filter.frequency.value = 1900;

          gain.gain.setValueAtTime(0.0001, t);
          gain.gain.linearRampToValueAtTime(0.11, t + 0.01);
          gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);

          osc.connect(filter);
          filter.connect(gain);
          gain.connect(this.sfxBus!);

          osc.start(t);
          osc.stop(t + 0.32);
        });
        break;
      }

      case 'trade': {
        const notes = [587.33, 880.0];
        notes.forEach((f, idx) => {
          const t = now + idx * 0.06;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();

          osc.type = 'triangle';
          osc.frequency.setValueAtTime(f, t);

          gain.gain.setValueAtTime(0.0001, t);
          gain.gain.linearRampToValueAtTime(0.1, t + 0.005);
          gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);

          osc.connect(gain);
          gain.connect(this.sfxBus!);

          osc.start(t);
          osc.stop(t + 0.14);
        });
        break;
      }

      case 'warp': {
        if (this.noiseBuffer) {
          const noise = ctx.createBufferSource();
          noise.buffer = this.noiseBuffer;

          const bp = ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.Q.value = 2.4;
          bp.frequency.setValueAtTime(220, now);
          bp.frequency.exponentialRampToValueAtTime(1600, now + 0.28);
          bp.frequency.exponentialRampToValueAtTime(340, now + 0.65);

          const gain = ctx.createGain();
          gain.gain.setValueAtTime(0.0001, now);
          gain.gain.linearRampToValueAtTime(0.24, now + 0.14);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.68);

          noise.connect(bp);
          bp.connect(gain);
          gain.connect(this.sfxBus);

          noise.start(now);
          noise.stop(now + 0.7);
        }

        const swell = ctx.createOscillator();
        const swellGain = ctx.createGain();
        swell.type = 'sine';
        swell.frequency.setValueAtTime(130.81, now);
        swell.frequency.exponentialRampToValueAtTime(261.63, now + 0.52);
        swellGain.gain.setValueAtTime(0.0001, now);
        swellGain.gain.linearRampToValueAtTime(0.12, now + 0.18);
        swellGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.62);
        swell.connect(swellGain);
        swellGain.connect(this.sfxBus);
        swell.start(now);
        swell.stop(now + 0.65);
        break;
      }

      case 'alert': {
        const notes = [440.0, 349.23];
        notes.forEach((f, idx) => {
          const t = now + idx * 0.13;
          const osc = ctx.createOscillator();
          const filter = ctx.createBiquadFilter();
          const gain = ctx.createGain();

          osc.type = 'triangle';
          osc.frequency.setValueAtTime(f, t);

          filter.type = 'lowpass';
          filter.frequency.value = 1100;

          gain.gain.setValueAtTime(0.0001, t);
          gain.gain.linearRampToValueAtTime(0.11, t + 0.01);
          gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);

          osc.connect(filter);
          filter.connect(gain);
          gain.connect(this.sfxBus!);

          osc.start(t);
          osc.stop(t + 0.12);
        });
        break;
      }

      case 'victory': {
        // Lush warm lo-fi Cmaj9 arpeggio
        const arp = [261.63, 329.63, 392.0, 493.88, 587.33, 783.99];
        arp.forEach((f, idx) => {
          const t = now + idx * 0.095;
          const osc = ctx.createOscillator();
          const filter = ctx.createBiquadFilter();
          const gain = ctx.createGain();

          osc.type = 'triangle';
          osc.frequency.setValueAtTime(f, t);

          filter.type = 'lowpass';
          filter.frequency.value = 1450;

          gain.gain.setValueAtTime(0.0001, t);
          gain.gain.linearRampToValueAtTime(0.12, t + 0.03);
          gain.gain.exponentialRampToValueAtTime(0.0001, t + 1.35);

          osc.connect(filter);
          filter.connect(gain);
          gain.connect(this.sfxBus!);

          osc.start(t);
          osc.stop(t + 1.4);
        });
        break;
      }
    }
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    this.savePrefs();
    if (this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.85, now, 0.03);
    }
    return this.muted;
  }

  isMuted(): boolean {
    return this.muted;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.chordTimerId !== null) {
      window.clearInterval(this.chordTimerId);
      this.chordTimerId = null;
    }

    try {
      this.lfoOsc?.stop();
    } catch {
      // Ignore if already stopped
    }

    try {
      this.vinylSource?.stop();
    } catch {
      // Ignore if already stopped
    }

    this.lfoOsc = null;
    this.vinylSource = null;
    this.musicBus = null;
    this.vinylNode = null;
    this.sfxBus = null;
    this.masterGain = null;
    this.noiseBuffer = null;

    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
