import { Body, Box, Quaternion, Vec3, type World } from 'cannon-es';
import { COROLLA as C } from '../config';
import { clamp, damp, wrap } from '../core/math';
import { ROAD, newGround, type GroundSample, type Track } from '../world/Track';
import { Powertrain } from './Powertrain';
import type { WheelId } from './rig';

export interface DriverInput {
  /** -1 left … +1 right. */
  steer: number;
  throttle: number;
  brake: number;
  handbrake: boolean;
}

export type ImpactKind = 'rail' | 'vehicle' | 'object' | 'ground';
export interface Impact {
  kind: ImpactKind;
  /** World position and direction of the push on the car. */
  point: Vec3;
  normal: Vec3;
  /** Closing speed along the normal, m/s. */
  speed: number;
  /** Sliding speed along the surface, m/s (scrapes). */
  slide: number;
  body: Body | null;
}

export interface WheelState {
  id: WheelId;
  front: boolean;
  left: boolean;
  /** Static hub position relative to the centre of mass. */
  local: Vec3;
  /** Suspension compression from ride height (m) and hub vertical speed (m/s). */
  travel: number;
  hubSpeed: number;
  deflection: number;
  steer: number;
  omega: number;
  angle: number;
  load: number;
  contact: boolean;
  /** Longitudinal and lateral slip, 1 = tyre at its peak. */
  slipX: number;
  slipY: number;
  /** How fast rubber slides over road (m/s): smoke, squeal, skid marks. */
  slide: number;
  ground: GroundSample;
  patch: Vec3;
}

const GRAVITY = 9.82;
/** Peak friction and rolling resistance per surface, dry. */
const SURFACES = {
  asphalt: { mu: 1, roll: 0.0125 },
  gravel: { mu: 0.64, roll: 0.045 },
  grass: { mu: 0.5, roll: 0.095 },
} as const;
const WET = { asphalt: 1, gravel: 0.95, grass: 0.72 } as const;

/** Normalised friction curve with its peak at slip = 1 (Pacejka shape). */
const B = Math.tan(Math.PI / (2 * C.tyre.shape));
const magic = (s: number): number => Math.sin(C.tyre.shape * Math.atan(B * s));

/**
 * Rigid-body car on four independently sprung wheels.
 *
 * cannon-es integrates the chassis and resolves collisions; everything between the
 * chassis and the road is computed here at a fixed 120 Hz:
 *   - spring / damper / bump-stop / anti-roll per corner, with real unsprung mass
 *   - Ackermann steering geometry
 *   - combined-slip tyre forces with load sensitivity
 *   - implicit wheel-spin solver (stable from standstill to top speed)
 *   - ABS, traction control and stability control, all of which the E120 offered
 */
export class VehiclePhysics {
  readonly body: Body;
  readonly powertrain = new Powertrain();
  readonly wheels: WheelState[];
  readonly input: DriverInput = { steer: 0, throttle: 0, brake: 0, handbrake: false };

  /** Friction multiplier from weather and level. */
  grip = 1;
  wetness = 0;
  /** Signed forward speed, m/s. */
  speed = 0;
  /** Mean front road-wheel angle, + = left. */
  steerAngle = 0;
  /** Set while the driver aids are working (dash tell-tales). */
  absActive = 0;
  stabilityActive = 0;
  /** True when stationary with nothing pressed: the selector shows P. */
  parked = true;
  braking = 0;
  odometer = 0;
  onImpact: ((i: Impact) => void) | null = null;

  private readonly up = new Vec3();
  private readonly fwd = new Vec3();
  private readonly left = new Vec3();
  private readonly tmp = new Vec3();
  private readonly tmp2 = new Vec3();
  private readonly force = new Vec3();
  private reverseHold = 0;
  private idleTime = 0;
  private readonly corners: Vec3[];
  private readonly cornerHint: GroundSample[];

