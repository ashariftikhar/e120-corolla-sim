import {
  BoxGeometry,
  BufferGeometry,
  CircleGeometry,
  CylinderGeometry,
  Group,
  LatheGeometry,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  Vector3,
  type Material,
  type MeshPhysicalMaterial,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Curve1D, DEG, smoothstep } from '../../core/math';
import type { CarRig, DoorId, DoorRig, WheelId, WheelRig } from '../rig';
import { COROLLA_E120, carField } from './CarShape';
import { DRIVER_EYE, buildInterior } from './Interior';
import { canvasTexture, createCarMaterials, plateTexture } from './materials';
import { Outline, SurfaceMesh, type Field, type UvMode } from './SurfaceMesh';
import { buildWheel, indexed } from './Wheel';

/** Groups geometry by material so a panel group renders in a few draw calls. */
export class PartBin {
  private readonly parts = new Map<Material, BufferGeometry[]>();

  add(mat: Material, g: BufferGeometry | SurfaceMesh, uv: UvMode = 'side', scale = 1): this {
    const geo = g instanceof SurfaceMesh ? g.toGeometry(uv, scale) : indexed(g);
    const list = this.parts.get(mat);
    if (list) list.push(geo);
    else this.parts.set(mat, [geo]);
    return this;
  }

  /** Bakes everything into `parent`, re-centred on `origin` (e.g. a hinge). */
  flush(parent: Object3D, origin = new Vector3()): Mesh[] {
    const out: Mesh[] = [];
    for (const [mat, list] of this.parts) {
      const g = list.length === 1 ? list[0] : mergeGeometries(list);
      g.translate(-origin.x, -origin.y, -origin.z);
      const m = new Mesh(g, mat);
      m.name = mat.name;
      // The painted shell and floor already give the full silhouette from the sun.
      m.castShadow = mat.name === 'car_paint' || mat.name === 'underbody';
      m.receiveShadow = true;
      parent.add(m);
      out.push(m);
    }
    return out;
  }
}

// Outlines drawn in the side view as (z, y) -------------------------------------
const FRONT_DOOR = new Outline(
  [
    [0.795, 0.235], [0.805, 0.45], [0.83, 0.7], [0.85, 0.86], [0.852, 0.955], [0.77, 1.0], [0.603, 1.1], [0.438, 1.2], [0.274, 1.293],
    [0.135, 1.36], [-0.02, 1.391], [-0.16, 1.4], [-0.287, 1.402], [-0.284, 1.2], [-0.263, 0.98], [-0.262, 0.6], [-0.262, 0.235],
  ],
  { round: 0.02 },
);
const REAR_DOOR = new Outline(
  [
    [-0.268, 0.235], [-0.268, 0.6], [-0.269, 0.98], [-0.29, 1.2], [-0.293, 1.402], [-0.55, 1.391], [-0.77, 1.354], [-0.95, 1.29], [-1.09, 1.207],
    [-1.2, 1.1], [-1.222, 1.03], [-1.21, 0.92], [-1.165, 0.8], [-1.09, 0.7], [-1.0, 0.6], [-0.938, 0.48], [-0.905, 0.36], [-0.892, 0.235],
  ],
  { round: 0.025 },
);
const FRONT_DLO = new Outline(
  [[0.7, 0.983], [0.535, 1.085], [0.375, 1.183], [0.215, 1.275], [0.085, 1.33], [-0.06, 1.35], [-0.212, 1.354], [-0.203, 0.99]],
  { round: 0.016 },
);
const REAR_DLO = new Outline(
  [[-0.336, 0.993], [-0.35, 1.352], [-0.55, 1.344], [-0.75, 1.308], [-0.91, 1.25], [-1.045, 1.165], [-1.135, 1.075], [-1.146, 1.036], [-1.115, 1.016]],
  { round: 0.02 },
);
const FRONT_BUMPER = new Outline([[1.45, 0.05], [1.45, 0.45], [1.65, 0.5], [1.73, 0.6], [1.8, 0.66], [1.82, 1.0], [2.5, 1.0], [2.5, 0.05]]);
const REAR_BUMPER = new Outline([[-2.5, 0.7], [-1.84, 0.7], [-1.74, 0.672], [-1.65, 0.6], [-1.6, 0.52], [-1.45, 0.48], [-1.45, 0.05], [-2.5, 0.05]]);
const FUEL_FLAP = new Outline([[-1.53, 0.93], [-1.68, 0.93], [-1.68, 0.79], [-1.53, 0.79]], { round: 0.035 });

