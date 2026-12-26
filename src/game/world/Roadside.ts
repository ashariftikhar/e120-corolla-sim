import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  SRGBColorSpace,
  Vector3,
  type Scene,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, rng, wrap } from '../core/math';
import { canvasTexture } from '../vehicle/body/materials';
import { LAMP_OFFSET, LAMP_SPACING } from './Ground';
import { ROAD, type Closure, type Track } from './Track';
import type { WorldTextures } from './textures';

export interface Obstacle {
  x: number;
  y: number;
  z: number;
  /** Half extents and heading. */
  hx: number;
  hy: number;
  hz: number;
  turn: number;
}

interface Cone {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  tilt: number;
  spin: number;
  dir: number;
  /** 0 standing, 1 flying, 2 settled. */
  state: 0 | 1 | 2;
}

const paintBox = (g: BufferGeometry, color: string): BufferGeometry => {
  const c = new Color(color);
  const n = g.getAttribute('position').count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new BufferAttribute(a, 3));
  return g;
};

const SIGN_FONT = '"Overpass Variable", "Highway Gothic", Arial, sans-serif';

/** Everything built beside the road: rails, posts, lamps, houses, gates, roadworks. */
export class Roadside {
  readonly obstacles: Obstacle[] = [];
  onConeHit: (() => void) | null = null;

  private readonly group = new Group();
  private readonly works = new Group();
  private readonly gates: { board: Mesh; tex: CanvasTexture; strips: MeshStandardMaterial }[] = [];
  private readonly lampHead: MeshStandardMaterial;
  private readonly windows: MeshStandardMaterial;
  private readonly reflectors: MeshStandardMaterial;
  private cones: Cone[] = [];
  private coneMesh: InstancedMesh | null = null;
  private arrow: MeshStandardMaterial | null = null;
  private readonly m = new Matrix4();
  private readonly q = new Quaternion();
  private readonly up = new Vector3(0, 1, 0);

  constructor(
    scene: Scene,
    private readonly track: Track,
    tex: WorldTextures,
    village: [number, number],
    readonly gateAt: number[],
  ) {
    this.lampHead = new MeshStandardMaterial({ color: '#d9d4c6', emissive: '#ffb56b', emissiveIntensity: 0, roughness: 0.5 });
    this.reflectors = new MeshStandardMaterial({ vertexColors: true, roughness: 0.6, emissive: '#ffffff', emissiveIntensity: 0 });
    this.windows = this.facadeMaterial(tex);
    this.buildRails();
    this.buildPosts();
    this.buildLamps(village);
    this.buildHouses(village);
    this.buildChevrons();
    this.buildPowerLine();
    gateAt.forEach((s, i) => this.buildGate(s, i));
    scene.add(this.group, this.works);
  }

  /** Matrix for an object at (s, d) facing along the road. */
  private place(s: number, d: number, lift = 0, turn = 0, scale = 1): Matrix4 {
    const p = { x: 0, y: 0, z: 0 };
    this.track.point(s, d, p);
    const y = Math.abs(d) > ROAD.verge ? this.track.height(p.x, p.z, this.track.project(p.x, p.z)) : p.y;
    this.q.setFromAxisAngle(this.up, this.track.heading(s) + turn);
    return this.m.compose(new Vector3(p.x, y + lift, p.z), this.q, new Vector3(scale, scale, scale)).clone();
  }

  private instanced(g: BufferGeometry, mat: MeshStandardMaterial, at: Matrix4[], parent = this.group, shadow = true): InstancedMesh {
    const mesh = new InstancedMesh(g, mat, Math.max(1, at.length));
    at.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.count = at.length;
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    parent.add(mesh);
    return mesh;
  }

