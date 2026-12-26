import type { World } from 'cannon-es';
import { Object3D, Quaternion, SpotLight, Vector3, type CanvasTexture, type Color, type Scene } from 'three';
import { COROLLA as C, POWERTRAIN, QUALITY, type QualityId } from '../config';
import { clamp, damp, lerp } from '../core/math';
import type { Track } from '../world/Track';
import { applyPaint, canvasTexture, type PaintSpec } from './body/materials';
import { DamageModel } from './DamageModel';
import { DoorSystem } from './DoorSystem';
import { GAUGE, WHEEL_IDS, type CarRig } from './rig';
import { VehiclePhysics, type Impact } from './VehiclePhysics';
import { WIPERS, WindscreenRain } from './WindscreenRain';

/** Low-beam pattern: bright band under a sharp, slightly kinked cut-off. */
const beamTexture = (): CanvasTexture =>
  canvasTexture(256, 256, (c) => {
    c.fillStyle = '#000';
    c.fillRect(0, 0, 256, 256);
    const g = c.createLinearGradient(0, 112, 0, 256);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.16, '#b9b9b9');
    g.addColorStop(0.5, '#3a3a3a');
    g.addColorStop(1, '#0c0c0c');
    c.filter = 'blur(5px)';
    c.fillStyle = g;
    c.beginPath();
    c.moveTo(0, 126);
    c.lineTo(130, 124);
    c.lineTo(256, 106);
    c.lineTo(256, 256);
    c.lineTo(0, 256);
    c.fill();
    c.filter = 'none';
    const v = c.createRadialGradient(128, 128, 40, 128, 128, 128);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(1, 'rgba(0,0,0,.96)');
    c.fillStyle = v;
    c.fillRect(0, 0, 256, 256);
  });

/**
 * The player's Corolla: ties the physics body to the visual rig and owns every
 * interactive part (doors, lamps, wipers, steering wheel, gauges, levers, dents).
 */
export class Vehicle {
  readonly physics: VehiclePhysics;
  readonly doors: DoorSystem;
  readonly damage: DamageModel;
  readonly root: Object3D;

  /** 1 = as new, 0 = undriveable. */
  condition = 1;
  /** null = automatic (dusk sensor), otherwise forced by the driver. */
  lightSwitch: boolean | null = null;
  lightsOn = false;
  hazard = false;
  horn = false;
  wiperRate = 0;
  onImpact: ((i: Impact) => void) | null = null;

  /** Rendered pose, interpolated between physics steps. */
  readonly position = new Vector3();
  readonly quaternion = new Quaternion();
  readonly forward = new Vector3(0, 0, 1);
  readonly left = new Vector3(1, 0, 0);
  readonly velocity = new Vector3();
  /** Smoothed acceleration in car axes (x left, z forward), m/s². */
  readonly accel = new Vector3();

  private readonly prevP = new Vector3();
  private readonly prevQ = new Quaternion();
  private readonly nextP = new Vector3();
  private readonly nextQ = new Quaternion();
  private readonly lastV = new Vector3();
  private readonly beams: SpotLight[] = [];
  private wiper = 0;
  private readonly drops: WindscreenRain | null;
  private clock = 0;
  private blink = 0;
  private needle = { speed: 0, rpm: 0 };
  private lever = { hand: 0, sel: 0.25, gas: 0, brake: 0 };

  constructor(
    world: World,
    track: Track,
    readonly rig: CarRig,
    scene: Scene,
    quality: QualityId,
  ) {
    this.physics = new VehiclePhysics(world, track);
    this.physics.onImpact = (i) => this.absorb(i);
    this.doors = new DoorSystem(rig.doors);
    this.damage = new DamageModel(rig.deformable);
    this.root = rig.root;
    scene.add(this.root);
    this.drops = rig.windscreen ? new WindscreenRain(rig.windscreen) : null;
    if (this.drops) this.root.add(this.drops.mesh);

    const shadows = QUALITY[quality].headlightShadows;
    for (const x of shadows ? [0.58, -0.58] : [0]) {
      // Patterned beams need a shadow pass, so only the high tier pays for them.
      const beam = new SpotLight('#ffe9c8', 0, 95, shadows ? 0.62 : 0.5, shadows ? 0.35 : 0.85, 1.75);
      beam.position.set(x, 0.7, 2.12);
      beam.target.position.set(x * 1.4, shadows ? 0.7 : -0.55, 24);
      if (shadows) {
        beam.castShadow = true;
        beam.shadow.mapSize.set(512, 512);
        beam.shadow.camera.near = 0.6;
        beam.shadow.camera.far = 60;
        beam.shadow.bias = -0.0008;
        beam.map = beamTexture();
      }
      this.root.add(beam, beam.target);
      this.beams.push(beam);
    }
  }

