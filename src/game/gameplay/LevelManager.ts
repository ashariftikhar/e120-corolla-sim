import { GATES_PER_LAP, getLevel, type LevelSpec } from '../config';
import { rng, wrap, wrapDelta } from '../core/math';
import type { Closure, Track } from '../world/Track';

export interface Gate {
  /** Lap position and unwrapped distance from the start line. */
  s: number;
  at: number;
  title: string;
  required: number;
  state: 'ahead' | 'passed' | 'missed';
}

export type LevelEvent = { type: 'gate'; index: number; passed: boolean } | { type: 'finished' } | { type: 'timeout' };

export interface Progress {
  unlocked: number;
  best: number[];
}

const KEY = 'e120.progress';
export const START_S = 9;

export function loadProgress(): Progress {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? '') as Progress;
    if (Number.isInteger(p.unlocked) && Array.isArray(p.best)) return p;
  } catch {
    // First visit or storage blocked: start from the beginning.
  }
  return { unlocked: 0, best: [] };
}

export function saveProgress(p: Progress): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // Private mode: progress simply lasts for this session.
  }
}

/** Gates sit on the straightest road near each eighth of the lap; the last is the finish. */
export function findGates(track: Track): number[] {
  const out: number[] = [];
  for (let i = 1; i < GATES_PER_LAP; i++) {
    const s0 = (i / GATES_PER_LAP) * track.length;
    let best = s0;
    let bend = Infinity;
    for (let o = -56; o <= 56; o += 8) {
      let m = 0;
      for (let q = -30; q <= 30; q += 10) m = Math.max(m, Math.abs(track.read(track.k, s0 + o + q)));
      if (m < bend) {
        bend = m;
        best = s0 + o;
      }
    }
    out.push(best);
  }
  out.push(0);
  return out;
}

/** Runs one level: clock, checkpoints, required speeds and lane closures. */
export class LevelManager {
  index = 0;
  spec: LevelSpec = getLevel(0);
  gates: Gate[] = [];
  next = 0;
  timeLeft = 0;
  /** Metres driven along the lap since the start line. */
  travelled = 0;
  /** The clock starts with the car, not with the menu. */
  running = false;

  private lastS = START_S;

  constructor(
    private readonly track: Track,
    private readonly positions: number[],
  ) {}

  begin(index: number): void {
    this.index = index;
    this.spec = getLevel(index);
    this.timeLeft = this.spec.startTime;
    this.travelled = START_S;
    this.lastS = START_S;
    this.next = 0;
    this.running = false;
    const { track, spec } = this;
    this.gates = this.positions.map((s, i) => {
      // Never demand more than the corner before the gate can take.
      let k = 0;
      for (let q = -45; q <= 10; q += 5) k = Math.max(k, Math.abs(track.read(track.k, s + q)));
      const safe = Math.sqrt((spec.grip * 5.6) / Math.max(k, 1e-4)) * 3.6;
      const last = i === this.positions.length - 1;
      return {
        s,
        at: last ? track.length : s,
        title: last ? 'Finish' : `Checkpoint ${i + 1}`,
        required: Math.max(30, Math.floor(Math.min(spec.gateSpeed, safe) / 5) * 5),
        state: 'ahead' as const,
      };
    });
    track.closures = this.planClosures();
  }

  /** Spreads closures round the lap, clear of gates and the start. */
  private planClosures(): Closure[] {
    const { spec, track } = this;
    const r = rng(500 + this.index * 31);
    const out: Closure[] = [];
    const zone = (track.length - 420) / Math.max(1, spec.closures);
    for (let i = 0; i < spec.closures; i++) {
      const len = 150 + r() * 60;
      for (let tries = 0; tries < 24; tries++) {
        const s0 = 300 + zone * i + r() * Math.max(20, zone - len - 30);
        const s1 = s0 + len;
        if (this.gates.some((g) => g.at > s0 - 45 && g.at < s1 + 25)) continue;
        out.push({ s0, s1, side: i % 3 === 1 ? 1 : -1, edge: spec.closureEdge });
        break;
      }
    }
    return out;
  }

  get gate(): Gate | null {
    return this.gates[this.next] ?? null;
  }

  update(dt: number, s: number, speedKmh: number): LevelEvent | null {
    const step = wrapDelta(s - this.lastS, this.track.length);
    this.lastS = wrap(s, this.track.length);
    // Ignore teleports; count reversing against you.
    if (Math.abs(step) < 30) this.travelled += step;
    if (!this.running) {
      if (Math.abs(this.travelled - START_S) < 1.2) return null;
      this.running = true;
    }
    this.timeLeft -= dt;
    const g = this.gate;
    if (g && this.travelled >= g.at) {
      // The dial rounds to whole km/h, so a displayed 55 must count as 55.
      const passed = speedKmh >= g.required - 1;
      g.state = passed ? 'passed' : 'missed';
      if (passed) this.timeLeft += this.spec.gateTime;
      this.next++;
      if (this.next >= this.gates.length) {
        this.running = false;
        return { type: 'finished' };
      }
      return { type: 'gate', index: this.next - 1, passed };
    }
    if (this.timeLeft <= 0) {
      this.timeLeft = 0;
      return { type: 'timeout' };
    }
    return null;
  }
}