  /** Galvanised W-beam, extruded along every flagged stretch. */
  private buildRails(): void {
    const { track } = this;
    const steel = new MeshStandardMaterial({ color: '#8d9296', metalness: 0.75, roughness: 0.48, side: DoubleSide });
    const profile: [number, number][] = [[0.0, 0.43], [-0.05, 0.48], [-0.05, 0.54], [0.01, 0.585], [-0.05, 0.63], [-0.05, 0.69], [0.0, 0.74]];
    const posts: Matrix4[] = [];
    const pos: number[] = [];
    const idx: number[] = [];
    const p = { x: 0, y: 0, z: 0 };
    for (const [side, flags] of [[1, track.railLeft], [-1, track.railRight]] as const) {
      let open = false;
      for (let i = 0; i <= track.count; i += 2) {
        const on = flags[wrap(i, track.count)] === 1;
        if (on) {
          const s = i * track.ds;
          const o = pos.length / 3;
          for (const [dx, h] of profile) {
            track.point(s, side * (ROAD.rail + dx), p);
            pos.push(p.x, p.y + h, p.z);
          }
          if (open) {
            const w = profile.length;
            for (let j = 0; j < w - 1; j++) {
              const a = o - w + j;
              const b = o + j;
              if (side > 0) idx.push(a, b, a + 1, a + 1, b, b + 1);
              else idx.push(a, a + 1, b, a + 1, b + 1, b);
            }
          }
          posts.push(this.place(s, side * (ROAD.rail + 0.09), 0.36));
        }
        open = on;
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const rail = new Mesh(g, steel);
    rail.castShadow = rail.receiveShadow = true;
    this.group.add(rail);
    this.instanced(new BoxGeometry(0.1, 0.78, 0.07), steel, posts);
  }

  /** White delineator posts: the strongest cue for speed on a country road. */
  private buildPosts(): void {
    const g = mergeGeometries([
      paintBox(new BoxGeometry(0.11, 0.95, 0.07).translate(0, 0.475, 0), '#e6e7e3'),
      paintBox(new BoxGeometry(0.115, 0.2, 0.075).translate(0, 0.76, 0), '#101113'),
      paintBox(new BoxGeometry(0.05, 0.13, 0.082).translate(0, 0.76, 0), '#f3b25a'),
    ]);
    const at: Matrix4[] = [];
    for (let s = 12; s < this.track.length; s += 48) for (const side of [1, -1]) at.push(this.place(s, side * 8.72));
    this.instanced(g, this.reflectors, at);
  }

  private buildLamps(v: [number, number]): void {
    const L = this.track.length;
    const span = wrap(v[1] - v[0], L);
    const steel = new MeshStandardMaterial({ color: '#6f7478', metalness: 0.7, roughness: 0.5 });
    const at: Matrix4[] = [];
    for (let u = LAMP_SPACING / 2; u < span; u += LAMP_SPACING) {
      const s = wrap(v[0] + u, L);
      at.push(this.place(s, -LAMP_OFFSET - 0.5));
      this.solid(s, -LAMP_OFFSET - 0.5, 0.12, 3, 0.12);
    }
    const pole = mergeGeometries([
      new CylinderGeometry(0.05, 0.095, 7.6, 10).translate(0, 3.8, 0),
      new CylinderGeometry(0.035, 0.05, 2.5, 8).rotateZ(-Math.PI / 2 + 0.12).translate(1.2, 7.7, 0),
    ]);
    this.instanced(pole, steel, at);
    this.instanced(new BoxGeometry(0.62, 0.09, 0.24).translate(2.5, 7.8, 0), this.lampHead, at, this.group, false);
  }

  private facadeMaterial(tex: WorldTextures): MeshStandardMaterial {
    const img = tex.facade.image as CanvasImageSource;
    // Dark panes in the photo become lit windows after dusk (the door is excluded).
    const lit = canvasTexture(512, 288, (c) => {
      c.drawImage(img, 0, 0, 512, 288);
      const d = c.getImageData(0, 0, 512, 288);
      for (let i = 0; i < d.data.length; i += 4) {
        const x = (i / 4) % 512;
        const y = Math.floor(i / 4 / 512);
        const l = d.data[i] + d.data[i + 1] + d.data[i + 2];
        const door = x > 215 && x < 292 && y > 150;
        const pane = l < 190 && !door && (x < 190 || y < 130);
        d.data.set(pane ? [255, 196, 118, 255] : [0, 0, 0, 255], i);
      }
      c.putImageData(d, 0, 0);
    });
    return new MeshStandardMaterial({ map: tex.facade, vertexColors: true, roughness: 0.92, emissive: '#ffffff', emissiveMap: lit, emissiveIntensity: 0 });
  }

  private buildHouses(v: [number, number]): void {
    const L = this.track.length;
    const span = wrap(v[1] - v[0], L);
    const r = rng(41);
    const walls: BufferGeometry[] = [];
    const roofs: BufferGeometry[] = [];
    const tints = ['#ffffff', '#f3ead6', '#efe0c2', '#e6e4dd', '#e9d3bd', '#dfe3e0'];
    const tileTex = canvasTexture(128, 128, (c) => {
      c.fillStyle = '#7a3f30';
      c.fillRect(0, 0, 128, 128);
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
        c.fillStyle = `hsl(${12 + r() * 10} ${35 + r() * 16}% ${24 + r() * 12}%)`;
        c.fillRect(x * 16 + (y % 2) * 8, y * 16, 15, 14);
        c.fillStyle = 'rgba(0,0,0,.4)';
        c.fillRect(x * 16 + (y % 2) * 8, y * 16 + 13, 16, 3);
      }
    });
    const roofMat = new MeshStandardMaterial({ map: tileTex, roughness: 0.88 });
    const face = (w: number, h: number, u0: number, u1: number) => {
      const g = new PlaneGeometry(w, h).translate(0, h / 2, 0);
      const uv = g.getAttribute('uv');
      for (let i = 0; i < uv.count; i++) uv.setX(i, u0 + (u1 - u0) * uv.getX(i));
      return g;
    };
    for (let u = 16; u < span - 10; u += 25 + r() * 11) {
      for (const side of [1, -1]) {
        if (r() < 0.2) continue;
        const s = wrap(v[0] + u + r() * 6, L);
        const d = side * (21 + r() * 7);
        const W = 10.5 + r() * 2;
        const D = 8 + r() * 1.5;
        const H = W * 0.555;
        const base = this.place(s, d, -0.35, side > 0 ? -Math.PI / 2 : Math.PI / 2);
        const color = tints[Math.floor(r() * tints.length)];
        const parts: BufferGeometry[] = [
          face(W, H, 0, 1).translate(0, 0, D / 2),
          face(W, H, 0, 1).rotateY(Math.PI).translate(0, 0, -D / 2),
          face(D, H, 0.02, 0.13).rotateY(Math.PI / 2).translate(W / 2, 0, 0),
          face(D, H, 0.02, 0.13).rotateY(-Math.PI / 2).translate(-W / 2, 0, 0),
        ];
        // Gable ends.
        const rise = 2.7;
        for (const e of [1, -1]) {
          const g = new BufferGeometry();
          g.setAttribute('position', new Float32BufferAttribute([(W / 2) * e, H, (D / 2) * e, (W / 2) * e, H, (-D / 2) * e, (W / 2) * e, H + rise, 0], 3));
          g.setAttribute('normal', new Float32BufferAttribute([e, 0, 0, e, 0, 0, e, 0, 0], 3));
          g.setAttribute('uv', new Float32BufferAttribute([0.02, 0.4, 0.12, 0.4, 0.07, 0.6], 2));
          g.setIndex([0, 1, 2]);
          parts.push(g);
        }
        for (const g of parts) walls.push(paintBox(g, color).applyMatrix4(base));
        const slope = Math.hypot(D / 2 + 0.5, rise * ((D / 2 + 0.5) / (D / 2)));
        const angle = Math.atan2(rise, D / 2);
        for (const e of [1, -1]) {
          const g = new BoxGeometry(W + 0.9, 0.14, slope).translate(0, 0, (slope / 2) * e).rotateX(angle * e).translate(0, H + rise + 0.05, 0);
          const uv = g.getAttribute('uv');
          for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 6, uv.getY(i) * 3);
          roofs.push(g.applyMatrix4(base));
        }
        roofs.push(new BoxGeometry(0.7, 1.5, 0.7).translate(W * 0.28, H + rise + 0.2, 0.9).applyMatrix4(base));
        const e = new Vector3().setFromMatrixPosition(base);
        this.obstacles.push({ x: e.x, y: e.y + 3, z: e.z, hx: D / 2, hy: 3, hz: W / 2, turn: this.track.heading(s) });
      }
    }
    for (const [list, mat] of [[walls, this.windows], [roofs, roofMat]] as const) {
      const mesh = new Mesh(mergeGeometries(list), mat);
      mesh.castShadow = mesh.receiveShadow = true;
      this.group.add(mesh);
    }
  }