  constructor(
    world: World,
    private readonly track: Track,
  ) {
    const h = C.cgHeight;
    const zc = C.cgForward;
    this.body = new Body({ mass: C.mass, linearDamping: 0, angularDamping: 0.06, allowSleep: false });
    this.body.addShape(new Box(new Vec3(0.81, 0.27, 2.14)), new Vec3(0, 0.55 - h, -0.03 - zc));
    this.body.addShape(new Box(new Vec3(0.6, 0.25, 0.95)), new Vec3(0, 1.1 - h, -0.3 - zc));
    this.body.inertia.set(...C.inertia);
    this.body.invInertia.set(1 / C.inertia[0], 1 / C.inertia[1], 1 / C.inertia[2]);
    this.body.updateInertiaWorld(true);
    world.addBody(this.body);

    this.wheels = (['FL', 'FR', 'RL', 'RR'] as const).map((id) => {
      const front = id[0] === 'F';
      const left = id[1] === 'L';
      return {
        id, front, left,
        local: new Vec3(((front ? C.trackFront : C.trackRear) / 2) * (left ? 1 : -1), C.wheelRadius - h, (front ? 1 : -1) * C.frontAxle - zc),
        travel: 0, hubSpeed: 0, deflection: 0, steer: 0, omega: 0, angle: 0, load: 0, contact: false,
        slipX: 0, slipY: 0, slide: 0, ground: newGround(), patch: new Vec3(),
      };
    });

    // Points tested against terrain and guard rails (lower body, bumpers, roof).
    this.corners = [];
    for (const x of [0.82, -0.82]) {
      for (const z of [2.05, 0.7, -0.75, -2.12]) this.corners.push(new Vec3(x * (Math.abs(z) > 2 ? 0.86 : 1), 0.24 - h, z - zc));
      for (const z of [0.25, -0.95]) this.corners.push(new Vec3(x * 0.66, 1.42 - h, z - zc));
    }
    this.cornerHint = this.corners.map(() => newGround());

    this.body.addEventListener('collide', (e: { body: Body; contact: { ni: Vec3; ri: Vec3; rj: Vec3; bi: Body; getImpactVelocityAlongNormal(): number } }) => {
      const c = e.contact;
      const mine = c.bi === this.body;
      const normal = c.ni.clone();
      if (mine) normal.scale(-1, normal);
      const point = this.body.position.vadd(mine ? c.ri : c.rj);
      const speed = Math.abs(c.getImpactVelocityAlongNormal());
      this.onImpact?.({ kind: e.body.mass > 0 ? 'vehicle' : 'object', point, normal, speed, slide: Math.max(0, this.body.velocity.length() - speed), body: e.body });
    });
  }

  /** Place the car on the road at lap distance s, lateral offset d. */
  reset(s: number, d: number): void {
    const p = { x: 0, y: 0, z: 0 };
    this.track.point(s, d, p);
    const q = this.body.quaternion;
    q.setFromAxisAngle(new Vec3(0, 1, 0), this.track.heading(s));
    const pitch = new Quaternion();
    pitch.setFromAxisAngle(new Vec3(1, 0, 0), -Math.atan(this.track.read(this.track.grade, s)));
    q.mult(pitch, q);
    this.body.position.set(p.x, p.y + C.cgHeight + 0.01, p.z);
    this.body.position.vadd(q.vmult(new Vec3(0, 0, C.cgForward)), this.body.position);
    this.body.velocity.setZero();
    this.body.angularVelocity.setZero();
    this.body.force.setZero();
    this.body.torque.setZero();
    this.body.previousPosition.copy(this.body.position);
    this.body.interpolatedPosition.copy(this.body.position);
    this.steerAngle = 0;
    this.speed = 0;
    this.idleTime = 0;
    this.powertrain.select(0);
    // Forget where the old position was on the lap.
    for (const g of [...this.cornerHint, ...this.wheels.map((w) => w.ground)]) g.i = -1;
    for (const w of this.wheels) Object.assign(w, { travel: 0, hubSpeed: 0, deflection: 0, omega: 0, slipX: 0, slipY: 0, slide: 0, steer: 0 });
  }

