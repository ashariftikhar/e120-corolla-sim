import {
  BufferGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  Group,
  LatheGeometry,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Path,
  Shape,
  Vector2,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { TAU } from '../../core/math';
import { normalTexture, type CarMaterials } from './materials';
import type { WheelRig } from '../rig';

/** 195/60 R15: 381 mm rim, 307.5 mm rolling radius. */
const R = 0.3075;
const HALF = 0.0975;

export const indexed = (g: BufferGeometry): BufferGeometry => {
  if (!g.index) g.setIndex([...Array(g.getAttribute('position').count).keys()]);
  return g;
};

function roundedHole(pts: Vector2[], r: number): Path {
  const p = new Path();
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[(i + n - 1) % n];
    const b = pts[i];
    const c = pts[(i + 1) % n];
    const u = a.clone().sub(b).setLength(Math.min(r, a.distanceTo(b) * 0.45)).add(b);
    const v = c.clone().sub(b).setLength(Math.min(r, c.distanceTo(b) * 0.45)).add(b);
    if (i === 0) p.moveTo(u.x, u.y);
    else p.lineTo(u.x, u.y);
    p.quadraticCurveTo(b.x, b.y, v.x, v.y);
  }
  p.closePath();
  return p;
}

/** Six-spoke alloy face: a dished disc with six windows. */
function alloyFace(detail: number): BufferGeometry {
  const s = new Shape();
  s.absarc(0, 0, 0.184, 0, TAU, false);
  const N = 6;
  for (let i = 0; i < N; i++) {
    const a0 = (i / N) * TAU;
    const a1 = ((i + 1) / N) * TAU;
    const pts: Vector2[] = [];
    const edge = (a: number, sign: number, r: number, w: number) =>
      new Vector2(Math.cos(a) * r - Math.sin(a) * w * sign, Math.sin(a) * r + Math.cos(a) * w * sign);
    pts.push(edge(a0, 1, 0.066, 0.02), edge(a0, 1, 0.12, 0.018), edge(a0, 1, 0.166, 0.03));
    for (let k = 1; k < 4; k++) {
      const a = a0 + ((a1 - a0) * (0.16 + 0.68 * (k / 4)));
      pts.push(new Vector2(Math.cos(a) * 0.171, Math.sin(a) * 0.171));
    }
    pts.push(edge(a1, -1, 0.166, 0.03), edge(a1, -1, 0.12, 0.018), edge(a1, -1, 0.066, 0.02));
    s.holes.push(roundedHole(pts, 0.013));
  }
  const g = new ExtrudeGeometry(s, { depth: 0.016, bevelEnabled: true, bevelSize: 0.005, bevelThickness: 0.006, bevelSegments: detail > 2 ? 2 : 1, curveSegments: detail > 1 ? 7 : 4 });
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const r = Math.hypot(p.getX(i), p.getY(i));
    // Dish towards the hub, then rise again into the centre boss.
    const dish = -0.03 * Math.max(0, 1 - ((r - 0.075) / 0.1) ** 2) + (r < 0.05 ? 0.006 : 0);
    p.setZ(i, p.getZ(i) + dish);
  }
  const smooth = toCreasedNormals(g, 0.6);
  smooth.rotateY(Math.PI / 2);
  smooth.translate(0.052, 0, 0);
  return indexed(smooth);
}

let treadMaterial: MeshStandardMaterial | null = null;
let sideMaterial: MeshStandardMaterial | null = null;

function tyreMaterials(): [MeshStandardMaterial, MeshStandardMaterial] {
  if (!treadMaterial || !sideMaterial) {
    const tread = normalTexture(128, 3.2, (x, y) => {
      const groove = [22, 50, 78, 106].some((g) => Math.abs(y - g) < 3.5);
      const block = y < 20 || y > 108 ? 32 : 21.33;
      const lateral = ((x + (y < 64 ? y * 0.35 : -y * 0.35) + 256) % block) < 3.2;
      return groove || lateral ? 0 : 1;
    });
    tread.repeat.set(20, 1);
    treadMaterial = new MeshStandardMaterial({ color: '#17181a', roughness: 0.94, normalMap: tread, envMapIntensity: 0.55 });
    sideMaterial = new MeshStandardMaterial({ color: '#131415', roughness: 0.82, envMapIntensity: 0.6 });
    treadMaterial.name = 'tyre_tread';
    sideMaterial.name = 'tyre_side';
  }
  return [treadMaterial, sideMaterial];
}

