import { Body, Box, NaiveBroadphase, Vec3, World } from 'cannon-es';
import { Box3, Matrix4, Ray, Raycaster, Scene, Vector2, Vector3 } from 'three';
import { AudioManager } from '../audio/AudioManager';
import { PAINTS, QUALITY, STEP, type QualityId } from '../config';
import { LevelManager, START_S, findGates, loadProgress, saveProgress, type Progress } from '../gameplay/LevelManager';
import { ScoreSystem, type Popup } from '../gameplay/ScoreSystem';
import { InputManager, type Action } from '../input/InputManager';
import { CameraRig } from '../render/CameraRig';
import { RenderPipeline } from '../render/RenderPipeline';
import { loadCorolla } from '../vehicle/CorollaModel';
import type { Impact } from '../vehicle/VehiclePhysics';
import { Vehicle } from '../vehicle/Vehicle';
import type { DoorId } from '../vehicle/rig';
import { Particles, Rain, SkidMarks } from '../world/Effects';
import { Environment, type SkyState } from '../world/Environment';
import { Ground } from '../world/Ground';
import { Roadside } from '../world/Roadside';
import { loadWorldTextures } from '../world/textures';
import { ROAD, Track } from '../world/Track';
import { PLAYER_GROUP, TRAFFIC_GROUP, Traffic } from '../world/Traffic';
import { Vegetation, type TreeSpot } from '../world/Vegetation';
import { clamp, damp, lerp, wrapDelta } from './math';
import { Store, type Phase, type UiState } from './store';

const MAX_TRAFFIC = 18;
const STATIC_GROUP = 4;
const LANE = -ROAD.lane / 2;

const readSetting = (k: string): string | null => {
  try {
    return localStorage.getItem(`e120.${k}`);
  } catch {
    return null;
  }
};
const writeSetting = (k: string, v: string): void => {
  try {
    localStorage.setItem(`e120.${k}`, v);
  } catch {
    // Storage blocked: the setting just does not persist.
  }
};

/** A sensible first guess; frame-time scaling takes over from there. */
export function pickQuality(): QualityId {
  const forced = new URLSearchParams(location.search).get('quality') ?? readSetting('quality');
  if (forced && forced in QUALITY) return forced as QualityId;
  const coarse = window.matchMedia('(pointer: coarse)').matches;
  const cores = navigator.hardwareConcurrency || 4;
  const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 8;
  if (coarse) return cores >= 8 && memory >= 6 ? 'medium' : 'low';
  return cores >= 8 ? 'high' : 'medium';
}

/**
 * Composition root. Owns the fixed-step loop and the phase machine, and is the only
 * place where the systems (vehicle, traffic, world, audio, score, UI) meet.
 */
export class GameManager {
  readonly store: Store;
  readonly input = new InputManager();
  readonly audio = new AudioManager();
  /** Called every rendered frame with values the HUD animates directly. */
  readonly frameListeners = new Set<(f: { kmh: number; rpm: number; time: number }) => void>();
  onHover: ((h: { label: string; x: number; y: number } | null) => void) | null = null;

  private readonly pipeline: RenderPipeline;
  private readonly scene = new Scene();
  private readonly world = new World({ gravity: new Vec3(0, -9.82, 0) });
  private readonly score = new ScoreSystem();
  private readonly progress: Progress = loadProgress();
  private track!: Track;
  private environment!: Environment;
  private ground!: Ground;
  private vegetation!: Vegetation;
  private roadside!: Roadside;
  private traffic!: Traffic;
  private vehicle!: Vehicle;
  private cameras!: CameraRig;
  private levels!: LevelManager;
  private particles!: Particles;
  private skids!: SkidMarks;
  private rain!: Rain;
  private readonly treeBodies: Body[] = [];
  private readonly doorBoxes = new Map<DoorId, Box3>();

  private raf = 0;
  private last = 0;
  private acc = 0;
  private time = 0;
  private uiClock = 0;
  private treeClock = 0;
  private alive = true;
  private wetness = 0;
  private rainNow = 0;
  private scrape = 0;
  private offroadFor = 0;
  private stuckFor = 0;
  private chimeIn = 0;
  private lightning = 12;
  private tickPhase = false;
  private levelTime = 0;
  private exposure = 1;
  private readonly spots: TreeSpot[] = [];
  private readonly here = new Vec3();
  private readonly cleanup: (() => void)[] = [];

  constructor(
    private readonly host: HTMLElement,
    private readonly canvas: HTMLCanvasElement,
  ) {
    const quality = pickQuality();
    const paint = PAINTS.find((p) => p.id === readSetting('paint')) ?? PAINTS[0];
    this.store = new Store({
      phase: 'loading', loading: { progress: 0, label: 'Starting up' }, error: '',
      level: Math.min(this.progress.unlocked, 5), unlocked: this.progress.unlocked, best: this.progress.best,
      paint: paint.id, quality, muted: readSetting('muted') === '1', touch: this.input.touch, camera: 'showroom',
      timeLeft: 0, clockRunning: false, score: 0, multiplier: 1, precision: 0, gate: null,
      engine: 'off', gear: 'P', kmh: 0, stopped: true, condition: 1, doors: [], lights: false, handbrake: false, abs: false, stability: false,
      hint: '', popups: [], results: null,
    });
    this.audio.muted = this.store.get().muted;
    this.pipeline = new RenderPipeline(canvas, quality);
    this.world.broadphase = new NaiveBroadphase();
    this.world.defaultContactMaterial.friction = 0.25;
    this.world.defaultContactMaterial.restitution = 0.12;
    (this.world.solver as unknown as { iterations: number }).iterations = 12;
  }