  private buildChevrons(): void {
    const { track } = this;
    const at: Matrix4[] = [];
    for (let s = 0; s < track.length; s += 17) {
      const k = track.read(track.k, s);
      if (Math.abs(k) < 1 / 135) continue;
      const side = -Math.sign(k);
      at.push(this.place(s, side * 10.6, 1.25, Math.PI + side * 0.28).multiply(new Matrix4().makeScale(-side, 1, 1)));
    }
    const face = canvasTexture(128, 128, (c) => {
      c.fillStyle = '#b3181c';
      c.fillRect(0, 0, 128, 128);
      c.strokeStyle = '#f6f6f2';
      c.lineWidth = 26;
      c.beginPath();
      c.moveTo(38, 8);
      c.lineTo(86, 64);
      c.lineTo(38, 120);
      c.stroke();
    });
    const board = new MeshStandardMaterial({ map: face, roughness: 0.5, side: DoubleSide, emissive: '#ffffff', emissiveMap: face, emissiveIntensity: 0.03 });
    this.instanced(new PlaneGeometry(0.85, 0.85), board, at);
    const steel = new MeshStandardMaterial({ color: '#7d8286', metalness: 0.6, roughness: 0.5 });
    this.instanced(new CylinderGeometry(0.035, 0.035, 1.7, 8).translate(0, -0.75, -0.03), steel, at);
  }

