import { clamp } from '../core/math';
import type { DoorId, DoorRig } from './rig';

export type DoorEvent = 'open' | 'close';

interface Door {
  rig: DoorRig;
  /** 0 = shut, 1 = fully open. */
  t: number;
  v: number;
  target: 0 | 1;
  /** Seconds of "hand on the handle" left after a command. */
  hand: number;
  latched: boolean;
}

/**
 * Doors as hinged masses. A click pushes them; after that they obey the car:
 * accelerate and an open door swings shut, brake and it swings wider, drive fast
 * and the airflow slams it.
 */
export class DoorSystem {
  onEvent: ((e: DoorEvent, door: DoorRig, force: number) => void) | null = null;
  private readonly doors: Door[];

  constructor(rigs: DoorRig[]) {
    this.doors = rigs.map((rig) => ({ rig, t: 0, v: 0, target: 0, hand: 0, latched: true }));
  }

  get openIds(): DoorId[] {
    return this.doors.filter((d) => !d.latched).map((d) => d.rig.id);
  }

  has(id: DoorId): boolean {
    return this.doors.some((d) => d.rig.id === id);
  }

  toggle(id: DoorId): void {
    const d = this.doors.find((x) => x.rig.id === id);
    if (d) this.command(d, d.target === 1 ? 0 : 1);
  }

  /** Opens everything, or shuts everything if any side door is open. */
  toggleAll(): void {
    const side = this.doors.filter((d) => d.rig.id !== 'BOOT');
    const open = side.some((d) => d.target === 1);
    for (const d of side) this.command(d, open ? 0 : 1);
  }

  shutAll(instant = false): void {
    for (const d of this.doors) {
      if (instant) {
        Object.assign(d, { t: 0, v: 0, target: 0, hand: 0, latched: true });
        d.rig.pivot.quaternion.identity();
      } else if (!d.latched) this.command(d, 0);
    }
  }

  private command(d: Door, to: 0 | 1): void {
    if (d.target === to && d.hand > 0) return;
    d.target = to;
    d.hand = 1.4;
    if (to === 1 && d.latched) {
      d.latched = false;
      this.onEvent?.('open', d.rig, 1);
    }
  }

  /** @param ax lateral (+left) and @param az forward acceleration of the car, m/s² */
  update(dt: number, ax: number, az: number, speed: number): void {
    for (const d of this.doors) {
      if (d.latched) continue;
      const max = Math.abs(d.rig.openAngle);
      const angle = d.t * max;
      let acc = 0;
      if (d.hand > 0) {
        d.hand -= dt;
        acc = (d.target - d.t) * 34 - d.v * 8.4;
        // A firm push at the end so the latch catches.
        if (d.target === 0 && d.t < 0.25) acc -= 7;
      } else {
        if (d.rig.id === 'BOOT') acc = (d.target - d.t) * 18 - d.v * 7;
        else {
          const out = d.rig.id[1] === 'L' ? 1 : -1;
          const inertia = -az * Math.sin(angle) - ax * out * Math.cos(angle);
          const wind = -0.024 * speed * Math.abs(speed) * Math.sin(angle);
          const push = (inertia * 1.5 + wind) / max;
          // Detents hold a resting door against small forces.
          const held = Math.abs(push) < 2.1 && Math.abs(d.v) < 0.12;
          acc = held ? -d.v * 20 : push - d.v * 1.1;
        }
      }
      d.v += acc * dt;
      d.t += d.v * dt;
      if (d.t > 1) {
        d.t = 1;
        d.v = d.v > 0.8 ? -d.v * 0.22 : 0;
      }
      if (d.t <= 0) {
        const force = clamp(-d.v / 2.2, 0.25, 1);
        d.t = 0;
        d.v = 0;
        d.hand = 0;
        d.target = 0;
        d.latched = true;
        this.onEvent?.('close', d.rig, force);
      }
      d.rig.pivot.quaternion.setFromAxisAngle(d.rig.axis, d.rig.openAngle * d.t);
    }
  }
}
