import type { Vector3 } from 'three';
import { ASSETS } from '../assets';
import { clamp, damp, lerp } from '../core/math';
import { COAST_RPM, LOAD_RPM, LOOPS, RATE, RECIPES, engineLoop, type SampleName } from './synth';

interface Layer {
  rpm: number;
  source: AudioBufferSourceNode;
  gain: GainNode;
}

export interface AudioFrame {
  camera: { p: Vector3; f: Vector3; u: Vector3 };
  car: { p: Vector3; f: Vector3 };
  /** Listener is in the cabin; how many side doors are open changes the muffling. */
  inside: boolean;
  doorsOpen: number;
  rpm: number;
  load: number;
  running: boolean;
  speed: number;
  /** Sliding speed (m/s) per axle on asphalt, and share of wheels off it. */
  slideFront: number;
  slideRear: number;
  offroad: number;
  wet: number;
  rain: number;
  night: number;
  scrape: number;
  horn: boolean;
  /** Nearest AI cars: position and closing speed for Doppler. */
  traffic: { p: Vector3; closing: number; speed: number }[];
}

const SOUND_SPEED = 343;

/**
 * Web Audio mixer.
 *
 *   engine loops ─► gain per RPM/load ─┬─► intake  (panner at the bonnet)
 *                                      └─► exhaust (panner at the tailpipe)
 *   tyres, doors, traffic, impacts ────► HRTF panners in the world
 *   everything outside ────────────────► cabin low-pass ─► compressor ─► out
 *
 * Buffers come from synth.ts, or from recordings when ASSETS.audio.enabled is set.
 */
export class AudioManager {
  muted = false;

  private ctx: AudioContext | null = null;
  private readonly raw = new Map<string, Float32Array>();
  private readonly buffers = new Map<string, AudioBuffer>();
  private master!: GainNode;
  private outside!: GainNode;
  private cabin!: BiquadFilterNode;
  private engineBus!: GainNode;
  private engineTone!: BiquadFilterNode;
  private intake!: PannerNode;
  private exhaust!: PannerNode;
  private load: Layer[] = [];
  private coast: Layer[] = [];
  private readonly loops = new Map<string, { source: AudioBufferSourceNode; gain: GainNode; panner: PannerNode | null }>();
  private readonly cars: { source: AudioBufferSourceNode; gain: GainNode; panner: PannerNode }[] = [];
  private muffle = 0;
  private scrape = 0;

  /** Synthesises every sound up front, yielding between items to keep the UI alive. */
  async prepare(onProgress: (f: number) => void): Promise<void> {
    const jobs: [string, () => Float32Array][] = [
      ...LOAD_RPM.map((r, i) => [`load${i}`, () => engineLoop(r, 1, 100 + i)] as [string, () => Float32Array]),
      ...COAST_RPM.map((r, i) => [`coast${i}`, () => engineLoop(r, 0, 200 + i)] as [string, () => Float32Array]),
      ...(Object.keys(RECIPES) as SampleName[]).map((k) => [k, RECIPES[k]] as [string, () => Float32Array]),
    ];
    for (let i = 0; i < jobs.length; i++) {
      this.raw.set(jobs[i][0], jobs[i][1]());
      if (i % 3 === 2) {
        onProgress(i / jobs.length);
        await new Promise((r) => setTimeout(r));
      }
    }
  }

  /** Must run inside a user gesture: browsers block audio until then. */
  unlock(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor({ latencyHint: 'interactive' });
    this.ctx = ctx;
    for (const [k, data] of this.raw) {
      const b = ctx.createBuffer(1, data.length, RATE);
      b.getChannelData(0).set(data);
      this.buffers.set(k, b);
    }
    this.raw.clear();
    this.build(ctx);
    void this.loadRecordings(ctx);
  }

  private build(ctx: AudioContext): void {
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.ratio.value = 5;
    comp.attack.value = 0.004;
    comp.release.value = 0.2;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.85;
    comp.connect(this.master).connect(ctx.destination);

    this.cabin = ctx.createBiquadFilter();
    this.cabin.type = 'lowpass';
    this.cabin.frequency.value = 18000;
    this.outside = ctx.createGain();
    this.outside.connect(this.cabin).connect(comp);

    // Engine: one mix, heard from two places on the car.
    this.engineTone = ctx.createBiquadFilter();
    this.engineTone.type = 'lowpass';
    this.engineTone.frequency.value = 9000;
    this.engineTone.connect(comp);
    this.engineBus = ctx.createGain();
    this.engineBus.gain.value = 0;
    this.intake = this.panner(3.2, 0.9);
    this.exhaust = this.panner(3.6, 0.9);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 260;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1250;
    this.engineBus.connect(hp).connect(this.intake).connect(this.engineTone);
    this.engineBus.connect(lp).connect(this.exhaust).connect(this.engineTone);
    const layers = (list: readonly number[], key: string): Layer[] => list.map((rpm, i) => this.layer(rpm, this.buffers.get(`${key}${i}`)!));
    this.load = layers(LOAD_RPM, 'load');
    this.coast = layers(COAST_RPM, 'coast');

    for (const name of LOOPS) {
      if (name === 'traffic') continue;
      const spatial = name === 'squeal' || name === 'scrape' || name === 'horn';
      this.addLoop(name, name, spatial);
    }
    this.addLoop('squealRear', 'squeal', true);
    for (let i = 0; i < 3; i++) {
      const p = this.panner(5, 1.25);
      const { source, gain } = this.voice('traffic', p);
      this.cars.push({ source, gain, panner: p });
    }
  }

