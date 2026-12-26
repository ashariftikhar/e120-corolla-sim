import { clamp, damp, smoothstep } from '../core/math';
import { ROAD } from '../world/Track';

export interface Popup {
  id: number;
  text: string;
  points: number;
  tone: 'good' | 'bad' | 'plain';
}

export interface DriveStats {
  /** Seconds driving, seconds holding lane, seconds at or above the posted speed. */
  time: number;
  laneTime: number;
  paceTime: number;
  contacts: number;
  cones: number;
  closePasses: number;
  gates: number;
  topSpeed: number;
  bestMultiplier: number;
}

export interface ScoreInput {
  /** Forward speed, m/s, and the posted minimum in m/s. */
  speed: number;
  target: number;
  /** Lateral position (+ = left) and how far the right side is open. */
  d: number;
  open: number;
}

const fresh = (): DriveStats => ({ time: 0, laneTime: 0, paceTime: 0, contacts: 0, cones: 0, closePasses: 0, gates: 0, topSpeed: 0, bestMultiplier: 1 });

/**
 * Points accrue every second as speed × lane precision × pace × multiplier.
 * The multiplier climbs while you drive well and is lost on contact, so clean
 * driving is worth far more than fast, messy driving.
 */
export class ScoreSystem {
  score = 0;
  multiplier = 1;
  /** Smoothed 0–1 readings for the HUD. */
  precision = 0;
  pace = 0;
  stats = fresh();
  onPopup: ((p: Popup) => void) | null = null;

  private cooldown = 0;
  private id = 0;

  reset(): void {
    this.score = 0;
    this.multiplier = 1;
    this.precision = this.pace = 0;
    this.cooldown = 0;
    this.stats = fresh();
  }

  update(dt: number, i: ScoreInput): void {
    this.cooldown = Math.max(0, this.cooldown - dt);
    const s = this.stats;
    const moving = i.speed > 1.5;

    // Distance from the centre of the nearest lane on our side of the road.
    const lanes = i.open >= ROAD.lane * 1.8 ? [-ROAD.lane * 0.5, -ROAD.lane * 1.5] : [-ROAD.lane * 0.5];
    const miss = Math.min(...lanes.map((l) => Math.abs(i.d - l)));
    const lane = moving ? 1 - smoothstep(0.38, 1.3, miss) : 0;
    const pace = smoothstep(0.55, 0.96, i.speed / Math.max(i.target, 1));
    this.precision = damp(this.precision, lane, 6, dt);
    this.pace = damp(this.pace, pace, 6, dt);
    if (!moving) return;

    s.time += dt;
    s.laneTime += lane * dt;
    if (pace > 0.8) s.paceTime += dt;
    s.topSpeed = Math.max(s.topSpeed, i.speed * 3.6);
    this.score += i.speed * (0.25 + 0.75 * lane) * pace * this.multiplier * dt;
    if (lane > 0.4 && pace > 0.5) this.multiplier = Math.min(5, this.multiplier + 0.085 * lane * pace * dt);
    else if (lane < 0.15) this.multiplier = Math.max(1, this.multiplier - 0.22 * dt);
    s.bestMultiplier = Math.max(s.bestMultiplier, this.multiplier);
  }

  /** @param speed closing speed in m/s */
  collide(speed: number, what: string): void {
    if (this.cooldown > 0 || speed < 0.9) return;
    this.cooldown = 1;
    this.stats.contacts++;
    this.award(-Math.round(clamp(40 + speed * 22, 40, 600)), what, 'bad');
    this.multiplier = 1;
  }

  cone(): void {
    this.stats.cones++;
    this.award(-25, 'Cone', 'bad');
    this.multiplier = Math.max(1, this.multiplier - 0.4);
  }

  closePass(): void {
    this.stats.closePasses++;
    this.award(Math.round(80 * this.multiplier), 'Close pass', 'good');
  }

  gate(speedKmh: number, required: number): void {
    this.stats.gates++;
    const over = clamp((speedKmh - required) / 40, 0, 1);
    this.award(Math.round((300 + 250 * over) * this.multiplier), 'Checkpoint', 'good');
  }

  recover(): void {
    this.award(-150, 'Reset', 'bad');
    this.multiplier = 1;
  }

  note(text: string, tone: Popup['tone'] = 'plain'): void {
    this.onPopup?.({ id: ++this.id, text, points: 0, tone });
  }

  private award(points: number, text: string, tone: Popup['tone']): void {
    this.score = Math.max(0, this.score + points);
    this.onPopup?.({ id: ++this.id, text, points, tone });
  }
}
