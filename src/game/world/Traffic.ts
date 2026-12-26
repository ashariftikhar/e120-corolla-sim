import { Body, Box, Vec3, type World } from 'cannon-es';
import {
  AdditiveBlending,
  CylinderGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  Vector3,
  type BufferGeometry,
  type Scene,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Curve1D, DEG, clamp, damp, rng, wrap, wrapDelta } from '../core/math';
import { TRAFFIC_SHAPES, carField } from '../vehicle/body/CarShape';
import { canvasTexture } from '../vehicle/body/materials';
import { Outline, SurfaceMesh, type Field } from '../vehicle/body/SurfaceMesh';
import { ROAD, type Track } from './Track';

type Kind = keyof typeof TRAFFIC_SHAPES;

interface Model {
  geometry: BufferGeometry;
  length: number;
  half: Vec3;
  wheels: [number, number, number][];
  radius: number;
}

const soft = (a: number, b: number, r: number): number => Math.min(Math.max(a, b), -r) + Math.hypot(Math.max(a + r, 0), Math.max(b + r, 0));

/** Low-poly AI car cut from the same implicit body system as the Corolla. */
function buildModel(kind: Kind, cell: number): Model {
  const spec = TRAFFIC_SHAPES[kind];
  const f = carField(spec);
  const top = new Curve1D(spec.top, 0.12);
  const roof = new Curve1D(spec.roof, 0.12);
  const screen = new Curve1D(spec.screen, 0.03);
  const back = new Curve1D(spec.backlight, 0.03);
  const cabin = new Curve1D(spec.cabin, 0.12);
  const lean = new Curve1D(spec.tumble, 0.03);
  const van = kind === 'van';
  const lampY = { saloon: 0.655, hatch: 0.665, suv: 0.84, van: 0.8 }[kind];
  const tail = { saloon: [0.74, 0.2], hatch: [0.8, 0.3], suv: [0.95, 0.34], van: [0.85, 0.5] }[kind];

  let rest = SurfaceMesh.polygonize(f, spec.min, spec.max, cell);
  const dark: SurfaceMesh[] = [];
  const glass: SurfaceMesh[] = [];
  const arches: Field = (x, y, z) =>
    Math.max(Math.hypot(z - (z > 0 ? spec.frontAxle : spec.rearAxle), y - spec.wheelRadius) - spec.archRadius, 0.5 - Math.abs(x));
  rest = rest.outside(arches);
  let cut: SurfaceMesh;
  [cut, rest] = rest.split((_x, y) => y - (spec.bottom + 0.07));
  dark.push(cut);

  const sideGlass: Field = (x, y, z) => {
    const x2 = x * x;
    const h = soft(top.at(z) + 0.03 - y, y - (roof.at(z) - 0.13), 0.05);
    const l = soft(z - (screen.at(y) - spec.screenPlan * x2 - 0.12), van ? 0.42 - z : back.at(y) + spec.backPlan * x2 + 0.17 - z, 0.06);
    return Math.max(soft(h, l, 0.05), 0.45 - Math.abs(x));
  };
  const frontGlass: Field = (x, y, z) => {
    const x2 = x * x;
    return Math.max(screen.at(y) - spec.screenPlan * x2 - 0.09 - z, top.at(z) + 0.02 - y, Math.abs(x) - (cabin.at(z) - lean.at(y) - 0.07), y - (roof.at(z) - spec.roofCrown * x2 - 0.04));
  };
  const backGlass: Field = (x, y, z) => {
    const x2 = x * x;
    const low = van ? 1.35 : top.at(z) + 0.05;
    return z > -0.6 ? 1 : Math.max(z - (back.at(y) + spec.backPlan * x2 + 0.09), low - y, Math.abs(x) - (cabin.at(z) - lean.at(y) - 0.1), y - (roof.at(z) - spec.roofCrown * x2 - 0.06));
  };
  [cut, rest] = rest.split(sideGlass);
  const [post, panes] = cut.split((_x, _y, z) => Math.abs(z + 0.27) - 0.045);
  dark.push(post);
  glass.push(panes);
  for (const g of [frontGlass, backGlass]) {
    [cut, rest] = rest.split(g);
    glass.push(cut);
  }
  const polar = (o: Outline, zc: number, dir: 1 | -1): Field => (x, y, z) => {
    const d = (z - zc) * dir;
    return d < 0.05 ? 1 : o.sd(Math.atan2(Math.abs(x), d) * 0.85, y);
  };
  const P = (deg: number, y: number): [number, number] => [deg * DEG * 0.85, y];
  const head = new Outline([P(25, lampY), P(56, lampY - 0.01), P(60, lampY + 0.05), P(54, lampY + 0.125), P(34, lampY + 0.1), P(26, lampY + 0.05)], { round: 0.02 });
  const rear = new Outline([P(van ? 44 : 36, tail[0]), P(60, tail[0]), P(57, tail[0] + tail[1]), P(van ? 46 : 42, tail[0] + tail[1])], { round: 0.02 });
  let headLamp: SurfaceMesh;
  let tailLamp: SurfaceMesh;
  [headLamp, rest] = rest.split(polar(head, spec.frontAxle - 0.05, 1));
  [tailLamp, rest] = rest.split(polar(rear, spec.rearAxle - 0.05, -1));
  const mouth: Field = (x, y, z) => (z < 1.7 ? 1 : Math.min(soft(Math.abs(x) - 0.34, Math.abs(y - lampY - 0.035) - 0.045, 0.02), soft(Math.abs(x) - 0.5, Math.abs(y - spec.bottom - 0.2) - 0.06, 0.02)));
  [cut, rest] = rest.split(mouth);
  dark.push(cut);

  const wells: BufferGeometry[] = [];
  for (const z of [spec.frontAxle, spec.rearAxle])
    for (const s of [1, -1])
      wells.push(new CylinderGeometry(spec.archRadius + 0.01, spec.archRadius + 0.01, 0.42, 14, 1, false, -0.4, Math.PI + 0.8).rotateZ(Math.PI / 2).translate(s * (spec.max[0] - 0.36), spec.wheelRadius, z));
  const groups = [
    rest.toGeometry(),
    SurfaceMesh.merge(glass).toGeometry(),
    mergeGeometries([SurfaceMesh.merge(dark).toGeometry(), ...wells]),
    headLamp.toGeometry('front', 20),
    tailLamp.toGeometry('front', 20),
  ];
  const zs = [f(0, 0.6, spec.max[2]) > 0 ? spec.max[2] - 0.12 : spec.max[2], spec.min[2] + 0.12];
  const w = Math.max(...spec.side.map((p) => p[1]));
  const h = Math.max(...spec.roof.map((p) => p[1]));
  return {
    geometry: mergeGeometries(groups, true),
    length: zs[0] - zs[1],
    half: new Vec3(w - 0.03, h * 0.42, (zs[0] - zs[1]) / 2),
    radius: spec.wheelRadius,
    wheels: [spec.frontAxle, spec.rearAxle].flatMap((z) => [1, -1].map((s) => [s * (w - 0.105), spec.wheelRadius, z] as [number, number, number])),
  };
}