  // ── Loading ─────────────────────────────────────────────────────────────────────

  async load(): Promise<void> {
    const step = async (progress: number, label: string) => {
      this.store.set({ loading: { progress, label } });
      // Two frames so the label is painted before the next blocking chunk.
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
      if (!this.alive) throw new Error('disposed');
    };
    const { renderer } = this.pipeline;
    const quality = this.store.get().quality;
    const q = QUALITY[quality];

    await step(0.04, 'Loading textures');
    await document.fonts?.load('700 40px "Overpass Variable"').catch(() => null);
    const tex = await loadWorldTextures(Math.min(8, renderer.capabilities.getMaxAnisotropy()));

    await step(0.16, 'Surveying the road');
    this.track = new Track();
    const village: [number, number] = [this.track.length - 250, 330];
    this.cameras = new CameraRig(this.track);
    this.pipeline.attach(this.scene, this.cameras.camera);
    this.environment = new Environment(renderer, this.scene, quality);
    await this.environment.loadHDRI();
    this.ground = new Ground(this.scene, this.track, tex, village, quality === 'low');

    await step(0.3, 'Planting trees');
    this.vegetation = new Vegetation(this.scene, this.track, tex, renderer, quality, village);
    const gates = findGates(this.track);
    this.levels = new LevelManager(this.track, gates);
    this.roadside = new Roadside(this.scene, this.track, tex, village, gates);

    await step(0.44, 'Assembling the Corolla');
    const paint = PAINTS.find((p) => p.id === this.store.get().paint) ?? PAINTS[0];
    const rig = await loadCorolla(renderer, paint, q.carDetail, (f) => this.store.set({ loading: { progress: 0.44 + f * 0.2, label: 'Loading the car model' } }));
    this.vehicle = new Vehicle(this.world, this.track, rig, this.scene, quality);
    this.vehicle.physics.body.collisionFilterGroup = PLAYER_GROUP;
    this.vehicle.physics.body.collisionFilterMask = TRAFFIC_GROUP | STATIC_GROUP;

    await step(0.68, 'Putting traffic on the road');
    this.traffic = new Traffic(this.scene, this.world, this.track, MAX_TRAFFIC, [0.13, 0.1, 0.085][q.carDetail - 1]);
    this.particles = new Particles(this.scene, q.particles);
    this.skids = new SkidMarks(this.scene);
    this.rain = new Rain(this.scene, q.rainDrops);
    this.addObstacles();

    await step(0.78, 'Tuning the engine');
    await this.audio.prepare((f) => this.store.set({ loading: { progress: 0.78 + f * 0.14, label: 'Tuning the engine' } }));

    await step(0.94, 'Warming up');
    this.wire();
    this.prepareLevel(this.store.get().level);
    this.resize();
    this.cameras.set('showroom');
    this.cameras.snap();
    this.present(0.016, 1);
    await step(1, 'Ready');
    this.setPhase('menu');
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
    if (new URLSearchParams(location.search).has('debug')) (window as unknown as { __game: GameManager }).__game = this;
  }

  /** Fixed scenery gets permanent colliders; trees share a small moving pool. */
  private addObstacles(): void {
    const opts = { mass: 0, collisionFilterGroup: STATIC_GROUP, collisionFilterMask: PLAYER_GROUP };
    for (const o of this.roadside.obstacles) {
      const b = new Body({ ...opts, shape: new Box(new Vec3(o.hx, o.hy, o.hz)) });
      b.position.set(o.x, o.y, o.z);
      b.quaternion.setFromAxisAngle(Vec3.UNIT_Y, o.turn);
      this.world.addBody(b);
    }
    for (let i = 0; i < 8; i++) {
      const b = new Body({ ...opts, shape: new Box(new Vec3(0.24, 2.5, 0.24)) });
      b.position.set(0, -900, 0);
      this.world.addBody(b);
      this.treeBodies.push(b);
    }
    for (const d of this.vehicle.rig.doors) {
      const box = new Box3();
      const inv = new Matrix4();
      d.pivot.updateWorldMatrix(true, true);
      inv.copy(d.pivot.matrixWorld).invert();
      d.pivot.traverse((c) => {
        const g = (c as { geometry?: { boundingBox: Box3 | null; computeBoundingBox(): void } }).geometry;
        if (!g) return;
        g.computeBoundingBox();
        box.union(g.boundingBox!.clone().applyMatrix4(new Matrix4().multiplyMatrices(inv, c.matrixWorld)));
      });
      this.doorBoxes.set(d.id, box);
    }
  }