  /** Ground point between the axles (the origin of the visual model). */
  origin(out: Vec3): Vec3 {
    this.body.quaternion.vmult(this.tmp.set(0, -C.cgHeight, -C.cgForward), out);
    out.vadd(this.body.position, out);
    return out;
  }

  /** Advance forces for one fixed step. Call immediately before world.step(dt). */
  step(dt: number): void {
    const { body, up, fwd, left } = this;
    const q = body.quaternion;
    q.vmult(Vec3.UNIT_Y, up);
    q.vmult(Vec3.UNIT_Z, fwd);
    q.vmult(Vec3.UNIT_X, left);
    const v = body.velocity;
    this.speed = v.dot(fwd);
    const speed = Math.abs(this.speed);
    this.odometer += speed * dt;

    const { throttle, brake } = this.pedals(dt);
    this.steerFrontWheels(dt, speed);

    // Aerodynamic drag.
    const vm = v.length();
    v.scale(-0.5 * 1.2 * C.aero.cdA * vm, this.force);
    body.applyForce(this.force);

    this.suspension(dt);

    const [fl, fr] = this.wheels;
    const yawRate = body.angularVelocity.dot(up);
    const slipBody = Math.atan2(v.dot(left), Math.max(speed, 3));

    // Traction control trims engine torque when a front tyre spins up.
    const spin = Math.max(fl.slipX, fr.slipX);
    const cut = speed > 1.5 ? clamp((spin - 1.15) * 0.75, 0, 0.85) : clamp((spin - 2.2) * 0.35, 0, 0.6);
    const drive = this.powertrain.step(dt, throttle, (fl.omega + fr.omega) / 2, cut);

    // Stability control: compare yaw rate with what the steering asks for.
    let vsc = 0;
    if (speed > 7 && !this.input.handbrake) {
      const mu = this.grip * 0.95;
      const ref = clamp((this.speed * this.steerAngle) / (C.wheelbase * (1 + (speed / 27) ** 2)), (-mu * GRAVITY) / speed, (mu * GRAVITY) / speed);
      const err = yawRate - ref;
      if (Math.abs(err) > 0.1 && Math.sign(err) === Math.sign(yawRate)) vsc = clamp((Math.abs(err) - 0.1) * 5200, 0, 1500) * Math.sign(err);
      if (Math.abs(slipBody) > 0.2) vsc += clamp((Math.abs(slipBody) - 0.2) * 5000, 0, 1200) * Math.sign(yawRate);
    }
    this.stabilityActive = damp(this.stabilityActive, Math.abs(vsc) > 120 || cut > 0.15 ? 1 : 0, 10, dt);

    let abs = false;
    for (const w of this.wheels) {
      const base = brake * (w.front ? C.brakes.front : C.brakes.rear);
      // Turning too hard left (vsc > 0) brakes the outside-right front wheel.
      const help = w.front && (vsc > 0 ? !w.left : w.left) ? Math.abs(vsc) : 0;
      abs = this.tyre(w, dt, w.front ? drive.torque / 2 : 0, w.front ? drive.damping / 2 : 0, base + help, !w.front && this.input.handbrake) || abs;
    }
    this.absActive = damp(this.absActive, abs ? 1 : 0, 18, dt);

    this.bodyContacts();
    this.holdStill(dt, throttle, brake, vm);
  }