// Lamps drawn on the unrolled corner: (angle × 0.85 m, y) ---------------------------
const polar = (deg: number, y: number): [number, number] => [deg * DEG * 0.85, y];
const HEAD_LAMP = new Outline(
  [
    polar(23.5, 0.664), polar(30, 0.648), polar(38, 0.64), polar(47, 0.64), polar(55, 0.652), polar(60.5, 0.688), polar(62.5, 0.735),
    polar(60, 0.77), polar(54, 0.787), polar(46, 0.783), polar(38, 0.764), polar(31, 0.735), polar(26, 0.703),
  ],
  { smooth: true },
);
const TAIL_LAMP = new Outline(
  [polar(35.6, 0.713), polar(60, 0.713), polar(61.5, 0.735), polar(60, 0.8), polar(55, 0.9), polar(51, 0.965), polar(48.5, 0.985), polar(43.6, 0.985), polar(41.6, 0.965)],
  { round: 0.014 },
);
// Nose apertures drawn in the front view as (x, y)
const GRILLE = new Outline([[-0.352, 0.727], [0.352, 0.727], [0.368, 0.712], [0.302, 0.63], [0.285, 0.622], [-0.285, 0.622], [-0.302, 0.63], [-0.368, 0.712]], { round: 0.014 });

const side = (o: Outline, inset = 0): Field => (_x, y, z) => o.sd(z, y) + inset;
const front = (o: Outline, zMin: number, inset = 0): Field => (x, y, z) => (z < zMin ? 1 : o.sd(x, y) + inset);
const oneSide = (sign: number, f: Field): Field => (x, y, z) => Math.max(f(x, y, z), 0.25 - sign * x);
const corner = (o: Outline, zc: number, dir: 1 | -1, inset = 0): Field => (x, y, z) => {
  const d = (z - zc) * dir;
  return d < 0.05 ? 1 : o.sd(Math.atan2(Math.abs(x), d) * 0.85, y) + inset;
};
const soft = (a: number, b: number, r: number): number => {
  const u = Math.max(a + r, 0);
  const v = Math.max(b + r, 0);
  return Math.min(Math.max(a, b), -r) + Math.hypot(u, v);
};

const lettering = (text: string, w: number): Mesh => {
  const alpha = canvasTexture(512, 80, (c) => {
    c.fillStyle = '#000';
    c.fillRect(0, 0, 512, 80);
    c.fillStyle = '#fff';
    c.font = 'italic 800 74px "Overpass Variable", Arial, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, 256, 44, 500);
  }, false);
  const m = new MeshStandardMaterial({ color: '#d7dadd', metalness: 1, roughness: 0.2, alphaMap: alpha, alphaTest: 0.4 });
  m.name = 'badge_text';
  return new Mesh(new PlaneGeometry(w, w * 0.156), m);
};

/** Three interlocking ellipses. */
const emblem = (s: number): BufferGeometry =>
  mergeGeometries([
    new TorusGeometry(0.035, 0.0036, 8, 40).scale(1.38 * s, 0.94 * s, s),
    new TorusGeometry(0.024, 0.0032, 8, 32).scale(1.16 * s, 0.42 * s, s).translate(0, 0.0125 * s, 0),
    new TorusGeometry(0.023, 0.0032, 8, 32).scale(0.52 * s, 1.26 * s, s).translate(0, -0.001 * s, 0),
  ]);

/**
 * Builds the E120 stand-in used until a real .glb is supplied.
 * `detail`: 1 = mobile, 2 = medium, 3 = high.
 */