  setPaint(spec: PaintSpec): void {
    for (const p of this.rig.paint) applyPaint(p, spec);
  }

  /** Put the car back on the road in lane, wheels straight, at rest. */
  reset(s: number, d: number, repair: boolean): void {
    this.physics.reset(s, d);
    if (repair) {
      this.condition = 1;
      this.damage.repair();
      this.doors.shutAll(true);
    }
    this.lastV.set(0, 0, 0);
    this.accel.set(0, 0, 0);
    this.capture();
    this.prevP.copy(this.nextP);
    this.prevQ.copy(this.nextQ);
    this.present(1);
  }

  private absorb(i: Impact): void {
    if (i.speed > 1.4) {
      const loss = i.kind === 'ground' ? 0.004 : 0.0105;
      this.condition = clamp(this.condition - (i.speed - 1.4) * loss);
      if (i.kind !== 'ground') {
        // The hit is known in physics space, the panels live on the drawn car, which can
        // be a frame behind: go through car-local coordinates so dents land on target.
        const b = this.physics.body;
        const toCar = new Quaternion(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w).invert();
        const p = new Vector3(i.point.x - b.position.x, i.point.y - b.position.y, i.point.z - b.position.z).applyQuaternion(toCar);
        p.add(new Vector3(0, C.cgHeight, C.cgForward));
        const n = new Vector3(i.normal.x, i.normal.y, i.normal.z).applyQuaternion(toCar);
        this.root.updateWorldMatrix(true, false);
        this.damage.hit(this.root.localToWorld(p), n.applyQuaternion(this.root.quaternion), i.speed);
      }
    }
    this.onImpact?.(i);
  }

  /** Forces for one physics step; call before world.step. */
  fixedStep(dt: number): void {
    this.prevP.copy(this.nextP);
    this.prevQ.copy(this.nextQ);
    this.physics.step(dt);
  }

  private capture(): void {
    const b = this.physics.body;
    this.nextP.set(b.position.x, b.position.y, b.position.z);
    this.nextQ.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
  }

  /** After world.step: read back the new pose and measure acceleration. */
  afterStep(dt: number): void {
    this.capture();
    const v = this.physics.body.velocity;
    const a = new Vector3(v.x, v.y, v.z).sub(this.lastV).divideScalar(dt);
    this.lastV.set(v.x, v.y, v.z);
    a.applyQuaternion(this.nextQ.clone().invert());
    a.clampLength(0, 60);
    this.accel.lerp(a, 1 - Math.exp(-14 * dt));
    this.doors.update(dt, this.accel.x, this.accel.z, this.physics.speed);
    this.damage.update(dt);
  }

  private present(alpha: number): void {
    this.quaternion.slerpQuaternions(this.prevQ, this.nextQ, alpha);
    this.position.lerpVectors(this.prevP, this.nextP, alpha);
    // The physics origin is the centre of mass; the model's is on the ground.
    this.position.add(new Vector3(0, -C.cgHeight, -C.cgForward).applyQuaternion(this.quaternion));
    this.root.position.copy(this.position);
    this.root.quaternion.copy(this.quaternion);
    this.forward.set(0, 0, 1).applyQuaternion(this.quaternion);
    this.left.set(1, 0, 0).applyQuaternion(this.quaternion);
    const v = this.physics.body.velocity;
    this.velocity.set(v.x, v.y, v.z);
  }