  /** Turns raw pedals into throttle/brake, including the brake-to-reverse logic. */
  private pedals(dt: number): { throttle: number; brake: number } {
    const i = this.input;
    const pt = this.powertrain;
    let throttle = i.throttle;
    let brake = i.brake;
    if (pt.gear < 0) {
      // In reverse the pedals swap: "back" accelerates, "forward" brakes.
      if (i.throttle > 0.05 && this.speed > -1) pt.select(1);
      else {
        throttle = i.brake * 0.75;
        brake = i.throttle;
      }
    } else if (i.brake > 0.1 && i.throttle < 0.05 && this.speed < 0.6) {
      this.reverseHold += dt;
      if (this.reverseHold > 0.28 && pt.running) pt.select(-1);
    } else this.reverseHold = 0;
    if (throttle > 0.02 && pt.gear === 0 && pt.running) pt.select(1);
    this.braking = brake;
    return { throttle, brake };
  }

  /**
   * Steering with speed-sensitive lock and Ackermann geometry: the inner wheel
   * follows a tighter circle than the outer one, both about the same centre on the
   * rear-axle line.
   */
  private steerFrontWheels(dt: number, speed: number): void {
    const mu = this.grip;
    // Lock that uses all the tyre at this speed, but not much more.
    const need = (C.wheelbase * mu * 8.4) / Math.max(speed * speed, 1) + C.tyre.peakSlipAngle * 0.82;
    const lock = Math.min(C.steering.maxAngle, need);
    // Aim relative to where the car is actually travelling: natural counter-steer.
    const slip = speed > 5 ? Math.atan2(this.body.velocity.dot(this.left), Math.abs(this.speed)) : 0;
    const assist = this.speed > 5 ? clamp(slip, -0.45, 0.45) * 0.72 : 0;
    const target = clamp(-this.input.steer * lock + assist, -C.steering.maxAngle, C.steering.maxAngle);
    const returning = Math.abs(target) < Math.abs(this.steerAngle);
    this.steerAngle = damp(this.steerAngle, target, (returning ? 9.5 : 6.2) / (1 + speed * 0.012), dt);

    const [fl, fr] = this.wheels;
    if (Math.abs(this.steerAngle) < 1e-4) fl.steer = fr.steer = this.steerAngle;
    else {
      const radius = C.wheelbase / Math.tan(this.steerAngle); // + = centre to the left
      fl.steer = Math.atan(C.wheelbase / (radius - C.trackFront / 2));
      fr.steer = Math.atan(C.wheelbase / (radius + C.trackFront / 2));
    }
  }