  private wire(): void {
    const { vehicle: car, audio, score } = this;
    this.input.onTouchMode = () => this.store.set({ touch: true });
    this.cleanup.push(this.input.onAction((a) => this.act(a)));
    car.onImpact = (i) => this.impact(i);
    car.physics.powertrain.onStart = () => this.store.set({ engine: 'on' });
    car.doors.onEvent = (e, door, force) => {
      const at = car.toWorld(door.latch);
      const boot = door.id === 'BOOT';
      if (e === 'open') audio.play('doorOpen', { at, gain: 0.95, rate: boot ? 0.86 : 1 });
      else audio.play(boot ? 'bootClose' : 'doorClose', { at, gain: 0.55 + force * 0.6, rate: 0.94 + Math.random() * 0.1 });
    };
    this.roadside.onConeHit = () => {
      if (this.store.get().phase !== 'driving') return;
      score.cone();
      audio.play('cone', { at: car.toWorld(new Vector3(0, 0.3, 2)), gain: 0.9, rate: 0.9 + Math.random() * 0.25 });
    };
    this.traffic.onHonk = (c) => audio.play('horn', { at: c.mesh.position.clone(), gain: 0.9, rate: c.kind === 'van' ? 0.84 : 1.06 });
    score.onPopup = (p) => this.popup(p);

    const on = <T extends EventTarget>(t: T, type: string, fn: (e: never) => void) => {
      t.addEventListener(type, fn as EventListener);
      this.cleanup.push(() => t.removeEventListener(type, fn as EventListener));
    };
    on(document, 'visibilitychange', () => {
      if (document.hidden) {
        if (this.store.get().phase === 'driving') this.pause();
        audio.suspend();
      } else if (this.store.get().phase !== 'paused') audio.resume();
    });
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(this.host);
    this.cleanup.push(() => ro.disconnect());
    on(this.canvas, 'webglcontextlost', (e: Event) => {
      e.preventDefault();
      this.store.set({ phase: 'error', error: 'The graphics context was lost. Reload the page to carry on.' });
    });
    this.bindPointer(on);
  }

  // ── Pointer: drag to look, click a door to work it ──────────────────────────────────

