import {
  BoxGeometry,
  BufferGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  PlaneGeometry,
  SphereGeometry,
  TorusGeometry,
  Vector3,
  type Material,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { DEG, clamp } from '../../core/math';
import { GAUGE } from '../rig';
import { canvasTexture, type CarMaterials } from './materials';
import { Outline, SurfaceMesh, type Field } from './SurfaceMesh';
import { indexed } from './Wheel';

/** Driver sits on the left (+X). */
export const DRIVER_X = 0.365;

const rbox = (x: number, y: number, z: number, hx: number, hy: number, hz: number, r: number): number => {
  const a = Math.abs(x) - hx + r;
  const b = Math.abs(y) - hy + r;
  const c = Math.abs(z) - hz + r;
  return Math.hypot(Math.max(a, 0), Math.max(b, 0), Math.max(c, 0)) + Math.min(Math.max(a, b, c), 0) - r;
};
const blend = (a: number, b: number, k: number): number => {
  const h = clamp(0.5 + (0.5 * (b - a)) / k);
  return b + (a - b) * h - k * h * (1 - h);
};
/** Rotate (y,z) about a pivot: positive leans backwards. */
const lean = (y: number, z: number, py: number, pz: number, a: number): [number, number] => {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [py + (y - py) * c - (z - pz) * s, pz + (y - py) * s + (z - pz) * c];
};

const frontSeat: Field = (x, y, z) => {
  const [cy, cz] = lean(y, z, 0.4, 0, 9 * DEG);
  let d = rbox(x, cy - 0.395, cz - 0.03, 0.245, 0.075, 0.265, 0.06);
  d = blend(d, rbox(Math.abs(x) - 0.225, cy - 0.445, cz + 0.02, 0.045, 0.055, 0.21, 0.042), 0.035);
  const [by, bz] = lean(y, z, 0.42, -0.2, 21 * DEG);
  d = blend(d, rbox(x, by - 0.72, bz + 0.235, 0.232 - (by - 0.72) * 0.1, 0.31, 0.062, 0.055), 0.04);
  d = blend(d, rbox(Math.abs(x) - 0.205, by - 0.68, bz + 0.19, 0.04, 0.24, 0.055, 0.038), 0.035);
  // Lumbar and stitch grooves.
  d += 0.006 * Math.exp(-(((Math.abs(x) - 0.15) / 0.012) ** 2));
  return Math.min(d, rbox(x, by - 1.135, bz + 0.225, 0.135, 0.085, 0.05, 0.045));
};

const rearBench: Field = (x, y, z) => {
  const [cy, cz] = lean(y, z, 0.42, -0.75, 7 * DEG);
  let d = rbox(x, cy - 0.4, cz + 0.76, 0.63, 0.085, 0.25, 0.06);
  const [by, bz] = lean(y, z, 0.45, -0.98, 25 * DEG);
  d = blend(d, rbox(x, by - 0.74, bz + 1.03, 0.625, 0.3, 0.07, 0.055), 0.05);
  d += 0.007 * Math.exp(-(((Math.abs(x) - 0.2) / 0.014) ** 2));
  return Math.min(d, rbox(Math.abs(x) - 0.34, by - 1.08, bz + 1.03, 0.125, 0.06, 0.045, 0.04));
};

function dashField(body: Field): Field {
  const profile = new Outline(
    [[1.05, 0.965], [0.82, 0.975], [0.67, 0.962], [0.595, 0.93], [0.57, 0.885], [0.59, 0.82], [0.615, 0.7], [0.65, 0.58], [0.74, 0.5], [1.08, 0.46]],
    { smooth: true },
  );
  return (x, y, z) => {
    let d = Math.max(profile.sd(z, y), Math.abs(x) - 0.76);
    d = blend(d, rbox(x, y - 0.735, z - 0.62, 0.135, 0.215, 0.06, 0.035), 0.03);
    d = blend(d, rbox(x - DRIVER_X, y - 0.95, z - 0.665, 0.205, 0.075, 0.115, 0.05), 0.035);
    d = Math.max(d, -rbox(x - DRIVER_X, y - 0.95, z - 0.575, 0.17, 0.056, 0.092, 0.03));
    return Math.max(d, body(x, y, z) + 0.062);
  };
}

/** Three-dial cluster drawn to scale so the 3-D needles line up. */
function clusterTexture() {
  return canvasTexture(1024, 336, (c) => {
    c.fillStyle = '#050607';
    c.fillRect(0, 0, 1024, 336);
    const dial = (cx: number, cy: number, r: number, max: number, step: number, minor: number, label: (v: number) => string, redFrom = Infinity) => {
      const ang = (v: number) => -GAUGE.sweep / 2 + (v / max) * GAUGE.sweep - Math.PI / 2;
      c.strokeStyle = '#2b2f33';
      c.lineWidth = 3;
      c.beginPath();
      c.arc(cx, cy, r + 8, 0, 7);
      c.stroke();
      for (let v = 0; v <= max + 1e-6; v += minor) {
        const big = Math.abs(v / step - Math.round(v / step)) < 1e-6;
        const a = ang(v);
        c.strokeStyle = v >= redFrom ? '#ff4a32' : '#f3f5f2';
        c.lineWidth = big ? 5 : 2;
        c.beginPath();
        c.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
        c.lineTo(cx + Math.cos(a) * (r - (big ? 17 : 10)), cy + Math.sin(a) * (r - (big ? 17 : 10)));
        c.stroke();
        if (big) {
          c.fillStyle = '#f3f5f2';
          c.font = `600 ${r > 120 ? 24 : 21}px "Overpass Variable", Arial, sans-serif`;
          c.textAlign = 'center';
          c.textBaseline = 'middle';
          c.fillText(label(v), cx + Math.cos(a) * (r - 37), cy + Math.sin(a) * (r - 37) + 2);
        }
      }
    };
    dial(205, 172, 122, GAUGE.maxRpm, 1000, 500, (v) => String(v / 1000), 6500);
    dial(512, 172, 142, GAUGE.maxKmh, 20, 10, (v) => String(v));
    c.fillStyle = '#9aa1a6';
    c.font = '600 17px "Overpass Variable", Arial, sans-serif';
    c.textAlign = 'center';
    c.fillText('×1000 r/min', 205, 236);
    c.fillText('km/h', 512, 116);
    c.fillStyle = '#d8842c';
    c.fillRect(456, 246, 112, 34);
    c.fillStyle = '#1a0f05';
    c.font = '700 24px "Overpass Variable", Arial, sans-serif';
    c.fillText('086420', 512, 265);
    c.strokeStyle = '#f3f5f2';
    c.lineWidth = 4;
    for (const [y, l] of [[104, 'H    C'], [236, 'F    E']] as const) {
      c.beginPath();
      c.arc(815, y + 46, 64, Math.PI * 1.2, Math.PI * 1.8);
      c.stroke();
      c.fillStyle = '#f3f5f2';
      c.font = '600 20px "Overpass Variable", Arial, sans-serif';
      c.fillText(l, 815, y + 22);
    }
  });
}

function stackTexture() {
  return canvasTexture(384, 512, (c) => {
    c.fillStyle = '#17181a';
    c.fillRect(0, 0, 384, 512);
    const slot = (x: number, y: number, w: number, h: number, f: string) => {
      c.fillStyle = f;
      c.beginPath();
      c.roundRect(x, y, w, h, 10);
      c.fill();
    };
    for (const x of [22, 200]) {
      slot(x, 18, 162, 96, '#060607');
      c.fillStyle = '#26282b';
      for (let i = 0; i < 5; i++) c.fillRect(x + 10, 30 + i * 17, 142, 6);
    }
    slot(22, 134, 340, 158, '#0d0e10');
    slot(96, 150, 192, 46, '#0b1f16');
    c.fillStyle = '#7ff0b4';
    c.font = '600 32px "Overpass Variable", monospace';
    c.textAlign = 'center';
    c.fillText('FM 98.4', 192, 184);
    for (let i = 0; i < 6; i++) slot(44 + i * 51, 236, 42, 30, '#2a2c2f');
    slot(60, 212, 264, 9, '#000');
    slot(22, 312, 340, 180, '#0d0e10');
    c.strokeStyle = '#dfe3e5';
    c.lineWidth = 3;
    for (const x of [78, 192, 306]) {
      c.beginPath();
      c.arc(x, 402, 47, Math.PI * 0.8, Math.PI * 2.2);
      c.stroke();
    }
  });
}

export interface InteriorRig {
  cabinDetail: Object3D;
  steeringWheel: Object3D;
  speedNeedle: Object3D;
  rpmNeedle: Object3D;
  handbrakeLever: Object3D;
  selector: Object3D;
  throttlePedal: Object3D;
  brakePedal: Object3D;
}

/** Adds the whole cabin to `root` and returns the moving bits. */
export function buildInterior(root: Object3D, body: Field, mat: CarMaterials, detail: number): InteriorRig {
  const cell = [0.045, 0.034, 0.027][detail - 1] ?? 0.034;
  const add = (g: BufferGeometry, m: Material, parent: Object3D = root, x = 0, y = 0, z = 0): Mesh => {
    const mesh = new Mesh(g, m);
    mesh.position.set(x, y, z);
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  const merged = (list: BufferGeometry[]) => mergeGeometries(list.map(indexed));
  const small = new Group();
  root.add(small);

  // Seats ---------------------------------------------------------------------
  const seat = SurfaceMesh.polygonize(frontSeat, [-0.33, 0.24, -0.72], [0.33, 1.26, 0.36], cell).toGeometry('front', 9);
  for (const x of [DRIVER_X, -DRIVER_X]) add(seat, mat.fabric, root, x, 0, -0.05);
  const bench: Field = (x, y, z) => Math.max(rearBench(x, y, z), body(x, y, z) + 0.065);
  add(SurfaceMesh.polygonize(bench, [-0.72, 0.24, -1.55], [0.72, 1.24, -0.42], cell * 1.15).toGeometry('front', 9), mat.fabric);
  const rails: BufferGeometry[] = [];
  for (const x of [DRIVER_X, -DRIVER_X]) {
    for (const s of [-1, 1]) rails.push(new BoxGeometry(0.03, 0.1, 0.42).translate(x + s * 0.18, 0.27, -0.04));
    for (const s of [-1, 1]) rails.push(new CylinderGeometry(0.006, 0.006, 0.14, 8).rotateX(-21 * DEG).translate(x + s * 0.055, 1.045, -0.505));
  }
  add(merged(rails), mat.disc, small);

  // Dashboard, console, floor ---------------------------------------------------
  add(SurfaceMesh.polygonize(dashField(body), [-0.8, 0.42, 0.46], [0.8, 1.08, 1.14], cell).toGeometry('front', 17), mat.plastic);
  const floor: Field = (x, y, z) => {
    let d = Math.max(y - 0.262, 0.2 - y);
    d = blend(d, rbox(x, y - 0.3, z, 0.1, 0.09, 1.5, 0.05), 0.05);
    d = Math.max(d, Math.max(z - 0.98, -1.62 - z));
    return Math.max(d, body(x, y, z) + 0.035);
  };
  add(SurfaceMesh.polygonize(floor, [-0.86, 0.16, -1.66], [0.86, 0.46, 1.02], cell * 1.7).toGeometry('top', 6), mat.carpet);
  const console_ = [
    new RoundedBoxGeometry(0.2, 0.2, 0.62, 3, 0.035).translate(0, 0.38, 0.32),
    new RoundedBoxGeometry(0.19, 0.16, 0.4, 3, 0.04).translate(0, 0.43, -0.22),
  ];
  add(merged(console_), mat.plastic);
  const shelf = new BoxGeometry(1.24, 0.03, 0.34).translate(0, 1.012, -1.42);
  const bulkhead = new BoxGeometry(1.34, 0.62, 0.03).translate(0, 0.72, -1.5);
  const firewall = new BoxGeometry(1.42, 0.7, 0.03).translate(0, 0.6, 0.98);
  add(merged([shelf, bulkhead, firewall]), mat.carpet);

  // Instrument cluster ----------------------------------------------------------
  const cluster = new Group();
  cluster.position.set(DRIVER_X, 0.95, 0.652);
  cluster.rotation.set(-9 * DEG, Math.PI, 0, 'YXZ');
  small.add(cluster);
  const faceTex = clusterTexture();
  const face = new MeshStandardMaterial({ map: faceTex, emissive: '#ffffff', emissiveMap: faceTex, emissiveIntensity: 0.55, roughness: 0.6, envMapIntensity: 0.2 });
  face.name = 'gauge_face';
  add(new PlaneGeometry(0.33, 0.1083), face, cluster);
  const needleMat = new MeshStandardMaterial({ color: '#ff3b1f', emissive: '#ff3216', emissiveIntensity: 1.3, roughness: 0.5 });
  const needle = (px: number, len: number): Object3D => {
    const p = new Group();
    p.position.set(((px - 512) / 1024) * 0.33, -((172 - 168) / 336) * 0.1083, 0.004);
    add(new BoxGeometry(0.0016, len, 0.0012).translate(0, len * 0.42, 0), needleMat, p);
    add(new CylinderGeometry(0.0065, 0.0065, 0.005, 16).rotateX(Math.PI / 2), mat.rubber, p);
    p.rotation.z = GAUGE.sweep / 2;
    cluster.add(p);
    return p;
  };
  const rpmNeedle = needle(205, 0.036);
  const speedNeedle = needle(512, 0.043);

  // Centre stack ------------------------------------------------------------------
  const stackMat = new MeshStandardMaterial({ map: stackTexture(), roughness: 0.55, envMapIntensity: 0.3 });
  const stack = add(new PlaneGeometry(0.2, 0.267), stackMat, small, 0, 0.785, 0.5585);
  stack.rotation.set(0, Math.PI, 0);
  for (const x of [-0.0594, 0, 0.0594]) add(new CylinderGeometry(0.016, 0.018, 0.016, 20).rotateX(Math.PI / 2), mat.trim, small, x, 0.709, 0.551);

  // Steering column -----------------------------------------------------------------
  const column = new Group();
  column.position.set(DRIVER_X, 0.862, 0.462);
  column.rotation.set(-24 * DEG, Math.PI, 0, 'YXZ');
  small.add(column);
  add(new CylinderGeometry(0.045, 0.055, 0.2, 18).rotateX(Math.PI / 2).translate(0, 0, -0.11), mat.plastic, column);
  for (const s of [-1, 1]) add(new CylinderGeometry(0.006, 0.009, 0.15, 8).rotateZ(Math.PI / 2).translate(s * 0.1, 0.01, -0.05), mat.rubber, column);
  const steeringWheel = new Group();
  column.add(steeringWheel);
  const parts = [new TorusGeometry(0.184, 0.0155, detail > 1 ? 14 : 8, detail > 1 ? 60 : 32)];
  const spoke = (a: number, w: number) => new RoundedBoxGeometry(0.125, w, 0.02, 2, 0.008).translate(0.118, 0, -0.006).rotateZ(a) as unknown as TorusGeometry;
  parts.push(spoke(8 * DEG, 0.04), spoke(172 * DEG, 0.04), spoke(-58 * DEG, 0.036), spoke(238 * DEG, 0.036));
  add(merged(parts), mat.rubber, steeringWheel);
  add(new SphereGeometry(1, 28, 18).scale(0.083, 0.071, 0.03), mat.plastic, steeringWheel);
  const badge = new TorusGeometry(0.013, 0.0017, 8, 28).scale(1.4, 1, 1);
  const badgeIn = new TorusGeometry(0.0062, 0.0015, 8, 20).scale(0.85, 1.9, 1);
  add(merged([badge, badgeIn]), mat.chrome, steeringWheel, 0, 0.004, 0.0295);

  // Levers and pedals -----------------------------------------------------------------
  const selector = new Group();
  selector.position.set(0.02, 0.475, 0.3);
  small.add(selector);
  add(new CylinderGeometry(0.007, 0.009, 0.13, 10).translate(0, 0.065, 0), mat.chrome, selector);
  add(new RoundedBoxGeometry(0.045, 0.075, 0.05, 3, 0.02).translate(0, 0.15, 0), mat.rubber, selector);
  const handbrakeLever = new Group();
  handbrakeLever.position.set(-0.02, 0.5, -0.12);
  small.add(handbrakeLever);
  add(new RoundedBoxGeometry(0.034, 0.036, 0.26, 3, 0.014).translate(0, 0.02, 0.14), mat.rubber, handbrakeLever);
  add(new CylinderGeometry(0.008, 0.008, 0.03, 10).rotateX(Math.PI / 2).translate(0, 0.02, 0.28), mat.chrome, handbrakeLever);
  const pedal = (x: number, w: number) => {
    const p = new Group();
    p.position.set(x, 0.56, 0.86);
    small.add(p);
    add(merged([new BoxGeometry(0.016, 0.24, 0.016).translate(0, -0.12, 0), new RoundedBoxGeometry(w, 0.075, 0.018, 2, 0.006).translate(0, -0.235, -0.012)]), mat.rubber, p);
    return p;
  };
  const throttlePedal = pedal(DRIVER_X - 0.1, 0.05);
  const brakePedal = pedal(DRIVER_X + 0.02, 0.1);

  // Mirror and visors --------------------------------------------------------------------
  const mirror = new Group();
  mirror.position.set(-0.01, 1.318, 0.45);
  mirror.rotation.set(0.08, 0.16, 0);
  small.add(mirror);
  add(new RoundedBoxGeometry(0.2, 0.056, 0.03, 3, 0.014), mat.rubber, mirror);
  const silvered = new MeshStandardMaterial({ color: '#7f888c', metalness: 1, roughness: 0.03, envMapIntensity: 0.8 });
  add(new PlaneGeometry(0.184, 0.041).rotateY(Math.PI).translate(0, 0, -0.0165), silvered, mirror);
  add(new CylinderGeometry(0.008, 0.008, 0.07, 8).rotateX(0.5).translate(0, 0.045, 0.03), mat.rubber, mirror);
  for (const x of [DRIVER_X, -DRIVER_X]) {
    const visor = add(new RoundedBoxGeometry(0.36, 0.014, 0.14, 2, 0.006), mat.plasticLight, small, x, 1.372, 0.2);
    visor.rotation.x = 0.16;
  }
  return { cabinDetail: small, steeringWheel, speedNeedle, rpmNeedle, handbrakeLever, selector, throttlePedal, brakePedal };
}

export const DRIVER_EYE = new Vector3(DRIVER_X, 1.175, 0.0);