  private panner(ref: number, rolloff: number): PannerNode {
    const p = this.ctx!.createPanner();
    // HRTF is worth it on desktop; phones get the cheap model.
    p.panningModel = window.matchMedia('(pointer: coarse)').matches ? 'equalpower' : 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = ref;
    p.rolloffFactor = rolloff;
    p.maxDistance = 400;
    return p;
  }

  private layer(rpm: number, buffer: AudioBuffer): Layer {
    const ctx = this.ctx!;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    source.connect(gain).connect(this.engineBus);
    source.start(0, Math.random() * buffer.duration);
    return { rpm, source, gain };
  }

  private voice(sample: string, to: PannerNode | null): { source: AudioBufferSourceNode; gain: GainNode } {
    const ctx = this.ctx!;
    const source = ctx.createBufferSource();
    source.buffer = this.buffers.get(sample)!;
    source.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    source.connect(gain);
    if (to) gain.connect(to).connect(this.outside);
    else gain.connect(this.outside);
    source.start(0, Math.random() * source.buffer.duration);
    return { source, gain };
  }

  private addLoop(key: string, sample: string, spatial: boolean): void {
    const panner = spatial ? this.panner(4, 1) : null;
    this.loops.set(key, { ...this.voice(sample, panner), panner });
  }

  /** Swaps in recorded files where they exist; synthesised ones stay otherwise. */
  private async loadRecordings(ctx: AudioContext): Promise<void> {
    const A = ASSETS.audio;
    if (!A.enabled) return;
    const get = async (url: string): Promise<AudioBuffer | null> => {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(String(res.status));
        return await ctx.decodeAudioData(await res.arrayBuffer());
      } catch {
        console.info(`[assets] ${url} missing; keeping the synthesised sound.`);
        return null;
      }
    };
    for (const key of ['load', 'coast'] as const) {
      const got = await Promise.all(A[key].map(async (l) => ({ rpm: l.rpm, buffer: await get(l.url) })));
      if (!got.every((g) => g.buffer)) continue;
      const old = this[key];
      this[key] = got.sort((a, b) => a.rpm - b.rpm).map((g) => this.layer(g.rpm, g.buffer!));
      for (const l of old) l.source.stop();
    }
    for (const [name, url] of Object.entries(A.samples)) {
      const b = await get(url);
      if (b) this.buffers.set(name, b);
    }
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.85, this.ctx.currentTime, 0.05);
  }

  suspend(): void {
    void this.ctx?.suspend();
  }

  resume(): void {
    void this.ctx?.resume();
  }

  /** One-shot, optionally placed in the world. */
  play(name: SampleName, o: { at?: Vector3; gain?: number; rate?: number; delay?: number } = {}): void {
    const { ctx } = this;
    const buffer = this.buffers.get(name);
    if (!ctx || !buffer || ctx.state !== 'running') return;
    const s = ctx.createBufferSource();
    s.buffer = buffer;
    s.playbackRate.value = o.rate ?? 1;
    const g = ctx.createGain();
    g.gain.value = o.gain ?? 1;
    s.connect(g);
    if (o.at) {
      const p = this.panner(3, 1);
      this.move(p, o.at);
      g.connect(p).connect(this.outside);
    } else g.connect(this.master);
    s.start(ctx.currentTime + (o.delay ?? 0));
  }

  private move(p: PannerNode, v: Vector3): void {
    const t = this.ctx!.currentTime;
    p.positionX.setTargetAtTime(v.x, t, 0.02);
    p.positionY.setTargetAtTime(v.y, t, 0.02);
    p.positionZ.setTargetAtTime(v.z, t, 0.02);
  }

  /** Crossfades the two loops around the current RPM and bends them to pitch. */
  private mixLayers(set: Layer[], rpm: number, amount: number): void {
    const t = this.ctx!.currentTime;
    let hi = set.findIndex((l) => l.rpm > rpm);
    if (hi < 0) hi = set.length;
    const lo = hi - 1;
    set.forEach((l, i) => {
      let g = 0;
      if (lo < 0) g = i === 0 ? 1 : 0;
      else if (hi >= set.length) g = i === lo ? 1 : 0;
      else {
        const f = (rpm - set[lo].rpm) / (set[hi].rpm - set[lo].rpm);
        if (i === lo) g = Math.cos((f * Math.PI) / 2);
        else if (i === hi) g = Math.sin((f * Math.PI) / 2);
      }
      l.gain.gain.setTargetAtTime(g * amount, t, 0.025);
      l.source.playbackRate.setTargetAtTime(clamp(rpm / l.rpm, 0.3, 2.4), t, 0.02);
    });
  }

  update(dt: number, f: AudioFrame): void {
    const { ctx } = this;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const { p, f: fw, u } = f.camera;
    const L = ctx.listener;
    if (L.positionX) {
      for (const [a, v] of [[L.positionX, p.x], [L.positionY, p.y], [L.positionZ, p.z], [L.forwardX, fw.x], [L.forwardY, fw.y], [L.forwardZ, fw.z], [L.upX, u.x], [L.upY, u.y], [L.upZ, u.z]] as const) a.setTargetAtTime(v, t, 0.015);
    } else {
      // Older Firefox only has the deprecated setters.
      L.setPosition(p.x, p.y, p.z);
      L.setOrientation(fw.x, fw.y, fw.z, u.x, u.y, u.z);
    }

    // Shut doors muffle the world; opening one lets it back in.
    this.muffle = damp(this.muffle, f.inside ? 1 / (1 + f.doorsOpen * 2.2) : 0, 9, dt);
    this.cabin.frequency.setTargetAtTime(lerp(18000, 760, Math.sqrt(this.muffle)), t, 0.04);
    this.outside.gain.setTargetAtTime(lerp(1, 0.6, this.muffle), t, 0.04);
    this.engineTone.frequency.setTargetAtTime(lerp(9500, 1500, this.muffle), t, 0.04);

    // Engine: pitch follows RPM, loudness follows RPM and how hard it is working.
    const rpm = Math.max(f.rpm, 300);
    const work = clamp(f.load);
    this.mixLayers(this.load, rpm, Math.sqrt(work));
    this.mixLayers(this.coast, rpm, Math.sqrt(1 - work) * 0.72);
    const loud = f.running ? 0.62 + 0.75 * clamp(rpm / 6200) + 0.55 * work : clamp(f.rpm / 900) * 0.4;
    this.engineBus.gain.setTargetAtTime(loud * (f.inside ? 1.15 : 1), t, 0.03);
    const at = (z: number, y: number) => ({ x: f.car.p.x + f.car.f.x * z, y: f.car.p.y + y, z: f.car.p.z + f.car.f.z * z }) as Vector3;
    this.move(this.intake, at(1.5, 0.7));
    this.move(this.exhaust, at(-2.1, 0.3));

    const set = (key: string, gain: number, rate = 1, pos?: Vector3) => {
      const l = this.loops.get(key);
      if (!l) return;
      l.gain.gain.setTargetAtTime(gain, t, 0.045);
      l.source.playbackRate.setTargetAtTime(rate, t, 0.05);
      if (pos && l.panner) this.move(l.panner, pos);
    };
    // Tyres howl on dry asphalt and hiss on wet; pitch rises with sliding speed.
    const v = Math.abs(f.speed);
    const dry = 1 - clamp(f.wet * 1.5);
    const howl = (s: number) => clamp((s - 0.7) / 5) ** 0.7 * (0.16 + 0.84 * dry) * 1.05;
    set('squeal', howl(f.slideFront), 0.86 + clamp(f.slideFront / 26) * 0.34, at(1.3, 0));
    set('squealRear', howl(f.slideRear), 0.78 + clamp(f.slideRear / 26) * 0.34, at(-1.3, 0));
    const roll = clamp(v / 38);
    set('road', roll ** 1.1 * 0.8 * (1 - f.offroad * 0.6), 0.75 + roll * 0.7);
    set('wind', clamp((v - 7) / 45) ** 1.7 * 1.1, 0.8 + roll * 0.6);
    set('hiss', roll * f.wet * 0.75 + clamp(Math.max(f.slideFront, f.slideRear) / 10) * f.wet * 0.2, 0.85 + roll * 0.35);
    set('gravel', f.offroad * clamp(v / 14) * 0.85, 0.7 + roll * 0.8);
    this.scrape = damp(this.scrape, f.scrape, 16, dt);
    set('scrape', this.scrape * 0.6, 0.8 + roll * 0.4, at(0.6, 0.4));
    set('horn', f.horn ? 0.55 : 0, 1, at(1.9, 0.6));

    // Ambience belongs to the place: birds by day, crickets by night, rain when it rains.
    const calm = 1 - clamp(v / 20) * 0.8;
    set('birds', (1 - f.night) * (1 - clamp(f.rain * 3)) * 0.4 * calm);
    set('crickets', f.night * (1 - clamp(f.rain * 3)) * 0.35 * calm);
    set('rain', f.rain * 0.7);
    set('roofRain', f.rain * this.muffle * 1.5);

    this.cars.forEach((c, i) => {
      const o = f.traffic[i];
      c.gain.gain.setTargetAtTime(o ? 0.35 + clamp(o.speed / 25) * 0.6 : 0, t, 0.08);
      if (!o) return;
      const doppler = SOUND_SPEED / (SOUND_SPEED - clamp(o.closing, -80, 80));
      c.source.playbackRate.setTargetAtTime((0.7 + clamp(o.speed / 28) * 0.45) * doppler, t, 0.05);
      this.move(c.panner, o.p);
    });
  }

  dispose(): void {
    void this.ctx?.close();
    this.ctx = null;
  }
}
