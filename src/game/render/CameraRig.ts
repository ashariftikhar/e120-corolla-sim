import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { clamp, damp, lerp, wrapDelta, TAU } from '../core/math';
import type { Vehicle } from '../vehicle/Vehicle';
import { newGround, type Track } from '../world/Track';

export type CameraMode = 'chase' | 'cockpit' | 'bonnet' | 'showroom';
const CYCLE: CameraMode[] = ['chase', 'cockpit', 'bonnet'];

/** Chase, driver's-eye, bonnet and showroom cameras with drag-to-look. */
export class CameraRig {
  readonly camera = new PerspectiveCamera(58, 16 / 9, 0.1, 4200);
  mode: CameraMode = 'showroom';
  /** Extra shake from impacts, decays on its own. */
  shake = 0;

  private yaw = 0;
  private lookX = 0;
  private lookY = 0;
  private hold = 0;
  private orbit = 2.55;
  private orbitY = 0.2;
  private readonly pos = new Vector3();
  private readonly aim = new Vector3();
  private readonly ground = newGround();
  private snapNext = true;
  private time = 0;
  private readonly calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(private readonly track: Track) {}

  cycle(): CameraMode {
    this.set(CYCLE[(CYCLE.indexOf(this.mode) + 1) % CYCLE.length]);
    return this.mode;
  }

  set(mode: CameraMode): void {
    this.mode = mode;
    this.lookX = this.lookY = 0;
    this.camera.near = mode === 'cockpit' ? 0.06 : 0.12;
    this.camera.updateProjectionMatrix();
  }

  /** Cut to the new position instead of easing (level start, respawn). */
  snap(): void {
    this.snapNext = true;
    this.ground.i = -1;
  }

  /** Pointer drag in fractions of the viewport height. */
  drag(dx: number, dy: number): void {
    if (this.mode === 'showroom') {
      this.orbit -= dx * 3;
      this.orbitY = clamp(this.orbitY + dy * 1.6, 0.03, 0.95);
      this.hold = 3;
      return;
    }
    const lim = this.mode === 'cockpit' ? 2.3 : Math.PI;
    this.lookX = clamp(this.lookX - dx * 3, -lim, lim);
    this.lookY = clamp(this.lookY + dy * 1.7, -0.5, 0.9);
    this.hold = 1.6;
  }

  update(dt: number, car: Vehicle, narrow: boolean): void {
    this.time += dt;
    this.hold = Math.max(0, this.hold - dt);
    this.shake = damp(this.shake, 0, 6, dt);
    const speed = car.physics.speed;
    const pace = clamp(Math.abs(speed) / 45);
    // The view returns to straight ahead once you let go and drive on.
    if (this.hold === 0 && Math.abs(speed) > 2 && this.mode !== 'showroom') {
      this.lookX = damp(this.lookX, 0, 3.2, dt);
      this.lookY = damp(this.lookY, 0, 3.2, dt);
    }
    const cam = this.camera;
    const heading = Math.atan2(car.forward.x, car.forward.z);
    const buzz = this.calm ? 0 : pace * 0.0035 + this.shake * 0.05;
    const jx = Math.sin(this.time * 61) * buzz;
    const jy = Math.sin(this.time * 47 + 1) * buzz;
    let fov = 58;

    if (this.mode === 'showroom') {
      if (this.hold === 0 && !this.calm) this.orbit += dt * 0.055;
      const r = narrow ? 8.4 : 6.3;
      const a = heading + this.orbit;
      this.pos.set(Math.sin(a) * r, 0.55 + this.orbitY * 3.4, Math.cos(a) * r).add(car.position);
      // Shift the car right of centre so the menu does not cover it.
      const right = new Vector3(-Math.cos(a), 0, Math.sin(a));
      this.aim.copy(car.position).add(new Vector3(0, narrow ? -0.35 : 0.62, 0)).addScaledVector(right, narrow ? 0 : 1.35);
      fov = narrow ? 50 : 40;
      cam.position.lerp(this.pos, this.snapNext ? 1 : 1 - Math.exp(-5 * dt));
      cam.lookAt(this.aim);
    } else if (this.mode === 'chase') {
      // Follow where the car is going, not just where it points: slides look like slides.
      const vx = car.velocity.x;
      const vz = car.velocity.z;
      const travel = Math.hypot(vx, vz) > 4 && speed > 0 ? Math.atan2(vx, vz) : heading;
      const want = heading + wrapDelta(travel - heading, TAU) * 0.45;
      this.yaw = this.snapNext ? heading : this.yaw + wrapDelta(want - this.yaw, TAU) * (1 - Math.exp(-(4.2 + pace * 3) * dt));
      const a = this.yaw + Math.PI + this.lookX;
      const r = lerp(5.5, 6.5, pace) + (narrow ? 1.5 : 0);
      const h = lerp(1.72, 1.9, pace) + this.lookY * 2.6;
      this.pos.set(Math.sin(a) * r, h, Math.cos(a) * r).add(car.position);
      this.track.ground(this.pos.x, this.pos.z, this.ground);
      this.pos.y = Math.max(this.pos.y, this.ground.y + 0.55);
      const k = this.snapNext ? 1 : 1 - Math.exp(-16 * dt);
      cam.position.x = this.pos.x;
      cam.position.z = this.pos.z;
      cam.position.y = lerp(cam.position.y, this.pos.y, k);
      const ahead = Math.cos(this.lookX) > 0 ? 3.2 * Math.cos(this.lookX) : 0;
      this.aim.copy(car.position).add(new Vector3(jx, 1.02 + jy, 0)).addScaledVector(car.forward, ahead);
      cam.lookAt(this.aim);
      fov = lerp(56, 71, pace) + (narrow ? 8 : 0);
    } else {
      const inside = this.mode === 'cockpit';
      const eye = inside ? car.rig.eye.clone() : new Vector3(0, 1.13, 0.98);
      if (inside) {
        // The driver's head moves against acceleration.
        eye.x -= clamp(car.accel.x * 0.0045, -0.045, 0.045);
        eye.z -= clamp(car.accel.z * 0.005, -0.05, 0.05);
      }
      eye.x += jx * 0.25;
      eye.y += jy * 0.25;
      car.toWorld(eye, cam.position);
      const turn = this.lookX + (inside ? clamp(car.physics.steerAngle * 0.5, -0.24, 0.24) : 0);
      const q = new Quaternion().setFromAxisAngle(UP, Math.PI + turn);
      const p = new Quaternion().setFromAxisAngle(RIGHT, -0.055 - this.lookY * 0.8);
      cam.quaternion.copy(car.quaternion).multiply(q).multiply(p);
      fov = inside ? lerp(66, 72, pace) : lerp(62, 74, pace);
      if (narrow) fov += 12;
    }
    this.snapNext = false;
    if (Math.abs(cam.fov - fov) > 0.05) {
      cam.fov = damp(cam.fov, fov, 5, dt);
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
  }
}

const UP = new Vector3(0, 1, 0);
const RIGHT = new Vector3(1, 0, 0);