  /** Quarter-car models at 240 Hz: tyre spring - hub mass - spring/damper - chassis. */
  private suspension(dt: number): void {
    const { body, up } = this;
    const S = C.suspension;
    const hub = this.tmp;
    const r = this.tmp2;
    const vm = new Vec3();
    const a = C.frontAxle - C.cgForward;
    const frontShare = (C.wheelbase - a) / C.wheelbase;

    for (const w of this.wheels) {
      body.quaternion.vmult(w.local, r);
      body.position.vadd(r, hub);
      hub.vadd(up.scale(w.travel), hub);

      // The tyre envelops short bumps: test three points along the contact patch.
      const g = w.ground;
      this.track.ground(hub.x, hub.z, g);
      let top = g.y;
      const c = Math.cos(w.steer);
      const s = Math.sin(w.steer);
      const hx = this.fwd.x * c + this.left.x * s;
      const hz = this.fwd.z * c + this.left.z * s;
      for (const o of [-0.12, 0.12]) {
        probe.i = g.i;
        this.track.ground(hub.x + hx * o, hub.z + hz * o, probe);
        top = Math.max(top, probe.y - 0.0244);
      }

      body.angularVelocity.cross(r, vm);
      const mount = (vm.x + body.velocity.x) * up.x + (vm.y + body.velocity.y) * up.y + (vm.z + body.velocity.z) * up.z;
      const rest = (C.mass * GRAVITY * (w.front ? frontShare : 1 - frontShare)) / 2;
      const k = w.front ? S.springFront : S.springRear;
      const other = this.wheels[(w.front ? 0 : 2) + (w.left ? 1 : 0)];
      const roll = (w.front ? S.antiRollFront : S.antiRollRear) * (w.travel - other.travel);

      const h = dt / 2;
      let y = w.travel;
      let vh = w.hubSpeed;
      let sum = 0;
      let load = 0;
      for (let n = 0; n < 2; n++) {
        const gap = (hub.y + (y - w.travel) * up.y - top) * g.ny;
        const defl = clamp(C.wheelRadius - gap, 0, 0.09);
        const ft = defl > 0 ? Math.max(0, S.tyreStiffness * defl + S.tyreDamping * clamp((defl - w.deflection) / h, -2, 2)) : 0;
        w.deflection = defl;
        const rel = vh - mount;
        const damper = rel > 0 ? (w.front ? S.bumpFront : S.bumpRear) : w.front ? S.reboundFront : S.reboundRear;
        let fs = rest + k * y + roll + damper * clamp(rel, -2.5, 2.5);
        // Progressive rubber stops at both ends of the travel.
        const over = y - S.bumpTravel * 0.62;
        if (over > 0) fs += 52000 * over + 950000 * over * over;
        fs = Math.max(0, fs);
        vh += ((ft - fs) / C.unsprungMass) * h;
        y += (vh - mount) * h;
        if (y < -S.droopTravel) {
          y = -S.droopTravel;
          vh = mount;
          fs = 0;
        } else if (y > S.bumpTravel + 0.04) {
          y = S.bumpTravel + 0.04;
          vh = Math.min(vh, mount);
        }
        sum += fs / 2;
        load += ft / 2;
      }
      w.travel = y;
      w.hubSpeed = vh;
      w.load = load;
      w.contact = load > 20;
      up.scale(sum, this.force);
      body.applyForce(this.force, r);
      w.patch.set(hub.x, top, hub.z);
    }
  }