export function buildCorolla(paint: MeshPhysicalMaterial, detail: number): CarRig {
  const f = carField(COROLLA_E120);
  const { min, max } = COROLLA_E120;
  const mat = createCarMaterials();
  const cell = [0.044, 0.032, 0.024][detail - 1] ?? 0.032;
  const GAP = 0.0034;

  /** Sphere-trace the body from outside; returns the hit point and its normal. */
  const trace = (o: Vector3, dir: Vector3): { p: Vector3; n: Vector3 } => {
    const p = o.clone();
    const d = dir.clone().normalize();
    for (let i = 0; i < 90; i++) {
      const s = f(p.x, p.y, p.z);
      if (s < 3e-4) break;
      p.addScaledVector(d, s * 0.6);
    }
    const e = 0.004;
    const n = new Vector3(
      f(p.x + e, p.y, p.z) - f(p.x - e, p.y, p.z),
      f(p.x, p.y + e, p.z) - f(p.x, p.y - e, p.z),
      f(p.x, p.y, p.z + e) - f(p.x, p.y, p.z - e),
    ).normalize();
    return { p, n };
  };
  const onSide = (sign: number, y: number, z: number) => trace(new Vector3(sign * 1.1, y, z), new Vector3(-sign, 0, 0));

  const root = new Group();
  root.name = 'corolla_e120';
  const shellGroup = new Group();
  root.add(shellGroup);
  const shell = new PartBin();
  const deformable: Mesh[] = [];
  const doors: DoorRig[] = [];

  // --- 1. Cut the shell -----------------------------------------------------------
  let [under, rest] = SurfaceMesh.polygonize(f, min, max, cell).split((_x, y) => y - 0.215);
  const arches: Field = (x, y, z) => Math.max(Math.hypot(z - (z > 0 ? 1.3 : -1.3), y - 0.3075) - 0.352, 0.5 - Math.abs(x));
  rest = rest.outside(arches);
  under = under.outside(arches);
  shell.add(mat.under, under);

  const screenW = new Curve1D([[0.9, 0.7], [1.0, 0.668], [1.1, 0.638], [1.2, 0.605], [1.3, 0.567], [1.38, 0.53], [1.45, 0.5]]);
  const windscreen: Field = (x, y, z) =>
    soft(soft(0.336 - 0.26 * x * x - z, Math.abs(x) - screenW.at(y), 0.06), z - (1.085 - 0.38 * x * x), 0.03);
  const backW = new Curve1D([[1.0, 0.65], [1.08, 0.622], [1.15, 0.596], [1.25, 0.557], [1.35, 0.515], [1.42, 0.48]]);
  const backlight: Field = (x, y, z) =>
    z > -0.5 ? 1 : soft(soft(z - (-1.005 + 0.12 * x * x), Math.abs(x) - backW.at(y), 0.07), -1.6 + 0.27 * x * x - z, 0.04);
  let screenSurface: BufferGeometry | null = null;
  for (const pane of [windscreen, backlight]) {
    let skin: SurfaceMesh;
    [skin, rest] = rest.split(pane, 0.0015);
    const [clear, frit] = skin.split((x, y, z) => pane(x, y, z) + 0.026);
    // The border is printed on the glass, so it must be opaque from inside too.
    shell.add(mat.trim, frit.offset(-0.0015)).add(mat.trim, frit.offset(-0.004).flip());
    shell.add(mat.glass, clear.offset(-0.002));
    if (pane === windscreen) screenSurface = clear.offset(0.002).toGeometry();
  }

  const bonnetW = new Curve1D([[0.9, 0.712], [1.1, 0.7], [1.4, 0.688], [1.7, 0.662], [1.88, 0.622], [2.0, 0.578], [2.12, 0.52]]);
  const bonnetNose = new Curve1D([[0, 0.741], [0.3, 0.742], [0.42, 0.752], [0.52, 0.769], [0.62, 0.79], [0.72, 0.8]]);
  const cowlZ = (x: number) => 1.15 - 0.36 * x * x;
  const bonnet: Field = (x, y, z) =>
    z < 0.8 ? 1 : soft(soft(Math.abs(x) - bonnetW.at(z), bonnetNose.at(Math.abs(x)) - y, 0.03), cowlZ(x) - z, 0.015);
  let bonnetSkin: SurfaceMesh;
  [bonnetSkin, rest] = rest.split(bonnet, GAP);
  shell.add(paint, bonnetSkin.solidify(0.03));

  let cowl: SurfaceMesh;
  [cowl, rest] = rest.split((x, y, z) => Math.max(z - cowlZ(x), 0.9 - z, Math.abs(x) - 0.69, 0.9 - y), 0.001);
  shell.add(mat.trim, cowl.offset(-0.008).solidify(0.02));

  const bootW = new Curve1D([[0.6, 0.5], [0.712, 0.521], [0.985, 0.634], [1.04, 0.648], [1.12, 0.652]], 0.02);
  const boot: Field = (x, y, z) =>
    z > -1.3 ? 1 : soft(soft(Math.abs(x) - bootW.at(y), z - (-1.63 + 0.27 * x * x), 0.03), 0.706 - y, 0.025);
  let bootSkin: SurfaceMesh;
  [bootSkin, rest] = rest.split(boot, GAP);

  let headSkin: SurfaceMesh;
  [headSkin, rest] = rest.split(corner(HEAD_LAMP, 1.25, 1), 0.0018);
  let tailSkin: SurfaceMesh;
  [tailSkin, rest] = rest.split(corner(TAIL_LAMP, -1.35, -1), 0.0018);
  let grilleSkin: SurfaceMesh;
  [grilleSkin, rest] = rest.split(front(GRILLE, 1.7));

  const doorSkins: [DoorId, string, SurfaceMesh, number, boolean][] = [];
  for (const [sign, tag, name] of [[1, 'L', 'left'], [-1, 'R', 'right']] as const) {
    let skin: SurfaceMesh;
    [skin, rest] = rest.split(oneSide(sign, side(FRONT_DOOR)), GAP);
    doorSkins.push([`F${tag}`, `Front ${name} door`, skin, sign, true]);
    [skin, rest] = rest.split(oneSide(sign, side(REAR_DOOR)), GAP);
    doorSkins.push([`R${tag}`, `Rear ${name} door`, skin, sign, false]);
  }
  let flap: SurfaceMesh;
  [flap, rest] = rest.split(oneSide(1, side(FUEL_FLAP)), 0.0018);

  let noseSkin: SurfaceMesh;
  [noseSkin, rest] = rest.split(side(FRONT_BUMPER), GAP * 0.8);
  let tailCone: SurfaceMesh;
  [tailCone, rest] = rest.split(side(REAR_BUMPER), GAP * 0.8);

  // --- 2. Bumpers, grille and body ---------------------------------------------------
  const duct = new Outline([[0.5, 0.398], [0.7, 0.402], [0.69, 0.345], [0.525, 0.34]], { round: 0.018 });
  const slots: Field[] = [
    front(new Outline([[-0.43, 0.392], [0.43, 0.392], [0.418, 0.352], [-0.418, 0.352]], { round: 0.015 }), 1.7),
    front(new Outline([[-0.41, 0.332], [0.41, 0.332], [0.385, 0.285], [-0.385, 0.285]], { round: 0.015 }), 1.7),
    (x, y, z) => (z < 1.5 ? 1 : duct.sd(Math.abs(x), y)),
  ];
  for (const s of slots) {
    let hole: SurfaceMesh;
    [hole, noseSkin] = noseSkin.split(s);
    shell.add(mat.grille, hole.offset(-0.045), 'front', 26);
  }
  shell.add(paint, noseSkin.solidify(0.045));
  shell.add(mat.grille, grilleSkin.offset((x, y) => -0.012 - 0.022 * smoothstep(0, 0.03, -GRILLE.sd(x, y))).recomputeNormals(), 'front', 42);
  const lip: Field = (x, y) => GRILLE.sd(x, y) + 0.009;
  shell.add(mat.chrome, grilleSkin.outside(lip).offset(0.0015).solidify(0.02));

  const crease: Field = (_x, y) => y - 0.262;
  const [valance, bumperTop] = tailCone.split(crease, 0.0015);
  shell.add(paint, bumperTop.solidify(0.035));
  shell.add(mat.trim, valance.offset(-0.006).solidify(0.03));
  shell.add(paint, rest.solidify(0.05));
  shell.add(paint, flap.offset(-0.0008).solidify(0.02));

  // --- 3. Lamps ------------------------------------------------------------------------
  const lampPoint = (deg: number, y: number, zc: number, dir: 1 | -1, sign: number) => {
    const d = new Vector3(Math.sin(deg * DEG) * sign, 0, Math.cos(deg * DEG) * dir);
    return trace(new Vector3(0, y, zc).addScaledVector(d, 1.6), d.clone().negate()).p.addScaledVector(d, 0);
  };
  const headDepth: Field = (x, y, z) => -(0.01 + 0.075 * smoothstep(0, 0.055, -corner(HEAD_LAMP, 1.25, 1)(x, y, z)));
  shell.add(mat.lampGlass, headSkin);
  shell.add(mat.reflector, headSkin.offset(headDepth).recomputeNormals(), 'front', 55);
  shell.add(mat.trim, headSkin.outside(corner(HEAD_LAMP, 1.25, 1, 0.007)).offset(-0.0006).solidify(0.02));

  const amberL = mat.amberBulb.clone();
  const amberR = mat.amberBulb.clone();
  const amberLensL = mat.amberLens.clone();
  const amberLensR = mat.amberLens.clone();
  const bowl = (r: number, depth: number): BufferGeometry => {
    const pts: Vector2[] = [];
    for (let i = 0; i <= 10; i++) pts.push(new Vector2(0.006 + (r - 0.006) * (i / 10), depth * (i / 10) ** 2));
    pts.push(new Vector2(r + 0.004, depth + 0.002), new Vector2(r + 0.004, depth - 0.012));
    return new LatheGeometry(pts, 30).rotateX(Math.PI / 2);
  };
  for (const sign of [1, -1]) {
    const place = (deg: number, y: number, inset: number, g: BufferGeometry, m: Material, aim = 0.35) => {
      const p = lampPoint(deg, y, 1.25, 1, sign);
      const dir = new Vector3(Math.sin(deg * DEG) * sign, 0, Math.cos(deg * DEG));
      p.addScaledVector(dir, -inset);
      const face = new Vector3(Math.sin(deg * DEG * aim) * sign, 0, Math.cos(deg * DEG * aim));
      g.applyMatrix4(new Matrix4().compose(p, new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), face), new Vector3(1, 1, 1)));
      shell.add(m, g);
    };
    place(47.5, 0.716, 0.07, bowl(0.058, 0.045), mat.chrome);
    place(47.5, 0.716, 0.05, new CylinderGeometry(0.0085, 0.0085, 0.03, 12).rotateX(Math.PI / 2), mat.bulb);
    place(47.5, 0.716, 0.034, new SphereGeometry(0.0115, 14, 10), mat.bulb);
    place(35.5, 0.7, 0.062, bowl(0.043, 0.036), mat.chrome);
    place(35.5, 0.7, 0.043, new SphereGeometry(0.01, 14, 10), mat.bulb);
    place(57.5, 0.725, 0.045, bowl(0.028, 0.025), mat.chrome, 0.7);
    place(57.5, 0.725, 0.03, new SphereGeometry(0.0125, 14, 10), sign > 0 ? amberL : amberR, 0.7);
  }

  // Tail lamps: red wedge with a clear/amber band across the middle.
  const band: Field = (x, y, z) => soft(Math.abs(y - 0.822) - 0.036, corner(TAIL_LAMP, -1.35, -1, 0.022)(x, y, z), 0.012);
  const [mid, red] = tailSkin.split(band, 0.0008);
  shell.add(mat.redLens, red.solidify(0.02), 'front', 34);
  const [reverse, amber] = mid.split((x, _y, z) => Math.atan2(Math.abs(x), -(z + 1.35)) - 45.5 * DEG);
  shell.add(mat.clearLens, reverse, 'front', 34);
  shell.add(amberLensL, amber.inside((x) => -x), 'side', 34);
  shell.add(amberLensR, amber.inside((x) => x), 'side', 34);

  // Side repeaters on the front wings.
  for (const sign of [1, -1]) {
    const { p, n } = onSide(sign, 0.795, 0.93);
    const g = new SphereGeometry(1, 16, 10).scale(0.006, 0.012, 0.026).translate(p.x + n.x * 0.001, p.y, p.z);
    shell.add(sign > 0 ? amberLensL : amberLensR, g);
  }

  // --- 4. Doors ---------------------------------------------------------------------------
  for (const [id, label, skin, sign, isFront] of doorSkins) {
    const outline = isFront ? FRONT_DOOR : REAR_DOOR;
    const dlo = isFront ? FRONT_DLO : REAR_DLO;
    const bin = new PartBin();
    const [opening, panel0] = skin.split(side(dlo), 0.001);
    const [pane, seal] = opening.split(side(dlo, 0.013));
    const [bar, glass] = pane.split(isFront ? (_x, _y, z) => 0.566 - z : (_x, y, z) => Math.abs(z + 0.918 + (y - 1.16) * 0.16) - 0.013);
    bin.add(mat.glass, glass.offset(-0.007));
    bin.add(mat.rubber, SurfaceMesh.merge([seal, bar]).offset(-0.0015).solidify(0.054));

    const [pillar, metal0] = panel0.split((_x, y, z) => Math.max(isFront ? z + 0.2 : -0.364 - z, 0.984 - y, y - 1.36));
    bin.add(mat.trim, pillar.offset(-0.0008).solidify(0.05));

    // Handle: a dished cup with a pull bar across it.
    const hz = isFront ? -0.152 : -1.045;
    const hy = isFront ? 0.846 : 0.866;
    const cup: Field = (_x, y, z) => (Math.hypot((z - hz) / 0.078, (y - hy) / 0.03) - 1) * 0.034;
    const [cupSkin, metal] = metal0.split(cup);
    bin.add(paint, cupSkin.offset((x, y, z) => -0.024 * smoothstep(0, 0.03, -cup(x, y, z))).recomputeNormals());
    bin.add(paint, metal.solidify(0.05));
    const grip = onSide(sign, hy, hz);
    const q = new Quaternion().setFromUnitVectors(new Vector3(sign, 0, 0), grip.n);
    bin.add(
      paint,
      new RoundedBoxGeometry(0.013, 0.026, 0.176, 3, 0.006).applyMatrix4(
        new Matrix4().compose(grip.p.clone().addScaledVector(grip.n, 0.011), q, new Vector3(1, 1, 1)),
      ),
    );

    // Rub strip.
    const strip: Field = (_x, y, z) =>
      Math.max(Math.abs(y - 0.497) - 0.02, isFront ? Math.max(z - 0.772, -0.228 - z) : Math.max(z + 0.302, -0.868 - z));
    bin.add(mat.trim, metal.inside(strip).offset(0.0075).solidify(0.012, 0.004));

    // Inner trim.
    const card = panel0
      .inside(side(outline, 0.012))
      .offset((_x, y, z) => -(0.05 + 0.03 * smoothstep(0.05, 0.1, -outline.sd(z, y)) * smoothstep(1.0, 0.95, y)))
      .recomputeNormals()
      .flip();
    const [low, high] = card.split((_x, y) => y - 0.985);
    bin.add(mat.plastic, low, 'side', 17).add(mat.plasticLight, high, 'side', 17);
    const inner = (y: number, z: number, d: number) => {
      const s = onSide(sign, y, z);
      return s.p.addScaledVector(s.n, -d);
    };
    const zc = isFront ? 0.2 : -0.62;
    const insert: Field = (_x, y, z) => soft(Math.abs(z - zc) - (isFront ? 0.36 : 0.25), Math.abs(y - 0.835) - 0.075, 0.05);
    bin.add(mat.fabric, low.inside(insert).offset(0.004), 'side', 9);
    const arm = inner(0.71, zc - 0.05, 0.115);
    bin.add(mat.plastic, new RoundedBoxGeometry(0.075, 0.05, isFront ? 0.46 : 0.34, 3, 0.018).translate(arm.x, arm.y, arm.z));
    const pull = inner(0.83, zc + (isFront ? 0.27 : 0.17), 0.088);
    bin.add(mat.chrome, new RoundedBoxGeometry(0.012, 0.022, 0.085, 2, 0.005).translate(pull.x, pull.y, pull.z));
    const spk = inner(0.42, isFront ? 0.56 : -0.62, 0.083);
    bin.add(mat.trim, new CylinderGeometry(0.078, 0.078, 0.008, 28).rotateZ(Math.PI / 2).translate(spk.x, spk.y, spk.z));

    if (isFront) {
      // Door mirror: rounded housing cut flat towards the rear.
      const c = new Vector3(sign * 0.892, 1.032, 0.64);
      const housing: Field = (x, y, z) => {
        const a = Math.abs((x - c.x) / 0.106) ** 2.7 + Math.abs((y - c.y) / 0.068) ** 2.7 + Math.abs((z - c.z) / 0.085) ** 2.3;
        return soft((a ** 0.4 - 1) * 0.062, c.z - 0.042 - z, 0.012);
      };
      const m = SurfaceMesh.polygonize(housing, [c.x - 0.13, c.y - 0.09, c.z - 0.1], [c.x + 0.13, c.y + 0.09, c.z + 0.11], 0.014);
      const [mirror, cover] = m.split((x, y, z) => Math.max(z - (c.z - 0.0385), (Math.abs((x - c.x) / 0.092) ** 3 + Math.abs((y - c.y) / 0.054) ** 3 - 1) * 0.03));
      bin.add(paint, cover.solidify(0.01)).add(mat.chrome, mirror.offset(-0.006));
      bin.add(mat.rubber, new RoundedBoxGeometry(0.11, 0.034, 0.06, 2, 0.012).rotateZ(sign * 0.25).translate(sign * 0.775, 0.998, 0.648));
    }

    const hinge = new Vector3(sign * 0.765, 0, isFront ? 0.79 : -0.288);
    const pivot = new Group();
    pivot.name = `door_${id}`;
    pivot.position.copy(hinge);
    root.add(pivot);
    deformable.push(...bin.flush(pivot, hinge));
    doors.push({
      id,
      label,
      pivot,
      axis: new Vector3(0, 1, 0),
      openAngle: -sign * (isFront ? 63 : 60) * DEG,
      latch: new Vector3(sign * 0.82, 0.82, isFront ? -0.24 : -1.15),
    });
  }

  // --- 5. Boot lid ----------------------------------------------------------------------------
  {
    const bin = new PartBin();
    bin.add(paint, bootSkin.solidify(0.035));
    bin.add(mat.carpet, bootSkin.inside((x, y, z) => boot(x, y, z) + 0.02).offset(-0.034).flip());
    const plateZ = trace(new Vector3(0, 0.84, -2.6), new Vector3(0, 0, 1)).p.z;
    const plate = new Mesh(new PlaneGeometry(0.4, 0.125).rotateY(Math.PI), new MeshStandardMaterial({ map: plateTexture('ZZE 122'), roughness: 0.5 }));
    plate.position.set(0, 0.826, plateZ - 0.004);
    const bar = trace(new Vector3(0, 0.945, -2.6), new Vector3(0, 0, 1)).p.z;
    bin.add(paint, new RoundedBoxGeometry(0.58, 0.032, 0.026, 3, 0.01).translate(0, 0.922, bar + 0.002));
    bin.add(mat.chrome, emblem(1).rotateY(Math.PI).translate(0, 0.968, bar - 0.006));
    const text = (t: string, w: number, x: number, y: number) => {
      const s = trace(new Vector3(x, y, -2.6), new Vector3(0, 0, 1));
      const m = lettering(t, w);
      m.position.copy(s.p).addScaledVector(s.n, 0.003);
      const right = new Vector3(0, 1, 0).cross(s.n).normalize();
      m.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(right, s.n.clone().cross(right), s.n));
      return m;
    };
    const hinge = new Vector3(0, 1.062, -1.6);
    const pivot = new Group();
    pivot.name = 'boot_lid';
    pivot.position.copy(hinge);
    root.add(pivot);
    deformable.push(...bin.flush(pivot, hinge));
    for (const m of [plate, text('COROLLA', 0.19, -0.41, 0.965), text('TOYOTA', 0.13, 0.43, 0.965)]) {
      m.position.sub(hinge);
      pivot.add(m);
    }
    doors.push({ id: 'BOOT', label: 'Boot lid', pivot, axis: new Vector3(1, 0, 0), openAngle: 66 * DEG, latch: new Vector3(0, 0.75, -2.15) });

    const well = [
      new PlaneGeometry(1.0, 0.5).rotateX(-Math.PI / 2).translate(0, 0.44, -1.79),
      new PlaneGeometry(1.0, 0.55).translate(0, 0.71, -1.535),
      new PlaneGeometry(1.0, 0.25).translate(0, 0.56, -2.04),
      new PlaneGeometry(0.5, 0.5).rotateY(Math.PI / 2).translate(0.5, 0.69, -1.79),
      new PlaneGeometry(0.5, 0.5).rotateY(Math.PI / 2).translate(-0.5, 0.69, -1.79),
    ];
    for (const g of well) shell.add(mat.carpet, g);
  }

  // --- 6. Inner structure: headliner, pillars, door jambs, wheel wells ---------------------------
  const inner = SurfaceMesh.polygonize((x, y, z) => f(x, y, z) + 0.056, min, max, cell * 1.8);
  const doorway: Field = (_x, y, z) => Math.min(FRONT_DOOR.sd(z, y), REAR_DOOR.sd(z, y));
  // Trim overlaps the door frame up to the window seal (about 5 cm in from the edge).
  const openings: Field = (x, y, z) => doorway(x, y, z) + 0.053;
  const liner = inner
    .inside((_x, y, z) => Math.max(z - 1.02, -1.58 - z, 0.25 - y))
    .outside((x, y, z) => windscreen(x, y, z) + 0.024)
    .outside((x, y, z) => backlight(x, y, z) + 0.024)
    .flip()
    // Return the trim out to the glass so no painted edge shows from the seats.
    .solidify(0.052)
    .outside((x, y, z) => Math.max(openings(x, y, z), 0.3 - Math.abs(x)));
  const [linerLow, linerHigh] = liner.split((_x, y) => y - 1.0);
  shell.add(mat.plastic, linerLow, 'side', 17).add(mat.plasticLight, linerHigh, 'side', 17);
  const jamb = inner
    .inside((x, y, z) => Math.max(doorway(x, y, z) - 0.012, 0.3 - Math.abs(x)))
    .outside(openings)
    .offset(0.002);
  shell.add(paint, jamb);

  for (const z of [1.3, -1.3]) {
    for (const s of [1, -1]) {
      shell.add(mat.under, new CylinderGeometry(0.364, 0.364, 0.4, 26, 1, true, -0.42, Math.PI + 0.84).rotateZ(Math.PI / 2).translate(s * 0.62, 0.3075, z));
      shell.add(mat.under, new CircleGeometry(0.364, 22, -0.42, Math.PI + 0.84).rotateY((s * Math.PI) / 2).translate(s * 0.425, 0.3075, z));
      shell.add(mat.rubber, new BoxGeometry(0.19, 0.17, 0.008).rotateX(0.12).translate(s * 0.735, 0.225, z - 0.372));
    }
  }

  // --- 7. Dressing ----------------------------------------------------------------------------------
  const nose = trace(new Vector3(0, 0.7, 2.6), new Vector3(0, 0, -1));
  shell.add(mat.chrome, emblem(1.15).rotateX(-0.42).translate(0, 0.688, nose.p.z - 0.002));
  const noseZ = trace(new Vector3(0, 0.485, 2.6), new Vector3(0, 0, -1)).p.z;
  const plate = new Mesh(new PlaneGeometry(0.4, 0.125), new MeshStandardMaterial({ map: plateTexture('ZZE 122'), roughness: 0.5 }));
  plate.position.set(0, 0.48, noseZ + 0.012);
  shellGroup.add(plate);
  shell.add(mat.trim, new RoundedBoxGeometry(0.42, 0.14, 0.02, 2, 0.006).translate(0, 0.48, noseZ + 0.001));
  shell.add(mat.chrome, new CylinderGeometry(0.024, 0.024, 0.16, 18, 1, true).rotateX(Math.PI / 2).translate(-0.47, 0.222, -2.12));
  shell.add(mat.under, new CylinderGeometry(0.022, 0.022, 0.158, 18).rotateX(Math.PI / 2).translate(-0.47, 0.222, -2.1));
  shell.add(mat.rubber, new CylinderGeometry(0.0016, 0.0028, 0.42, 6).rotateX(-0.75).translate(0.46, 1.575, 0.0));
  shell.add(mat.rubber, new CylinderGeometry(0.01, 0.014, 0.03, 10).translate(0.46, 1.425, 0.145));
  deformable.push(...shell.flush(shellGroup));

  // Wipers pivot on the cowl and sweep in the plane of the glass.
  const wipers: Object3D[] = [];
  for (const [x, len] of [[0.5, 0.56], [-0.1, 0.47]] as const) {
    const base = trace(new Vector3(x, 2, 1.0 - 0.38 * x * x), new Vector3(0, -1, 0));
    const n = new Vector3(0, 0.86, 0.51);
    const ax = new Vector3(-1, 0, 0);
    const holder = new Group();
    holder.position.copy(base.p).addScaledVector(n, 0.012);
    holder.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(ax, n.clone().cross(ax), n));
    const arm = new Group();
    const g = mergeGeometries([
      new BoxGeometry(len * 0.62, 0.012, 0.008).translate(len * 0.31, 0, 0.008),
      new BoxGeometry(len * 0.98, 0.007, 0.018).translate(len * 0.62, 0, -0.003),
      new CylinderGeometry(0.013, 0.015, 0.022, 12).rotateX(Math.PI / 2) as unknown as BoxGeometry,
    ]);
    arm.add(new Mesh(g, mat.rubber));
    holder.add(arm);
    root.add(holder);
    wipers.push(arm);
  }

  // --- 8. Cabin and wheels ----------------------------------------------------------------------------
  const cabin = buildInterior(root, f, mat, detail);
  const wheels = {} as Record<WheelId, WheelRig>;
  for (const id of ['FL', 'FR', 'RL', 'RR'] as const) {
    const left = id[1] === 'L';
    const isFront = id[0] === 'F';
    const w = buildWheel(mat, left, isFront, detail);
    w.hub.position.set((left ? 1 : -1) * (isFront ? 0.74 : 0.73), 0.3075, isFront ? 1.3 : -1.3);
    w.hub.name = `wheel_${id}`;
    root.add(w.hub);
    wheels[id] = w;
  }

  return {
    source: 'procedural',
    root,
    wheels,
    doors,
    ...cabin,
    wipers,
    windscreen: screenSurface,
    paint: [paint],
    lamps: { head: [mat.bulb], tail: [mat.redLens], reverse: [mat.clearLens], left: [amberL, amberLensL], right: [amberR, amberLensR] },
    deformable,
    eye: DRIVER_EYE.clone(),
  };
}