  private bindPointer(on: <T extends EventTarget>(t: T, type: string, fn: (e: never) => void) => void): void {
    let id = -1;
    let x = 0;
    let y = 0;
    let moved = 0;
    on(this.canvas, 'pointerdown', (e: PointerEvent) => {
      if (id !== -1) return;
      id = e.pointerId;
      x = e.clientX;
      y = e.clientY;
      moved = 0;
      this.canvas.setPointerCapture(id);
    });
    on(this.canvas, 'pointermove', (e: PointerEvent) => {
      if (e.pointerId === id) {
        const h = this.host.clientHeight || 1;
        moved += Math.abs(e.clientX - x) + Math.abs(e.clientY - y);
        if (moved > 6) {
          this.cameras.drag((e.clientX - x) / h, (e.clientY - y) / h);
          this.onHover?.(null);
        }
        x = e.clientX;
        y = e.clientY;
      } else if (e.pointerType === 'mouse') {
        const door = this.doorAt(e.clientX, e.clientY);
        this.canvas.style.cursor = door ? 'pointer' : '';
        const open = door && this.vehicle.doors.openIds.includes(door.id);
        this.onHover?.(door ? { label: `${open ? 'Shut' : 'Open'} ${door.label.toLowerCase()}`, x: e.clientX, y: e.clientY } : null);
      }
    });
    const up = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      id = -1;
      if (e.type === 'pointerup' && moved <= 6) {
        this.audio.unlock();
        const door = this.doorAt(e.clientX, e.clientY);
        if (door) this.useDoor(door.id);
      }
    };
    on(this.canvas, 'pointerup', up);
    on(this.canvas, 'pointercancel', up);
    on(this.canvas, 'pointerleave', () => this.onHover?.(null));
  }

  private readonly caster = new Raycaster();

  /** The door under the pointer, if it faces the camera and the car is slow. */
  private doorAt(cx: number, cy: number): { id: DoorId; label: string } | null {
    const { phase } = this.store.get();
    if ((phase !== 'menu' && phase !== 'driving') || Math.abs(this.vehicle.physics.speed) > 5.5) return null;
    const r = this.canvas.getBoundingClientRect();
    const ndc = new Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    this.caster.setFromCamera(ndc, this.cameras.camera);
    const inside = this.cameras.mode === 'cockpit';
    const ray = new Ray();
    const inv = new Matrix4();
    const hit = new Vector3();
    let best: { id: DoorId; label: string } | null = null;
    let near = Infinity;
    for (const d of this.vehicle.rig.doors) {
      const box = this.doorBoxes.get(d.id);
      if (!box) continue;
      d.pivot.updateWorldMatrix(true, false);
      inv.copy(d.pivot.matrixWorld).invert();
      ray.copy(this.caster.ray).applyMatrix4(inv);
      if (!ray.intersectBox(box, hit)) continue;
      const out = d.id === 'BOOT' ? new Vector3(0, 0.45, -1) : new Vector3(d.id[1] === 'L' ? 1 : -1, 0, 0);
      const facing = out.applyQuaternion(this.vehicle.quaternion).dot(this.caster.ray.direction) < -0.08;
      if (!inside && !facing && !this.vehicle.doors.openIds.includes(d.id)) continue;
      const dist = hit.distanceTo(ray.origin);
      if (dist < near) {
        near = dist;
        best = { id: d.id, label: d.label };
      }
    }
    return best;
  }

  private useDoor(id: DoorId): void {
    const car = this.vehicle;
    if (!car.doors.has(id)) return;
    if (!car.doors.openIds.includes(id) && Math.abs(car.physics.speed) > 5.5) {
      this.score.note('Slow down to open a door');
      return;
    }
    car.doors.toggle(id);
  }

  // ── Commands ─────────────────────────────────────────────────────────────────────────

  private act(a: Action): void {
    const { phase } = this.store.get();
    if (a === 'pause') {
      if (phase === 'driving') this.pause();
      else if (phase === 'paused') this.resume();
      return;
    }
    if (a === 'mute') {
      this.setMuted(!this.store.get().muted);
      return;
    }
    if (phase !== 'driving' && phase !== 'menu') return;
    const car = this.vehicle;
    switch (a) {
      case 'engine': {
        const pt = car.physics.powertrain;
        const wasOff = !pt.running && pt.cranking <= 0;
        pt.toggle();
        if (wasOff) this.audio.play('starter', { at: car.toWorld(new Vector3(0, 0.6, 1.4)), gain: 0.8 });
        break;
      }
      case 'door':
        this.useDoor('FL');
        break;
      case 'doorsAll':
        if (Math.abs(car.physics.speed) < 5.5) car.doors.toggleAll();
        else this.score.note('Slow down to open a door');
        break;
      case 'boot':
        this.useDoor('BOOT');
        break;
      case 'camera':
        if (phase === 'driving') {
          this.cameras.cycle();
          this.cameras.snap();
        }
        break;
      case 'lights':
        car.lightSwitch = !car.lightsOn;
        this.audio.play('tick', { gain: 0.7 });
        break;
      case 'hazard':
        car.hazard = !car.hazard;
        break;
      case 'reset':
        if (phase === 'driving') this.recover();
        break;
    }
  }

  setPaint(id: string): void {
    const p = PAINTS.find((x) => x.id === id);
    if (!p) return;
    this.vehicle.setPaint(p);
    this.store.set({ paint: id });
    writeSetting('paint', id);
  }

  setMuted(m: boolean): void {
    this.audio.setMuted(m);
    this.store.set({ muted: m });
    writeSetting('muted', m ? '1' : '0');
  }

  /** Quality decides geometry and buffers, so a change needs a reload. */
  setQuality(q: QualityId): void {
    writeSetting('quality', q);
    const url = new URL(location.href);
    url.searchParams.delete('quality');
    history.replaceState(null, '', url);
    location.reload();
  }

  selectLevel(i: number): void {
    if (i > this.progress.unlocked || this.store.get().phase !== 'menu') return;
    this.prepareLevel(i);
  }

  start(): void {
    this.audio.unlock();
    this.audio.resume();
    this.prepareLevel(this.store.get().level);
    this.cameras.set('chase');
    this.cameras.snap();
    this.input.releaseAll();
    this.setPhase('driving');
  }

  retry(): void {
    const engine = this.vehicle.physics.powertrain.running;
    this.start();
    if (engine) this.vehicle.physics.powertrain.setRunning();
  }

  nextLevel(): void {
    this.store.set({ level: this.store.get().level + 1 });
    this.retry();
  }

  pause(): void {
    this.setPhase('paused');
    this.audio.suspend();
  }

  resume(): void {
    this.audio.resume();
    this.last = performance.now();
    this.setPhase('driving');
  }

  toMenu(): void {
    this.audio.resume();
    this.vehicle.physics.powertrain.stop();
    this.prepareLevel(this.store.get().level);
    this.cameras.set('showroom');
    this.cameras.snap();
    this.setPhase('menu');
  }

  private setPhase(phase: Phase): void {
    const driving = phase === 'driving';
    this.input.enabled = driving || phase === 'menu';
    this.input.driving = driving;
    if (driving) (document.activeElement as HTMLElement | null)?.blur?.();
    else this.input.releaseAll();
    this.store.set({ phase, camera: this.cameras.mode });
  }

  /** Applies a level's weather, grip, traffic, closures and gates. */
  private prepareLevel(i: number): void {
    const { levels, vehicle, roadside } = this;
    levels.begin(i);
    const { spec } = levels;
    roadside.setClosures(this.track.closures);
    levels.gates.forEach((g, n) => roadside.setGate(n, g.title, g.required, 'ahead'));
    this.score.reset();
    this.levelTime = 0;
    // Showers build during the drive, so the first corners are only damp.
    this.rainNow = spec.rain * 0.4;
    this.wetness = spec.rain * 0.45;
    this.environment.snap(this.skyAt(spec.startHour));
    this.exposure = this.environment.exposure;
    vehicle.reset(START_S, LANE, true);
    vehicle.lightSwitch = null;
    vehicle.hazard = false;
    this.applyGrip();
    this.traffic.populate(spec.traffic, START_S);
    this.particles.clear();
    this.skids.clear();
    this.acc = 0;
    this.offroadFor = this.stuckFor = 0;
    this.store.set({ level: i, results: null, popups: [], score: 0, multiplier: 1, timeLeft: spec.startTime, clockRunning: false, condition: 1, hint: '' });
  }

  private skyAt(hour: number): SkyState {
    const { spec } = this.levels;
    return { hour: hour % 24, cloud: spec.cloud, rain: this.rainNow, haze: spec.haze };
  }

  private applyGrip(): void {
    const { spec } = this.levels;
    const p = this.vehicle.physics;
    p.wetness = this.wetness;
    // Level grip is quoted for a fully wet road; a damp one is in between.
    p.grip = spec.rain > 0 ? lerp(1, spec.grip, clamp(this.wetness / spec.rain)) : spec.grip;
  }

  /** Back on the road where you left it, for a price. */
  private recover(): void {
    const w = this.vehicle.physics.wheels[0].ground;
    const pt = this.vehicle.physics.powertrain;
    const running = pt.running;
    this.vehicle.reset(w.s, LANE, false);
    if (running) pt.setRunning();
    this.cameras.snap();
    this.offroadFor = this.stuckFor = 0;
    if (this.levels.running) this.score.recover();
  }

  private impact(i: Impact): void {
    const { audio, vehicle: car } = this;
    const at = new Vector3(i.point.x, i.point.y, i.point.z);
    if (i.kind === 'rail' && i.slide > 3) {
      this.scrape = Math.max(this.scrape, clamp(i.slide / 22));
      if (Math.random() < 0.35) {
        const v = car.velocity.clone().multiplyScalar(0.55).add(new Vector3(i.normal.x * 2, 1.5, i.normal.z * 2));
        for (let n = 0; n < 2; n++) this.particles.emit(at, v, { size: 0.05, grow: -0.03, alpha: 1, life: 0.35 + Math.random() * 0.3, tint: [9, 4.2, 1.1], gravity: 9, jitter: 0.3 });
      }
    }
    if (i.speed < 0.9) return;
    const hard = clamp((i.speed - 0.8) / 9);
    if (i.kind === 'ground') audio.play('thud', { at, gain: 0.35 + hard * 0.6, rate: 0.85 });
    else audio.play(i.speed > 3.2 ? 'crash' : 'thud', { at, gain: 0.35 + hard * 0.8, rate: 0.9 + Math.random() * 0.2 });
    this.cameras.shake = Math.min(1, this.cameras.shake + hard);
    if (this.store.get().phase !== 'driving' || i.kind === 'ground') return;
    this.score.collide(i.speed, { rail: 'Barrier', vehicle: 'Hit a car', object: 'Hit an obstacle' }[i.kind]);
    if (navigator.vibrate && this.input.touch) navigator.vibrate(Math.round(20 + hard * 90));
  }

  private popup(p: Popup): void {
    const list = [...this.store.get().popups.filter((x) => x.text !== p.text), p].slice(-3);
    this.store.set({ popups: list });
    setTimeout(() => this.alive && this.store.set({ popups: this.store.get().popups.filter((x) => x.id !== p.id) }), 1900);
  }

  // ── Main loop ─────────────────────────────────────────────────────────────────────────

  private readonly frame = (now: number): void => {
    if (!this.alive) return;
    this.raf = requestAnimationFrame(this.frame);
    const raw = (now - this.last) / 1000;
    this.last = now;
    const dt = clamp(raw, 0.001, 0.1);
    const { phase } = this.store.get();
    this.input.update(dt);
    if (phase === 'paused' || phase === 'error') return;
    if (phase === 'driving') this.pipeline.adapt(raw);
    this.advance(dt);
    this.present(dt, this.acc / STEP);
  };

  /** Runs the simulation forward in fixed steps; rendering interpolates the rest. */
  advance(dt: number): void {
    const { vehicle: car, input } = this;
    const { phase } = this.store.get();
    const driving = phase === 'driving';
    const c = input.controls;
    const p = car.physics.input;
    // Hold the brakes in menus and on the results screen.
    p.steer = driving ? c.steer : 0;
    p.throttle = driving ? c.throttle : 0;
    p.brake = driving ? c.brake : phase === 'menu' ? 0 : Math.abs(car.physics.speed) > 0.3 ? 0.6 : 0;
    p.handbrake = driving && c.handbrake;
    car.horn = driving && c.horn;

    this.time += dt;
    this.weather(dt, driving);
    this.acc = Math.min(this.acc + dt, STEP * 14);
    while (this.acc >= STEP) {
      this.acc -= STEP;
      const g = car.physics.wheels[0].ground;
      const dir = Math.cos(Math.atan2(car.forward.x, car.forward.z) - this.track.heading(g.s));
      if (phase !== 'menu') this.traffic.step(STEP, { s: g.s, d: g.d, v: car.physics.speed * dir });
      car.fixedStep(STEP);
      this.world.step(STEP);
      car.afterStep(STEP);
      if (driving) this.rules(STEP);
      if (this.store.get().phase !== phase) break;
    }
    this.scrape = damp(this.scrape, 0, 9, dt);
    this.treeClock -= dt;
    if (this.treeClock <= 0) {
      this.treeClock = 0.15;
      const { position } = car.physics.body;
      this.vegetation.nearby(position.x, position.z, 14, this.spots);
      this.treeBodies.forEach((b, i) => {
        const t = this.spots[i];
        if (t) b.position.set(t.x, t.y + 2, t.z);
        else b.position.set(0, -900, 0);
        b.aabbNeedsUpdate = true;
      });
    }
  }

  private weather(dt: number, driving: boolean): void {
    const { spec } = this.levels;
    const env = this.environment;
    if (driving) this.levelTime += dt;
    const build = 0.4 + 0.6 * clamp(this.levelTime / 50);
    const gust = 1 - 0.18 * (0.5 + 0.5 * Math.sin(this.time * 0.13));
    this.rainNow = damp(this.rainNow, spec.rain * build * gust, 0.6, dt);
    this.wetness = damp(this.wetness, spec.rain > 0 ? Math.max(this.rainNow, this.wetness * 0.9) : 0, 0.12, dt);
    this.applyGrip();
    env.state.hour = (env.state.hour + (driving ? (dt / 60) * spec.hoursPerMinute : 0)) % 24;
    env.state.rain = this.rainNow;
    if (this.rainNow > 0.8 && driving) {
      this.lightning -= dt;
      if (this.lightning <= 0) {
        this.lightning = 9 + Math.random() * 16;
        env.flash = 0.6 + Math.random() * 0.4;
        this.audio.play('thunder', { gain: 0.7 + Math.random() * 0.3, delay: 0.5 + Math.random() * 1.8, rate: 0.85 + Math.random() * 0.3 });
      }
    }
  }

  /** Scoring, checkpoints and failure conditions for one step. */
  private rules(dt: number): void {
    const { vehicle: car, levels, score, audio } = this;
    const ph = car.physics;
    const g = ph.wheels[0].ground;
    // Rules read the physics pose, never the interpolated one, so slow frames cannot skew them.
    const at = ph.origin(this.here);
    const o = this.track.project(at.x, at.z, g.i);
    const kmh = ph.speed * 3.6;
    const gate = levels.gate;
    if (levels.running) score.update(dt, { speed: ph.speed, target: (gate?.required ?? 50) / 3.6, d: o.d, open: this.track.openEdge(o.s, -1) });

    for (const c of this.traffic.cars) {
      if (!c.live || c.crashed > 0) continue;
      const rel = wrapDelta(c.s - o.s, this.track.length);
      if (rel > 6) c.passed = false;
      else if (!c.passed && rel < -2.5 && rel > -9) {
        c.passed = true;
        const clearance = Math.abs(c.d - o.d) - 1.7;
        const closing = ph.speed - c.speed * c.dir;
        if (clearance > 0.05 && clearance < 1.15 && closing > 6 && levels.running) score.closePass();
      }
    }

    const e = levels.update(dt, o.s, kmh);
    if (e?.type === 'gate') {
      const done = levels.gates[e.index];
      this.roadside.setGate(e.index, done.title, done.required, done.state);
      if (e.passed) {
        score.gate(kmh, done.required);
        audio.play('gate', { gain: 0.8 });
      } else {
        score.multiplier = 1;
        score.note(`${Math.max(0, Math.round(kmh))} of ${done.required} km/h: no extra time`, 'bad');
        audio.play('miss', { gain: 0.8 });
      }
    } else if (e?.type === 'finished') {
      if (levels.gates[levels.gates.length - 1].state === 'passed') score.gate(kmh, levels.gates[levels.gates.length - 1].required);
      this.finish(true, 'finished');
    } else if (e?.type === 'timeout') this.finish(false, 'time');
    if (car.condition <= 0.02) this.finish(false, 'wrecked');

    // Situations that call for a hint.
    this.offroadFor = ph.wheelsOff >= 3 ? this.offroadFor + dt : 0;
    const flipped = car.quaternion.x ** 2 + car.quaternion.z ** 2 > 0.3;
    this.stuckFor = flipped || (ph.input.throttle > 0.6 && Math.abs(ph.speed) < 0.5 && ph.powertrain.running) ? this.stuckFor + dt : 0;
    if (Math.abs(o.d) > 75) this.recover();

    const open = car.doors.openIds.length > 0 && Math.abs(ph.speed) > 2.5;
    this.chimeIn = open ? this.chimeIn - dt : 0;
    if (open && this.chimeIn <= 0) {
      this.chimeIn = 1.15;
      audio.play('chime', { gain: 0.55 });
    }
  }

  private finish(won: boolean, reason: 'finished' | 'time' | 'wrecked'): void {
    const { levels, score, vehicle } = this;
    if (this.store.get().phase !== 'driving') return;
    const bonus = won ? Math.round(levels.timeLeft * 25 + vehicle.condition * 500) : 0;
    const total = Math.round(score.score + bonus);
    const old = this.progress.best[levels.index] ?? 0;
    if (won) {
      this.progress.unlocked = Math.max(this.progress.unlocked, levels.index + 1);
      if (total > old) this.progress.best[levels.index] = total;
      saveProgress(this.progress);
    }
    this.audio.play(won ? 'gate' : 'miss', { gain: 0.9 });
    this.store.set({
      results: {
        won, reason, score: total, best: Math.max(old, won ? total : 0), record: won && total > old, timeLeft: levels.timeLeft, condition: vehicle.condition,
        gates: levels.gates.filter((g) => g.state === 'passed').length, gatesTotal: levels.gates.length, stats: { ...score.stats },
      },
      unlocked: this.progress.unlocked,
      best: [...this.progress.best],
    });
    this.setPhase(won ? 'complete' : 'failed');
  }

  // ── Presentation ─────────────────────────────────────────────────────────────────────────

  private present(dt: number, alpha: number): void {
    const { vehicle: car, environment: env, cameras, pipeline } = this;
    const ph = car.physics;
    env.update(dt, car.position, car.forward);
    car.render(dt, alpha, { night: env.night, rain: this.rainNow, exposure: this.exposure, ambient: env.ambient, eye: cameras.camera.position, closeUp: cameras.mode !== 'chase' });
    const narrow = this.host.clientWidth < this.host.clientHeight * 1.05;
    cameras.update(dt, car, narrow);
    const cam = cameras.camera;
    const s = ph.wheels[0].ground.s;
    this.ground.update(this.time, this.wetness, this.rainNow, clamp(env.night * 1.3));
    this.vegetation.update(this.time, cam.position, s);
    this.roadside.update(dt, this.time, env.night, { x: car.position.x, z: car.position.z, fx: car.forward.x, fz: car.forward.z, vx: car.velocity.x, vz: car.velocity.z });
    this.traffic.render(env.night, this.exposure);
    this.tyreEffects(dt);
    this.particles.update(dt, env.ambient);
    this.rain.update(this.time, this.rainNow, cam.position, car.velocity, env.ambient, cameras.mode === 'cockpit' && car.doors.openIds.length === 0);

    // Eyes adapt: a little brighter inside, quicker down than up.
    const want = env.exposure * (cameras.mode === 'cockpit' ? 1.16 : 1) * (1 - env.flash * 0.3);
    this.exposure = damp(this.exposure, want, 2.2, dt);
    pipeline.setExposure(this.exposure);
    pipeline.render(dt);

    this.mixAudio(dt);
    const kmh = Math.abs(ph.speed) * 3.6;
    for (const f of this.frameListeners) f({ kmh, rpm: ph.powertrain.rpm, time: this.levels.timeLeft });
    this.uiClock -= dt;
    if (this.uiClock <= 0) {
      this.uiClock = 0.09;
      this.publish(kmh);
    }
  }

  private tyreEffects(dt: number): void {
    const { vehicle: car, particles, skids } = this;
    const up = new Vector3(0, 0.6, 0);
    car.physics.wheels.forEach((w, i) => {
      const asphalt = w.ground.kind === 'asphalt';
      const p = new Vector3(w.patch.x, w.patch.y + 0.08, w.patch.z);
      const strength = w.contact && asphalt ? clamp((w.slide - 1.2) / 7) * (1 - this.wetness * 0.85) : 0;
      skids.mark(i, w.patch, car.left, strength);
      if (!w.contact) return;
      const back = car.velocity.clone().multiplyScalar(0.22).add(up);
      const rate = dt * 60;
      if (strength > 0.12 && Math.random() < 0.55 * rate) particles.emit(p, back, { size: 0.5, grow: 1.9, alpha: 0.2 + strength * 0.32, life: 1.1 + Math.random() * 0.9, tint: [0.95, 0.96, 1] });
      const v = Math.abs(car.physics.speed);
      if (asphalt && this.wetness > 0.25 && v > 7 && Math.random() < 0.5 * rate * clamp(v / 24))
        particles.emit(p, back.clone().add(new Vector3(0, v * 0.03, 0)), { size: 0.35, grow: 2.3, alpha: 0.13 * this.wetness, life: 0.6 + Math.random() * 0.4, tint: [0.9, 0.95, 1], gravity: 1 });
      if (!asphalt && v > 4 && Math.random() < 0.4 * rate) {
        const dust: [number, number, number] = w.ground.kind === 'gravel' ? [0.52, 0.47, 0.4] : [0.3, 0.27, 0.18];
        particles.emit(p, back, { size: 0.3, grow: 1.7, alpha: (0.22 + clamp(v / 30) * 0.2) * (1 - this.wetness * 0.6), life: 0.9 + Math.random() * 0.5, tint: dust, gravity: 0.6 });
      }
    });
  }

  private mixAudio(dt: number): void {
    const { vehicle: car, cameras, traffic } = this;
    const cam = cameras.camera;
    const ph = car.physics;
    const { phase } = this.store.get();
    const w = ph.wheels;
    const grip = (a: number, b: number) => Math.max(w[a].ground.kind === 'asphalt' ? w[a].slide : 0, w[b].ground.kind === 'asphalt' ? w[b].slide : 0);
    const near = traffic.cars
      .filter((c) => c.live)
      .map((c) => ({ c, q: c.mesh.position.distanceToSquared(cam.position) }))
      .sort((a, b) => a.q - b.q)
      .slice(0, 3)
      .filter((x) => x.q < 90 * 90)
      .map(({ c }) => {
        const to = c.mesh.position.clone().sub(cam.position).normalize();
        const v = c.body.velocity;
        return { p: c.mesh.position, speed: c.speed, closing: (car.velocity.x - v.x) * to.x + (car.velocity.z - v.z) * to.z };
      });
    this.audio.update(dt, {
      camera: { p: cam.position, f: new Vector3(0, 0, -1).applyQuaternion(cam.quaternion), u: new Vector3(0, 1, 0).applyQuaternion(cam.quaternion) },
      car: { p: car.position, f: car.forward },
      inside: cameras.mode === 'cockpit',
      doorsOpen: car.doors.openIds.filter((d) => d !== 'BOOT').length,
      rpm: ph.powertrain.rpm,
      load: ph.powertrain.load,
      running: ph.powertrain.running,
      speed: ph.speed,
      slideFront: grip(0, 1),
      slideRear: grip(2, 3),
      offroad: w.filter((x) => x.contact && x.ground.kind !== 'asphalt').length / 4,
      wet: this.wetness,
      rain: this.rainNow,
      night: this.environment.night,
      scrape: this.scrape,
      horn: car.horn,
      traffic: phase === 'menu' ? [] : near,
    });
    const tick = car.hazard && car.rig.lamps.left[0]?.emissiveIntensity > 0;
    if (tick !== this.tickPhase) {
      this.tickPhase = tick;
      if (car.hazard) this.audio.play('tick', { gain: 0.6, rate: tick ? 1 : 0.86 });
    }
  }

  /** Copies the interesting numbers into the UI store. */
  private publish(kmh: number): void {
    const { vehicle: car, levels, score, cameras } = this;
    const ph = car.physics;
    const pt = ph.powertrain;
    const gate = levels.gate;
    const { phase, touch } = this.store.get();
    const patch: Partial<UiState> = {
      camera: cameras.mode,
      timeLeft: levels.timeLeft,
      clockRunning: levels.running,
      score: Math.round(score.score),
      multiplier: Math.round(score.multiplier * 10) / 10,
      precision: Math.round(score.precision * 20) / 20,
      gate: gate ? { index: levels.next, total: levels.gates.length, title: gate.title, distance: Math.max(0, Math.round((gate.at - levels.travelled) / 10) * 10), required: gate.required } : null,
      engine: pt.running ? 'on' : pt.cranking > 0 ? 'cranking' : 'off',
      gear: pt.gear === 0 ? 'P' : pt.gear < 0 ? 'R' : `D${pt.gear}`,
      kmh: Math.round(kmh),
      stopped: kmh < 6,
      condition: Math.round(car.condition * 100) / 100,
      doors: car.doors.openIds,
      lights: car.lightsOn && pt.running,
      handbrake: ph.input.handbrake || ph.parked,
      abs: ph.absActive > 0.4,
      stability: ph.stabilityActive > 0.4,
      hint: phase === 'driving' ? this.hint(touch) : '',
    };
    this.store.set(patch);
  }

  private hint(touch: boolean): string {
    const { vehicle: car, levels } = this;
    const pt = car.physics.powertrain;
    if (this.stuckFor > 1.2 || this.offroadFor > 3) return touch ? 'Tap Reset to get back on the road' : 'Press R to get back on the road';
    if (!pt.running && pt.cranking <= 0) return touch ? 'Tap Engine to start' : 'Press E to start the engine';
    if (pt.cranking > 0) return '';
    const doors = car.doors.openIds;
    if (doors.length && Math.abs(car.physics.speed) > 2.5) {
      const d = car.rig.doors.find((x) => x.id === doors[0]);
      return `${d?.label ?? 'A door'} is open`;
    }
    if (!levels.running) return touch ? 'Push the stick up to drive. The clock starts when you do.' : 'Hold W to drive. The clock starts when you do.';
    return '';
  }

  private resize(): void {
    this.pipeline.resize(this.host.clientWidth, this.host.clientHeight);
  }

  dispose(): void {
    this.alive = false;
    cancelAnimationFrame(this.raf);
    for (const f of this.cleanup) f();
    this.input.dispose();
    this.audio.dispose();
    this.environment?.dispose();
    this.pipeline.dispose();
  }
}