  /**
   * Per-frame visuals.
   * @param alpha interpolation between the last two steps
   * @param sky night 0–1, rain 0–1, exposure, ambient light and camera position
   */
  render(dt: number, alpha: number, sky: { night: number; rain: number; exposure: number; ambient: Color; eye: Vector3; closeUp: boolean }): void {
    const { night, rain } = sky;
    this.clock += dt;
    this.present(alpha);
    const { rig, physics: ph } = this;
    const pt = ph.powertrain;
    if (rig.cabinDetail) rig.cabinDetail.visible = sky.closeUp || this.doors.openIds.length > 0;

    ph.wheels.forEach((w, i) => {
      const r = rig.wheels[WHEEL_IDS[i]];
      r.hub.position.y = C.wheelRadius + w.travel;
      r.hub.rotation.y = w.steer;
      r.spin.rotation.x = w.angle;
    });

    // Steering wheel follows the road wheels through the 16:1 rack.
    if (rig.steeringWheel) rig.steeringWheel.rotation.z = ph.steerAngle * C.steering.ratio;

    const kmh = Math.abs(ph.speed) * 3.6;
    this.needle.speed = damp(this.needle.speed, kmh, 12, dt);
    this.needle.rpm = damp(this.needle.rpm, pt.rpm, 16, dt);
    const dial = (v: number, max: number) => GAUGE.sweep / 2 - clamp(v / max) * GAUGE.sweep;
    if (rig.speedNeedle) rig.speedNeedle.rotation.z = dial(this.needle.speed, GAUGE.maxKmh);
    if (rig.rpmNeedle) rig.rpmNeedle.rotation.z = dial(this.needle.rpm, GAUGE.maxRpm);

    const L = this.lever;
    L.hand = damp(L.hand, ph.input.handbrake || ph.parked ? 1 : 0, 12, dt);
    L.sel = damp(L.sel, pt.gear === 0 ? 0.27 : pt.gear < 0 ? 0.13 : -0.13, 10, dt);
    L.gas = damp(L.gas, ph.input.throttle, 18, dt);
    L.brake = damp(L.brake, ph.braking, 18, dt);
    if (rig.handbrakeLever) rig.handbrakeLever.rotation.x = -0.52 * L.hand;
    if (rig.selector) rig.selector.rotation.x = L.sel;
    if (rig.throttlePedal) rig.throttlePedal.rotation.x = -0.26 * L.gas;
    if (rig.brakePedal) rig.brakePedal.rotation.x = -0.24 * L.brake;

    // Lamps -----------------------------------------------------------------------
    const powered = pt.running || pt.cranking > 0;
    this.lightsOn = this.lightSwitch ?? (night > 0.25 || rain > 0.3);
    const on = this.lightsOn && powered && this.condition > 0.12;
    const set = (list: { emissiveIntensity: number }[], v: number) => list.forEach((m) => (m.emissiveIntensity = v));
    // Lamps are bright relative to the scene the eye has adapted to.
    const k = 1 / sky.exposure ** 0.85;
    set(rig.lamps.head, on ? 9 * k : 0);
    set(rig.lamps.tail, ((on ? 0.5 : 0) + (ph.braking > 0.05 && powered ? 3 : 0)) * k);
    set(rig.lamps.reverse, pt.gear < 0 ? 2 * k : 0);
    this.blink = this.hazard ? (this.blink + dt * 1.45) % 1 : 0;
    const lit = this.hazard && this.blink < 0.5 ? 3.4 * k : 0;
    set(rig.lamps.left, lit);
    set(rig.lamps.right, lit);
    const strength = on ? lerp(500, this.beams.length > 1 ? 5200 : 3600, night) : 0;
    for (const b of this.beams) {
      b.intensity = damp(b.intensity, strength, 12, dt);
      b.visible = b.intensity > 5;
    }

    // Wipers: intermittent in drizzle, continuous in heavy rain -----------------------
    this.wiperRate = powered && rain > 0.08 ? (rain > 0.5 ? 1.1 : 0.55) : 0;
    const cycle = this.wiperRate > 0.8 ? 1 : 2.1;
    if (this.wiperRate > 0 || this.wiper > 0) {
      this.wiper += dt * Math.max(this.wiperRate, 0.55);
      if (this.wiper >= cycle) this.wiper = this.wiperRate > 0 ? this.wiper - cycle : 0;
    }
    const sweep = this.wiper < 1 ? 0.5 - 0.5 * Math.cos(this.wiper * Math.PI * 2) : 0;
    rig.wipers.forEach((w, i) => (w.rotation.z = -sweep * WIPERS[i].sweep));
    this.drops?.update(this.clock, rain, this.wiper, cycle, this.wiperRate, sky.ambient, sky.eye);
  }

  /** World position of a point given in car space. */
  toWorld(p: Vector3, out = new Vector3()): Vector3 {
    return out.copy(p).applyQuaternion(this.quaternion).add(this.position);
  }

  get rpmFraction(): number {
    return clamp(this.physics.powertrain.rpm / POWERTRAIN.limiterRpm);
  }
}