  /** Tyre forces and wheel spin for one corner. Returns true while ABS is cycling. */
  private tyre(w: WheelState, dt: number, drive: number, driveDamp: number, brake: number, locked: boolean): boolean {
    const { body } = this;
    const R = C.wheelRadius;
    const T = C.tyre;
    const g = w.ground;
    w.angle = wrap(w.angle + w.omega * dt, Math.PI * 2);
    if (!w.contact) {
      const I = C.wheelInertia + (w.front ? 0.6 : 0);
      w.omega += (dt * drive) / (I + dt * driveDamp);
      const b = ((brake + (locked ? C.brakes.handbrake : 0)) * dt) / I;
      w.omega = Math.abs(w.omega) <= b ? 0 : w.omega - Math.sign(w.omega) * b;
      w.slipX = w.slipY = w.slide = 0;
      return false;
    }

    // Wheel axes projected onto the ground plane.
    const c = Math.cos(w.steer);
    const s = Math.sin(w.steer);
    const f = this.tmp.set(this.fwd.x * c + this.left.x * s, this.fwd.y * c + this.left.y * s, this.fwd.z * c + this.left.z * s);
    const dn = f.x * g.nx + f.y * g.ny + f.z * g.nz;
    f.set(f.x - g.nx * dn, f.y - g.ny * dn, f.z - g.nz * dn);
    f.normalize();
    const lx = g.ny * f.z - g.nz * f.y;
    const ly = g.nz * f.x - g.nx * f.z;
    const lz = g.nx * f.y - g.ny * f.x;

    const r = this.tmp2;
    w.patch.vsub(body.position, r);
    const av = body.angularVelocity;
    const vx = body.velocity.x + av.y * r.z - av.z * r.y;
    const vy = body.velocity.y + av.z * r.x - av.x * r.z;
    const vz = body.velocity.z + av.x * r.y - av.y * r.x;
    const vLong = vx * f.x + vy * f.y + vz * f.z;
    const vLat = vx * lx + vy * ly + vz * lz;
    const ref = Math.max(Math.abs(vLong), 2.6);

    const surf = SURFACES[g.kind];
    const nominal = (C.mass * GRAVITY) / 4;
    // Standing water: grip falls away above ~75 km/h when it is really wet.
    const plane = g.kind === 'asphalt' ? 1 - 0.3 * this.wetness * clamp((Math.abs(vLong) - 20) / 22) : 1;
    const mu = T.mu * surf.mu * (g.kind === 'asphalt' ? this.grip : 1 - (1 - WET[g.kind]) * this.wetness) * plane * (1 - T.loadSensitivity * clamp(w.load / nominal - 1, -0.6, 1.4));
    const peak = mu * w.load;

    // Lateral slip builds over a short relaxation length.
    const target = -vLat / ref / Math.tan(T.peakSlipAngle);
    w.slipY += (target - w.slipY) * (1 - Math.exp((-(Math.abs(vLong) + 3) * dt) / 0.28));
    const sy = clamp(w.slipY, -6, 6);

    const long = (omega: number): number => {
      const sx = (omega * R - vLong) / ref / T.peakSlipRatio;
      const m = Math.sqrt(sx * sx + sy * sy);
      return m < 1e-6 ? 0 : (peak * T.longitudinal * magic(m) * sx) / m;
    };

    let holding = brake + (locked ? C.brakes.handbrake : 0) + surf.roll * w.load * R;
    let abs = false;
    // ABS holds the tyre at the top of its curve instead of letting it lock.
    if (!locked && Math.abs(vLong) > 2) {
      const cap = peak * T.longitudinal * R * 0.985 + Math.abs(drive);
      if (holding > cap) {
        holding = cap;
        abs = brake > 200;
      }
    }

    // Implicit solve for the new wheel speed: I·(ω₁−ω)/dt = drive − brake − R·Fx(ω₁).
    const I = (C.wheelInertia + (w.front ? 0.9 : 0)) / dt + driveDamp;
    const net = (o: number) => I * (o - w.omega) - drive + R * long(o);
    const g0 = net(0);
    let omega = 0;
    if (Math.abs(g0) > holding) {
      const sign = g0 < 0 ? 1 : -1;
      const h = (o: number) => net(o) + sign * holding;
      let lo = 0;
      let hi = w.omega + ((sign * (Math.abs(drive) + R * peak * T.longitudinal + holding)) / I) * 1.05 + sign;
      if (sign * hi < 0) hi = sign;
      for (let n = 0; n < 24; n++) {
        const mid = (lo + hi) / 2;
        if (h(mid) * sign < 0) lo = mid;
        else hi = mid;
      }
      omega = (lo + hi) / 2;
    }
    w.omega = omega;

    const sx = (omega * R - vLong) / ref / T.peakSlipRatio;
    const m = Math.sqrt(sx * sx + sy * sy);
    const mag = m < 1e-6 ? 0 : (peak * magic(m)) / m;
    const fx = mag * sx * T.longitudinal;
    let fy = mag * sy;
    // Never push harder sideways than needed to stop the slide this step.
    const stop = (Math.abs(vLat) * C.mass * 0.25) / dt;
    fy = clamp(fy, -stop - peak * 0.35, stop + peak * 0.35);
    w.slipX = clamp(sx, -9, 9);
    w.slide = m > 0.8 ? Math.hypot(omega * R - vLong, vLat) * clamp((m - 0.8) / 0.7) : 0;

    this.force.set(f.x * fx, f.y * fx, f.z * fx);
    body.applyForce(this.force, r);
    // Lateral force acts at the roll centre, a little above the road.
    const rc = C.suspension.rollCentre;
    r.set(r.x + this.up.x * rc, r.y + this.up.y * rc, r.z + this.up.z * rc);
    this.force.set(lx * fy, ly * fy, lz * fy);
    body.applyForce(this.force, r);
    return abs;
  }