const lathe = (pts: [number, number][], seg: number): BufferGeometry => {
  const g = new LatheGeometry(pts.map(([r, x]) => new Vector2(r, x)), seg);
  g.rotateZ(-Math.PI / 2); // lathe axis Y -> +X
  return g;
};

/** Builds one wheel. `left` puts the styled face on +X. */
export function buildWheel(mat: CarMaterials, left: boolean, front: boolean, detail: number): WheelRig {
  const seg = [24, 36, 48][detail - 1] ?? 36;
  const [tread, side] = tyreMaterials();
  const hub = new Group();
  const spin = new Group();
  const face = new Group();
  face.rotation.y = left ? 0 : Math.PI;
  hub.add(spin);
  spin.add(face);

  const wall: [number, number][] = [
    [0.19, 0.078], [0.2, 0.09], [0.206, 0.0935], [0.21, 0.0925], [0.236, 0.1015], [0.262, 0.1025], [0.283, 0.0975], [0.297, 0.0865], [0.3045, 0.072],
  ];
  const inner = lathe(wall.map(([r, x]) => [r, -x] as [number, number]), seg);
  const outer = lathe([...wall].reverse(), seg);
  const treadGeo = lathe([[0.3045, -0.072], [0.3072, -0.05], [R, -0.02], [R, 0.02], [0.3072, 0.05], [0.3045, 0.072]], seg);
  const sides = new Mesh(mergeGeometries([inner, outer]), side);
  const band = new Mesh(treadGeo, tread);

  // Barrel, lip, spokes and hardware share the alloy material.
  const barrel = lathe([[0.196, HALF - 0.012], [0.1955, HALF - 0.022], [0.186, HALF - 0.03], [0.182, 0.04], [0.172, -0.01], [0.178, -0.075], [0.194, -0.084]], seg);
  const lip = lathe([[0.184, HALF - 0.03], [0.1935, HALF - 0.013], [0.1985, HALF - 0.0125], [0.199, HALF - 0.018]], seg);
  const cap = new CylinderGeometry(0.029, 0.033, 0.014, 24).rotateZ(-Math.PI / 2).translate(0.0605, 0, 0);
  const rim = new Mesh(mergeGeometries([barrel, lip, alloyFace(detail), cap].map(indexed)), mat.alloy);
  rim.material.side = 2;

  const nuts: BufferGeometry[] = [];
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU + 0.3;
    nuts.push(new CylinderGeometry(0.0085, 0.0095, 0.018, 6).rotateZ(Math.PI / 2).applyMatrix4(new Matrix4().makeTranslation(0.052, Math.cos(a) * 0.05, Math.sin(a) * 0.05)));
  }
  const disc = lathe([[0.07, 0.016], [front ? 0.138 : 0.128, 0.016], [front ? 0.138 : 0.128, -0.006], [0.07, -0.006]], seg);
  const drum = new CylinderGeometry(0.076, 0.076, 0.03, 28).rotateZ(Math.PI / 2).translate(0.008, 0, 0);
  const metal = new Mesh(mergeGeometries([disc, drum, ...nuts].map(indexed)), mat.disc);
  metal.material.side = 2;

  face.add(sides, band, rim, metal);

  const caliper = new Mesh(new RoundedBoxGeometry(0.07, 0.13, 0.06, 2, 0.012), mat.under);
  caliper.position.set(left ? 0.012 : -0.012, 0.03, front ? -0.118 : 0.112);
  hub.add(caliper);
  hub.traverse((o) => {
    if (o instanceof Mesh) {
      o.castShadow = o === sides || o === band || o === rim;
      o.receiveShadow = true;
    }
  });
  return { hub, spin };
}