export interface TrafficCar {
  kind: Kind;
  model: Model;
  mesh: Mesh;
  tail: MeshStandardMaterial;
  pool: Mesh;
  body: Body;
  /** Travel direction along the lap: +1 with the player, -1 oncoming. */
  dir: 1 | -1;
  s: number;
  d: number;
  lane: number;
  speed: number;
  cruise: number;
  brake: number;
  blocked: number;
  /** Seconds since a crash; 0 = driving normally. */
  crashed: number;
  roll: number;
  /** Set once the player has gone past, so a close pass is only scored once. */
  passed: boolean;
  honk: number;
  yaw: number;
  live: boolean;
}

const COLORS = ['#d9dcdd', '#8f969c', '#1a1c20', '#5b1216', '#1d3b63', '#6d7f74', '#b8a888', '#2f3b46', '#c9cbc7', '#7a2f1b'];
export const TRAFFIC_GROUP = 2;
export const PLAYER_GROUP = 1;

/** Cars that keep lanes, follow distances, merge for closures and react when hit. */
export class Traffic {
  readonly cars: TrafficCar[] = [];
  onHonk: ((car: TrafficCar) => void) | null = null;

  private readonly models: Record<Kind, Model>;
  private readonly tyres: InstancedMesh;
  private readonly rims: InstancedMesh;
  private readonly headMat: MeshStandardMaterial;
  private readonly poolMat: MeshBasicMaterial;
  private readonly random = rng(1234);
  private target = 0;
  private readonly m = new Matrix4();
  private readonly q = new Quaternion();
  private readonly spin = new Quaternion();
  private readonly v = new Vector3();