  /** Bodywork against terrain (bottoming out, roll-overs) and against rails. */
  private bodyContacts(): void {
    const { body } = this;
    const v = body.velocity;
    const av = body.angularVelocity;
    const r = this.tmp;
    for (let n = 0; n < this.corners.length; n++) {
      body.quaternion.vmult(this.corners[n], r);
      const px = body.position.x + r.x;
      const py = body.position.y + r.y;
      const pz = body.position.z + r.z;
      const g = this.track.ground(px, pz, this.cornerHint[n]);
      const vx = v.x + av.y * r.z - av.z * r.y;
      const vy = v.y + av.z * r.x - av.x * r.z;
      const vz = v.z + av.x * r.y - av.y * r.x;

      const pen = (g.y - py) * g.ny;
      if (pen > 0) {
        const vn = vx * g.nx + vy * g.ny + vz * g.nz;
        const fn = Math.max(0, 95000 * Math.min(pen, 0.4) - 5200 * vn);
        const slide = Math.hypot(vx, vy, vz) + 1e-3;
        const fr = -Math.min(0.45 * fn, slide * 900) / slide;
        this.force.set(g.nx * fn + vx * fr, g.ny * fn + vy * fr, g.nz * fn + vz * fr);
        body.applyForce(this.force, r);
        if (vn < -1.2) this.onImpact?.({ kind: 'ground', point: new Vec3(px, py, pz), normal: new Vec3(g.nx, g.ny, g.nz), speed: -vn, slide, body: null });
      }

      const side = g.d > 0 ? 1 : -1;
      const over = Math.abs(g.d) - this.track.limit(g.s, side);
      if (over <= 0 || over > 2.5 || py - g.y > 0.95) continue;
      // Impulse response against the rail line; no joints to snag on.
      const nx = -side * this.track.tz[g.i];
      const nz = side * this.track.tx[g.i];
      const vn = vx * nx + vz * nz;
      const rn = r.z * nx - r.x * nz;
      const inv = 1 / C.mass + (rn * rn) / C.inertia[1];
      const push = Math.max(0, -vn * 1.12) + Math.min(over, 0.25) * 5;
      const j = push / inv / 2;
      const tx = this.track.tx[g.i];
      const tz = this.track.tz[g.i];
      const vt = vx * tx + vz * tz;
      const jt = -Math.sign(vt) * Math.min(0.22 * j, Math.abs(vt) * C.mass * 0.2);
      this.force.set(nx * j + tx * jt, 0, nz * j + tz * jt);
      body.applyImpulse(this.force, r);
      if (vn < -0.25 || Math.abs(vt) > 2)
        this.onImpact?.({ kind: 'rail', point: new Vec3(px, py + 0.25, pz), normal: new Vec3(nx, 0, nz), speed: Math.max(0, -vn), slide: Math.abs(vt), body: null });
    }
  }

  /** Parking pawl: removes the last creep so a stopped car really stays put. */
  private holdStill(dt: number, throttle: number, brake: number, vm: number): void {
    const idle = throttle < 0.02 && this.input.throttle < 0.02;
    this.idleTime = idle && vm < 0.7 ? this.idleTime + dt : 0;
    const grounded = this.wheels.every((w) => w.contact);
    if (grounded && idle && (vm < 0.35 || this.idleTime > 0.4) && (brake > 0 || this.idleTime > 0.25)) {
      const k = Math.exp(-14 * dt);
      const { velocity: v, angularVelocity: a } = this.body;
      v.x *= k;
      v.z *= k;
      a.y *= k;
      // Cancel the downhill pull while held.
      const f = this.body.force;
      if (vm < 0.12) f.x = f.z = 0;
    }
    if (this.idleTime > 0.9 && this.powertrain.gear !== 0) this.powertrain.select(0);
    this.parked = this.powertrain.gear === 0;
  }

  /** Off the asphalt with this many wheels. */
  get wheelsOff(): number {
    return this.wheels.filter((w) => Math.abs(w.ground.d) > ROAD.paved).length;
  }
}

const probe = newGround();