  /** Wooden poles with sagging wires along one side of the valley. */
  private buildPowerLine(): void {
    const wood = new MeshStandardMaterial({ color: '#54483c', roughness: 0.95 });
    const at: Matrix4[] = [];
    const tops: Vector3[][] = [];
    for (let s = 520; s < 1560; s += 42) {
      const m = this.place(s, 15.5);
      at.push(m);
      tops.push([-0.8, 0, 0.8].map((x) => new Vector3(x, 8.35, 0).applyMatrix4(m)));
      const p = new Vector3().setFromMatrixPosition(m);
      this.obstacles.push({ x: p.x, y: p.y + 2, z: p.z, hx: 0.17, hy: 3, hz: 0.17, turn: 0 });
    }
    this.instanced(mergeGeometries([new CylinderGeometry(0.11, 0.16, 8.8, 9).translate(0, 4.2, 0), new BoxGeometry(2, 0.12, 0.12).translate(0, 8.2, 0)]), wood, at);
    const line: number[] = [];
    for (let i = 0; i < tops.length - 1; i++) {
      for (let w = 0; w < 3; w++) {
        const a = tops[i][w];
        const b = tops[i + 1][w];
        for (let k = 0; k < 8; k++) {
          for (const t of [k / 8, (k + 1) / 8]) {
            const v = a.clone().lerp(b, t);
            line.push(v.x, v.y - 0.95 * 4 * t * (1 - t), v.z);
          }
        }
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(line, 3));
    this.group.add(new LineSegments(g, new LineBasicMaterial({ color: '#1c1d1f', transparent: true, opacity: 0.6 })));
  }

  private solid(s: number, d: number, hx: number, hy: number, hz: number): void {
    const p = { x: 0, y: 0, z: 0 };
    this.track.point(s, d, p);
    this.obstacles.push({ x: p.x, y: p.y + hy, z: p.z, hx, hy, hz, turn: this.track.heading(s) });
  }

  private buildGate(s: number, index: number): void {
    const { group } = this;
    const steel = new MeshStandardMaterial({ color: '#868c90', metalness: 0.7, roughness: 0.45 });
    const strips = new MeshStandardMaterial({ color: '#1a1c1e', emissive: '#ffb02e', emissiveIntensity: 1.5 });
    const g = new Group();
    g.applyMatrix4(this.place(s, 0));
    const frame = mergeGeometries([
      new CylinderGeometry(0.13, 0.16, 6.6, 12).translate(10.4, 3.1, 0),
      new CylinderGeometry(0.13, 0.16, 6.6, 12).translate(-10.4, 3.1, 0),
      new BoxGeometry(21, 0.16, 0.16).translate(0, 6.35, 0.22),
      new BoxGeometry(21, 0.16, 0.16).translate(0, 6.35, -0.22),
      new BoxGeometry(21, 0.12, 0.12).translate(0, 5.75, 0),
    ]);
    const mesh = new Mesh(frame, steel);
    mesh.castShadow = true;
    const el = document.createElement('canvas');
    el.width = 1024;
    el.height = 320;
    const tex = new CanvasTexture(el);
    tex.colorSpace = SRGBColorSpace;
    tex.anisotropy = 8;
    // Retro-reflective sign: readable at night without glowing by day.
    const mat = new MeshStandardMaterial({ map: tex, roughness: 0.42, emissive: '#ffffff', emissiveMap: tex, emissiveIntensity: 0.06 });
    const board = new Mesh(new PlaneGeometry(6.6, 2.06).rotateY(Math.PI), mat);
    board.position.set(-3.7, 6.45, -0.34);
    const back = new Mesh(new BoxGeometry(6.6, 2.06, 0.06), steel);
    back.position.set(-3.7, 6.45, -0.29);
    board.castShadow = false;
    const bar = new Mesh(new BoxGeometry(13.6, 0.09, 0.09).translate(0, 5.66, -0.1), strips);
    g.add(mesh, board, back, bar);
    // Transverse line on the road under the gate.
    const lineMat = new MeshStandardMaterial({ color: '#b9b9b2', roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const line = new Mesh(new PlaneGeometry(13.9, 0.4).rotateX(-Math.PI / 2).translate(0, 0.015, 0), lineMat);
    line.receiveShadow = true;
    g.add(line);
    group.add(g);
    for (const d of [10.4, -10.4]) this.solid(s, d, 0.2, 3, 0.2);
    this.gates[index] = { board, tex, strips };
  }

  /** Repaint a gantry: place name style sign plus the blue minimum-speed disc. */
  setGate(index: number, title: string, minSpeed: number, state: 'ahead' | 'passed' | 'missed'): void {
    const g = this.gates[index];
    if (!g) return;
    const c = (g.tex.image as HTMLCanvasElement).getContext('2d')!;
    c.fillStyle = '#0d4a9c';
    c.fillRect(0, 0, 1024, 320);
    c.strokeStyle = '#f5f7f7';
    c.lineWidth = 9;
    c.beginPath();
    c.roundRect(14, 14, 996, 292, 30);
    c.stroke();
    c.fillStyle = '#f5f7f7';
    c.textBaseline = 'middle';
    c.textAlign = 'left';
    c.font = `700 104px ${SIGN_FONT}`;
    c.fillText(title, 330, 118, 650);
    c.font = `500 60px ${SIGN_FONT}`;
    c.fillText(`Minimum ${minSpeed} km/h`, 332, 220, 640);
    c.fillStyle = '#2f7fe0';
    c.beginPath();
    c.arc(174, 160, 118, 0, 7);
    c.fill();
    c.lineWidth = 11;
    c.beginPath();
    c.arc(174, 160, 108, 0, 7);
    c.stroke();
    c.fillStyle = '#ffffff';
    c.textAlign = 'center';
    c.font = `800 124px ${SIGN_FONT}`;
    c.fillText(String(minSpeed), 174, 172);
    g.tex.needsUpdate = true;
    const color = { ahead: '#ffb02e', passed: '#38e07b', missed: '#ff4030' }[state];
    g.strips.emissive.set(color);
  }

  /** Rebuild the lane closures for a level: taper of cones, barrier line, arrow board. */
  setClosures(list: Closure[]): void {
    const { track } = this;
    // Free the previous level's roadworks on the GPU too.
    for (const o of [...this.works.children] as InstancedMesh[]) {
      o.geometry.dispose();
      const m = o.material as MeshStandardMaterial;
      m.map?.dispose();
      m.dispose();
      o.dispose();
    }
    this.works.clear();
    this.cones = [];
    const barrier: Matrix4[] = [];
    const boards: Matrix4[] = [];
    const p = { x: 0, y: 0, z: 0 };
    for (const c of list) {
      const len = c.s1 - c.s0;
      for (let u = 1; u < len; u += 3.2) {
        const s = c.s0 + u;
        const e = track.closureEdge(c, s);
        if (!Number.isFinite(e) || e > ROAD.verge) continue;
        track.point(s, c.side * (e - 0.12), p);
        this.cones.push({ x: p.x, y: p.y, z: p.z, vx: 0, vy: 0, vz: 0, tilt: 0, spin: 0, dir: 0, state: 0 });
      }
      for (let u = 44; u < len - 16; u += 2.05) barrier.push(this.place(c.s0 + u, c.side * (track.closureEdge(c, c.s0 + u) + 0.5)));
      const entry = c.side < 0 ? c.s0 + 34 : c.s1 - 34;
      boards.push(this.place(entry, c.side * 6.3, 0, c.side < 0 ? Math.PI : 0));
    }
    const block = mergeGeometries([
      paintBox(new BoxGeometry(0.42, 0.34, 1.98).translate(0, 0.17, 0), '#f1f1ec'),
      paintBox(new BoxGeometry(0.24, 0.5, 1.96).translate(0, 0.58, 0), '#c8281e'),
    ]);
    // Alternate red and white blocks.
    const mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.55 });
    this.instanced(block, mat, barrier.filter((_, i) => i % 2 === 0), this.works);
    const white = mergeGeometries([paintBox(new BoxGeometry(0.42, 0.34, 1.98).translate(0, 0.17, 0), '#c8281e'), paintBox(new BoxGeometry(0.24, 0.5, 1.96).translate(0, 0.58, 0), '#f1f1ec')]);
    this.instanced(white, mat, barrier.filter((_, i) => i % 2 === 1), this.works);

    const cone = mergeGeometries([
      paintBox(new BoxGeometry(0.42, 0.04, 0.42).translate(0, 0.02, 0).toNonIndexed(), '#1b1b1c'),
      paintBox(new ConeGeometry(0.155, 0.72, 14).translate(0, 0.4, 0).toNonIndexed(), '#ff5a14'),
      paintBox(new CylinderGeometry(0.082, 0.118, 0.17, 14, 1, true).translate(0, 0.44, 0).toNonIndexed(), '#f4f4f0'),
    ]);
    this.coneMesh = this.instanced(cone, mat, this.cones.map((c) => new Matrix4().makeTranslation(c.x, c.y, c.z)), this.works);

    const face = canvasTexture(256, 160, (c) => {
      c.fillStyle = '#0a0a0b';
      c.fillRect(0, 0, 256, 160);
      c.fillStyle = '#ffb52e';
      const dot = (x: number, y: number) => {
        c.beginPath();
        c.arc(x, y, 7, 0, 7);
        c.fill();
      };
      for (let i = 0; i < 9; i++) dot(48 + i * 20, 80);
      for (let i = 1; i < 4; i++) {
        dot(48 + i * 18, 80 - i * 18);
        dot(48 + i * 18, 80 + i * 18);
      }
    });
    this.arrow = new MeshStandardMaterial({ map: face, emissive: '#ffffff', emissiveMap: face, emissiveIntensity: 2 });
    this.instanced(new PlaneGeometry(1.9, 1.2).translate(0, 1.9, 0.07), this.arrow, boards, this.works, false);
    const dark = new MeshStandardMaterial({ color: '#d98a1c', roughness: 0.6 });
    this.instanced(mergeGeometries([new BoxGeometry(2.05, 1.35, 0.1).translate(0, 1.9, 0), new BoxGeometry(0.12, 1.2, 0.12).translate(0, 0.75, 0), new BoxGeometry(1.5, 0.25, 1.3).translate(0, 0.35, -0.3)]), dark, boards, this.works);
  }

  /**
   * Cones are light: they get knocked away by a small ballistic model instead of
   * loading the rigid-body solver. `car` gives the footprint and velocity.
   */
  update(dt: number, time: number, night: number, car: { x: number; z: number; fx: number; fz: number; vx: number; vz: number }): void {
    this.lampHead.emissiveIntensity = night * 9;
    this.windows.emissiveIntensity = clamp(night * 1.3 - 0.2) * 0.9;
    this.reflectors.emissiveIntensity = night * 0.05;
    for (const g of this.gates) {
      const m = g.board.material as MeshStandardMaterial;
      m.emissiveIntensity = 0.05 + night * 0.16;
    }
    if (this.arrow) this.arrow.emissiveIntensity = (time * 1.4) % 1 < 0.62 ? 2.6 : 0.05;

    const mesh = this.coneMesh;
    if (!mesh) return;
    let dirty = false;
    const g = { s: 0, d: 0, i: -1 };
    this.cones.forEach((c, i) => {
      if (c.state === 0) {
        const dx = c.x - car.x;
        const dz = c.z - car.z;
        if (dx * dx + dz * dz > 9) return;
        const along = dx * car.fx + dz * car.fz;
        const across = dx * car.fz - dz * car.fx;
        if (Math.abs(along) > 2.3 || Math.abs(across) > 1.0) return;
        const v = Math.hypot(car.vx, car.vz);
        if (v < 0.4) return;
        c.state = 1;
        const kick = 0.75 + Math.random() * 0.45;
        const out = Math.sign(across || 1) * (0.8 + v * 0.12);
        c.vx = car.vx * kick + car.fz * out;
        c.vz = car.vz * kick - car.fx * out;
        c.vy = 1.2 + v * 0.13 * Math.random();
        c.spin = 3 + v * 0.5;
        c.dir = Math.random() * 6.28;
        this.onConeHit?.();
      }
      if (c.state !== 1) return;
      c.vy -= 9.8 * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.z += c.vz * dt;
      c.tilt += c.spin * dt;
      this.track.project(c.x, c.z, -1, g);
      const floor = this.track.height(c.x, c.z, g) + 0.1;
      if (c.y < floor) {
        c.y = floor;
        c.vy = Math.abs(c.vy) * 0.32;
        c.vx *= 0.72;
        c.vz *= 0.72;
        c.spin *= 0.6;
        if (Math.hypot(c.vx, c.vz) < 0.5 && c.vy < 0.6) {
          c.state = 2;
          c.tilt = Math.PI / 2;
        }
      }
      this.q.setFromAxisAngle(new Vector3(Math.cos(c.dir), 0, Math.sin(c.dir)), c.tilt);
      mesh.setMatrixAt(i, this.m.compose(new Vector3(c.x, c.y, c.z), this.q, new Vector3(1, 1, 1)));
      dirty = true;
    });
    if (dirty) mesh.instanceMatrix.needsUpdate = true;
  }
}