  constructor(
    scene: Scene,
    world: World,
    private readonly track: Track,
    max: number,
    /** Mesh cell size in metres: larger is cheaper. */
    cell: number,
  ) {
    this.models = { saloon: buildModel('saloon', cell), hatch: buildModel('hatch', cell), suv: buildModel('suv', cell), van: buildModel('van', cell) };
    const glass = new MeshStandardMaterial({ color: '#06080a', roughness: 0.05, metalness: 0.1, envMapIntensity: 1.2 });
    const dark = new MeshStandardMaterial({ color: '#0d0e0f', roughness: 0.75, side: 2 });
    this.headMat = new MeshStandardMaterial({ color: '#c9d0d4', roughness: 0.12, metalness: 0.4, emissive: '#fff0d6', emissiveIntensity: 0 });
    const glow = canvasTexture(64, 128, (c) => {
      c.fillStyle = '#000';
      c.fillRect(0, 0, 64, 128);
      for (const x of [20, 44]) {
        const g = c.createRadialGradient(x, 96, 2, x, 66, 62);
        g.addColorStop(0, 'rgba(255,236,205,.75)');
        g.addColorStop(1, 'rgba(255,236,205,0)');
        c.globalCompositeOperation = 'lighter';
        c.fillStyle = g;
        c.fillRect(0, 0, 64, 128);
      }
    });
    this.poolMat = new MeshBasicMaterial({ map: glow, transparent: true, blending: AdditiveBlending, depthWrite: false, opacity: 0, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    const poolGeo = new PlaneGeometry(6.5, 17).rotateX(-Math.PI / 2).rotateY(Math.PI).translate(0, 0.05, 10.2);
    const paints = COLORS.map((color) => new MeshStandardMaterial({ color, metalness: 0.35, roughness: 0.3, envMapIntensity: 1.05 }));

    const kinds: Kind[] = ['saloon', 'hatch', 'suv', 'hatch', 'saloon', 'van', 'suv', 'saloon', 'hatch'];
    for (let i = 0; i < max; i++) {
      const kind = kinds[i % kinds.length];
      const model = this.models[kind];
      const tail = new MeshStandardMaterial({ color: '#7d0808', roughness: 0.18, emissive: '#ff1408', emissiveIntensity: 0 });
      const mesh = new Mesh(model.geometry, [paints[(i * 7 + 3) % paints.length], glass, dark, this.headMat, tail]);
      mesh.castShadow = mesh.receiveShadow = true;
      const pool = new Mesh(poolGeo, this.poolMat);
      mesh.add(pool);
      scene.add(mesh);
      const body = new Body({ mass: kind === 'van' ? 2100 : kind === 'suv' ? 1600 : 1250, linearDamping: 0, angularDamping: 0.4, collisionFilterGroup: TRAFFIC_GROUP, collisionFilterMask: PLAYER_GROUP });
      body.addShape(new Box(model.half), new Vec3(0, model.half.y + 0.24, 0));
      body.linearFactor.set(1, 0, 1);
      body.angularFactor.set(0, 1, 0);
      const car: TrafficCar = {
        kind, model, mesh, tail, pool, body, dir: 1, s: 0, d: 0, lane: 0, speed: 0, cruise: 20, brake: 0, blocked: 0, crashed: 0, roll: 0, passed: false, honk: 0, yaw: 0, live: false,
      };
      body.addEventListener('collide', (e: { contact: { getImpactVelocityAlongNormal(): number } }) => {
        if (Math.abs(e.contact.getImpactVelocityAlongNormal()) > 0.5 && car.crashed === 0) car.crashed = 0.001;
      });
      world.addBody(body);
      this.cars.push(car);
    }

    const tyre = new CylinderGeometry(1, 1, 1, 20).rotateZ(Math.PI / 2);
    this.tyres = new InstancedMesh(tyre, new MeshStandardMaterial({ color: '#141516', roughness: 0.9 }), max * 4);
    const hub = canvasTexture(128, 128, (c) => {
      c.fillStyle = '#15161a';
      c.fillRect(0, 0, 128, 128);
      c.translate(64, 64);
      c.fillStyle = '#b4b8bc';
      for (let i = 0; i < 5; i++) {
        c.rotate((Math.PI * 2) / 5);
        c.beginPath();
        c.moveTo(-9, -8);
        c.lineTo(-13, -58);
        c.lineTo(13, -58);
        c.lineTo(9, -8);
        c.fill();
      }
      c.beginPath();
      c.arc(0, 0, 15, 0, 7);
      c.fill();
      c.strokeStyle = '#c9cccf';
      c.lineWidth = 6;
      c.beginPath();
      c.arc(0, 0, 59, 0, 7);
      c.stroke();
    });
    const rim = new CylinderGeometry(0.66, 0.66, 1.03, 20).rotateZ(Math.PI / 2);
    this.rims = new InstancedMesh(rim, new MeshStandardMaterial({ map: hub, metalness: 0.7, roughness: 0.4 }), max * 4);
    for (const x of [this.tyres, this.rims]) {
      x.frustumCulled = false;
      x.castShadow = x === this.tyres;
      scene.add(x);
    }
  }

  /** Lay out `count` cars around the player for a new level. */
  populate(count: number, playerS: number): void {
    this.target = Math.min(count, this.cars.length);
    this.cars.forEach((c, i) => {
      c.live = i < this.target;
      if (c.live) this.spawn(c, playerS, 60 + (i / this.target) * 380);
      else this.park(c);
    });
  }

  private park(c: TrafficCar): void {
    c.mesh.visible = false;
    c.body.position.set(0, -500, 0);
    c.body.velocity.setZero();
    c.body.angularVelocity.setZero();
  }

  private spawn(c: TrafficCar, playerS: number, ahead: number): void {
    const L = this.track.length;
    c.dir = this.random() < 0.52 ? 1 : -1;
    const outer = this.random() < (c.kind === 'van' ? 0.9 : 0.6);
    c.lane = -c.dir * ROAD.lane * (outer ? 1.5 : 0.5);
    let s = wrap(playerS + ahead, L);
    // Shift until there is room in the lane.
    for (let n = 0; n < 12; n++) {
      const clash = this.cars.some((o) => o !== c && o.live && Math.abs(o.lane - c.lane) < 1 && Math.abs(wrapDelta(o.s - s, L)) < 16);
      if (!clash && this.laneOpen(s, c.lane)) break;
      s = wrap(s + 19, L);
    }
    c.s = s;
    c.d = c.lane;
    c.cruise = (outer ? 14.5 : 17.5) + this.random() * 4.5;
    c.speed = c.cruise * 0.9;
    Object.assign(c, { brake: 0, blocked: 0, crashed: 0, roll: 0, passed: false, honk: 0, yaw: 0 });
    c.mesh.visible = true;
    c.body.velocity.setZero();
    c.body.angularVelocity.setZero();
    this.place(c);
  }

  private laneOpen(s: number, d: number): boolean {
    return Math.abs(d) + 1 < this.track.openEdge(s, d > 0 ? 1 : -1);
  }

  /** Distance until this lane is closed, looking along the travel direction. */
  private closureAhead(c: TrafficCar): number {
    const side = c.d > 0 ? 1 : -1;
    if (this.track.closures.every((k) => k.side !== side)) return Infinity;
    for (let u = 0; u < 150; u += 7) if (!this.laneOpen(c.s + u * c.dir, c.lane)) return u;
    return Infinity;
  }

  /** Writes path position into the physics body and pose. */
  private place(c: TrafficCar): void {
    const p = { x: 0, y: 0, z: 0 };
    this.track.point(c.s, c.d, p);
    const h = this.track.heading(c.s) + (c.dir < 0 ? Math.PI : 0) + c.yaw;
    c.body.position.set(p.x, p.y, p.z);
    c.body.quaternion.setFromAxisAngle(Vec3.UNIT_Y, h);
    c.body.velocity.set(Math.sin(h) * c.speed, 0, Math.cos(h) * c.speed);
    c.body.angularVelocity.set(0, this.track.read(this.track.k, c.s) * c.speed * c.dir, 0);
  }

  /** @param player lap position, lateral offset, signed speed along the lap, half length */
  step(dt: number, player: { s: number; d: number; v: number }): void {
    const L = this.track.length;
    for (const c of this.cars) {
      if (!c.live) continue;
      c.honk = Math.max(0, c.honk - dt);
      const rel = wrapDelta(c.s - player.s, L);

      if (c.crashed > 0) {
        c.crashed += dt;
        // Tyres scrub the wreck to a stop on the road surface.
        const v = c.body.velocity;
        const sp = Math.hypot(v.x, v.z);
        const k = Math.max(0, 1 - (6.5 * dt) / Math.max(sp, 0.01));
        v.x *= k;
        v.z *= k;
        c.body.angularVelocity.y *= Math.exp(-1.8 * dt);
        const pr = this.track.project(c.body.position.x, c.body.position.z);
        c.s = pr.s;
        c.d = pr.d;
        c.body.position.y = this.track.height(c.body.position.x, c.body.position.z, pr);
        c.speed = sp;
        if ((c.crashed > 7 && Math.abs(rel) > 70) || rel < -90) this.spawn(c, player.s, 330 + this.random() * 90);
        continue;
      }

      // Intelligent-driver model: follow whatever is ahead in this lane.
      let gap = 1e3;
      let lead = c.cruise;
      const see = (s: number, d: number, v: number, half: number) => {
        if (Math.abs(d - c.d) > 1.9 && Math.abs(d - c.lane) > 1.9) return;
        const g = wrapDelta(s - c.s, L) * c.dir - half - c.model.length / 2;
        if (g > -2 && g < gap) {
          gap = Math.max(g, 0.4);
          lead = v * c.dir;
        }
      };
      for (const o of this.cars) if (o !== c && o.live) see(o.s, o.d, o.speed * o.dir * (o.crashed ? 0.2 : 1), o.model.length / 2);
      see(player.s, player.d, player.v, 2.2);
      const closed = this.closureAhead(c);
      if (closed < 110) {
        const inner = Math.sign(c.lane) * ROAD.lane * 0.5;
        if (Math.abs(c.lane) > ROAD.lane && this.roomIn(c, inner, player)) c.lane = inner;
        else if (closed < gap) {
          gap = Math.max(closed - 4, 0.4);
          lead = 0;
        }
      } else if (gap < 26 && lead < c.cruise * 0.8) {
        // Stuck behind something slow: use the other lane when it is free.
        c.blocked += dt;
        const other = Math.sign(c.lane) * ROAD.lane * (Math.abs(c.lane) > ROAD.lane ? 0.5 : 1.5);
        if (c.blocked > 1.6 && this.laneOpen(c.s + 60 * c.dir, other) && this.roomIn(c, other, player)) {
          c.lane = other;
          c.blocked = 0;
        }
      } else c.blocked = 0;

      const k = Math.abs(this.track.read(this.track.k, c.s + c.speed * 1.4 * c.dir));
      const want = Math.min(c.cruise, Math.sqrt(2.6 / Math.max(k, 1e-4)));
      const dv = c.speed - lead;
      const star = 2.4 + Math.max(0, c.speed * 1.25 + (c.speed * dv) / (2 * Math.sqrt(1.6 * 2.6)));
      const acc = clamp(1.6 * (1 - (c.speed / want) ** 4 - (star / gap) ** 2), -7.5, 1.6);
      c.speed = Math.max(0, c.speed + acc * dt);
      c.brake = damp(c.brake, acc < -0.9 || c.speed < 0.3 ? 1 : 0, 12, dt);

      // Warn a player who is head-on or cutting in close.
      const headOn = c.dir < 0 && Math.abs(player.d - c.d) < 2 && rel > 0 && rel < 55;
      if ((headOn || (gap < 5 && c.speed > 6)) && c.honk === 0 && Math.abs(rel) < 60) {
        c.honk = 4;
        this.onHonk?.(c);
      }

      const drift = clamp(c.lane - c.d, -1, 1) * Math.min(1.15, c.speed * 0.12);
      c.d += drift * dt;
      c.yaw = damp(c.yaw, Math.atan2(drift * c.dir, Math.max(c.speed, 4)), 5, dt);
      c.s = wrap(c.s + c.speed * c.dir * dt, L);
      c.roll += (c.speed * dt) / c.model.radius;
      this.place(c);

      // Recycle cars that have left the interesting part of the road.
      if (rel < -130 || rel > 470) this.spawn(c, player.s, rel < -130 || c.dir < 0 ? 340 + this.random() * 110 : 300 + this.random() * 60);
    }
  }

  private roomIn(c: TrafficCar, lane: number, player: { s: number; d: number }): boolean {
    const L = this.track.length;
    const free = (s: number, d: number) => {
      if (Math.abs(d - lane) > 2.2) return true;
      const g = wrapDelta(s - c.s, L) * c.dir;
      return g > 17 || g < -14;
    };
    return free(player.s, player.d) && this.cars.every((o) => o === c || !o.live || free(o.s, o.d));
  }

  /** Copies poses to meshes; tilts cars to the road's grade and bank. */
  render(night: number, exposure: number): void {
    const k = 1 / exposure ** 0.85;
    this.headMat.emissiveIntensity = night > 0.15 ? 8 * k : 0;
    this.poolMat.opacity = night * 0.16;
    let n = 0;
    for (const c of this.cars) {
      if (!c.live) continue;
      const b = c.body;
      const g = this.track.read(this.track.grade, c.s);
      const e = this.track.read(this.track.bank, c.s);
      this.q.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
      const facing = Math.cos(2 * Math.atan2(b.quaternion.y, b.quaternion.w) - this.track.heading(c.s));
      this.spin.setFromAxisAngle(X, -Math.atan(g) * facing);
      this.q.multiply(this.spin);
      this.spin.setFromAxisAngle(Z, Math.atan(-e) * facing);
      this.q.multiply(this.spin);
      c.mesh.position.set(b.position.x, b.position.y, b.position.z);
      c.mesh.quaternion.copy(this.q);
      c.tail.emissiveIntensity = ((night > 0.15 ? 0.45 : 0) + c.brake * 2.8 + (c.crashed > 0 && c.crashed % 0.8 < 0.4 ? 2 : 0)) * k;
      c.pool.visible = night > 0.2 && c.crashed === 0;
      const r = c.model.radius;
      for (const [x, y, z] of c.model.wheels) {
        this.v.set(x, y, z).applyQuaternion(this.q).add(c.mesh.position);
        this.spin.setFromAxisAngle(X, c.roll).premultiply(this.q);
        this.m.compose(this.v, this.spin, SCALE.set(0.2, r, r));
        this.tyres.setMatrixAt(n, this.m);
        this.rims.setMatrixAt(n++, this.m);
      }
    }
    for (const x of [this.tyres, this.rims]) {
      x.count = n;
      x.instanceMatrix.needsUpdate = true;
    }
  }
}

const X = new Vector3(1, 0, 0);
const Z = new Vector3(0, 0, 1);
const SCALE = new Vector3();
