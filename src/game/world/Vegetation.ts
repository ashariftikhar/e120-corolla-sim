import {
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  HalfFloatType,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OrthographicCamera,
  PlaneGeometry,
  Quaternion,
  Scene,
  Vector3,
  WebGLRenderTarget,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { QUALITY, type QualityId } from '../config';
import { TAU, clamp, fbm2, lerp, rng, smoothstep, wrapDelta } from '../core/math';
import { WATER_LEVEL, naturalHeight, type Track } from './Track';
import type { WorldTextures } from './textures';

interface TreeModel {
  foliage: BufferGeometry;
  trunk: BufferGeometry;
  spruce: boolean;
  height: number;
  radius: number;
}

export interface TreeSpot {
  x: number;
  y: number;
  z: number;
  scale: number;
  turn: number;
  kind: number;
  shade: number;
}

/** Accumulates textured quads with custom normals and baked shading. */
class CardBuilder {
  private pos: number[] = [];
  private nor: number[] = [];
  private uv: number[] = [];
  private col: number[] = [];
  private idx: number[] = [];

  /** Quad centred at c spanned by half-vectors u and v. */
  add(c: Vector3, u: Vector3, v: Vector3, normal: (p: Vector3) => Vector3, shade: (p: Vector3) => number): void {
    const o = this.pos.length / 3;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = c.clone().addScaledVector(u, a).addScaledVector(v, b);
      const n = normal(p);
      const s = shade(p);
      this.pos.push(p.x, p.y, p.z);
      this.nor.push(n.x, n.y, n.z);
      this.uv.push((a + 1) / 2, (b + 1) / 2);
      this.col.push(s, s, s);
    }
    this.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.setIndex(this.idx);
    return g;
  }
}

const limb = (a: Vector3, b: Vector3, ra: number, rb: number): BufferGeometry => {
  const d = b.clone().sub(a);
  const g = new CylinderGeometry(rb, ra, d.length(), 7, 1, true).translate(0, d.length() / 2, 0);
  return g.applyMatrix4(new Matrix4().compose(a, new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), d.normalize()), new Vector3(1, 1, 1)));
};

function broadleaf(seed: number): TreeModel {
  const r = rng(seed);
  const H = 10 + r() * 3.5;
  const cards = new CardBuilder();
  const wood: BufferGeometry[] = [];
  const top = new Vector3((r() - 0.5) * 0.8, H * 0.5, (r() - 0.5) * 0.8);
  wood.push(limb(new Vector3(0, -0.4, 0), top, 0.27, 0.15));
  const crown = new Vector3(0, H * 0.62, 0);
  const n = 9;
  for (let i = 0; i < n; i++) {
    const a = i * 2.4 + r();
    const lvl = i / (n - 1);
    const rad = lerp(2.5, 0.5, lvl ** 1.3) * (0.8 + r() * 0.45);
    const c = new Vector3(Math.cos(a) * rad, H * lerp(0.4, 0.86, lvl), Math.sin(a) * rad);
    wood.push(limb(new Vector3(top.x * 0.7, H * lerp(0.24, 0.5, lvl), top.z * 0.7), c, 0.1, 0.03));
    const size = lerp(2.0, 1.45, lvl) * (0.9 + r() * 0.3);
    for (let q = 0; q < 11; q++) {
      const dir = new Vector3(r() * 2 - 1, r() * 1.7 - 0.7, r() * 2 - 1).normalize();
      const p = c.clone().addScaledVector(dir, size * (0.45 + r() * 0.5));
      const face = dir.clone().add(new Vector3(r() - 0.5, r() - 0.5, r() - 0.5)).normalize();
      const u = new Vector3(0, 1, 0).cross(face).normalize();
      if (u.lengthSq() < 0.5) u.set(1, 0, 0);
      const v = face.clone().cross(u);
      const h = 1.0 + r() * 0.45;
      const spin = r() * TAU;
      const uu = u.clone().multiplyScalar(Math.cos(spin)).addScaledVector(v, Math.sin(spin)).multiplyScalar(h);
      const vv = v.clone().multiplyScalar(Math.cos(spin)).addScaledVector(u, -Math.sin(spin)).multiplyScalar(h);
      cards.add(
        p, uu, vv,
        (w) => w.clone().sub(crown).normalize().multiplyScalar(0.8).add(new Vector3(0, 0.45, 0)).normalize(),
        (w) => clamp(0.36 + 0.5 * smoothstep(0.6, 3.6, w.distanceTo(crown)) + 0.32 * smoothstep(H * 0.3, H * 0.95, w.y)),
      );
    }
  }
  return { foliage: cards.build(), trunk: mergeGeometries(wood), spruce: false, height: H + 1.6, radius: 4.6 };
}

function spruce(seed: number): TreeModel {
  const r = rng(seed);
  const H = 14 + r() * 5;
  const cards = new CardBuilder();
  let y = 1.3 + r() * 0.8;
  let turn = 0;
  while (y < H - 0.3) {
    const t = y / H;
    const L = lerp(3.0, 0.45, t ** 0.85) * (0.85 + r() * 0.3);
    const n = t > 0.85 ? 4 : 6;
    turn += 1.1 + r();
    for (let i = 0; i < n; i++) {
      const a = turn + (i / n) * TAU + (r() - 0.5) * 0.4;
      const droop = lerp(-0.34, 0.25, t) + (r() - 0.5) * 0.16;
      const out = new Vector3(Math.cos(a) * Math.cos(droop), Math.sin(droop), Math.sin(a) * Math.cos(droop));
      const across = new Vector3(-Math.sin(a), 0, Math.cos(a));
      const roll = (r() - 0.5) * 0.9;
      const up = out.clone().cross(across).normalize();
      across.multiplyScalar(Math.cos(roll)).addScaledVector(up, Math.sin(roll));
      const c = new Vector3(0, y, 0).addScaledVector(out, L * 0.52);
      cards.add(
        c, out.multiplyScalar(L * 0.52), across.multiplyScalar(L * 0.4),
        (w) => new Vector3(w.x, 0, w.z).normalize().multiplyScalar(0.75).add(new Vector3(0, 0.6, 0)).normalize(),
        (w) => clamp(0.34 + 0.66 * smoothstep(0.1, 1.0, Math.hypot(w.x, w.z) / (L + 0.01))) * lerp(0.75, 1.1, t),
      );
    }
    y += lerp(0.62, 0.3, t);
  }
  return { foliage: cards.build(), trunk: limb(new Vector3(0, -0.4, 0), new Vector3(0, H, 0), 0.24, 0.02), spruce: true, height: H + 0.5, radius: 3.4 };
}

/** Leaf photos are lit brighter than a real crown; these bring them back down. */
const LEAF = new Color(0.4, 0.5, 0.36);
const NEEDLE = new Color(1.05, 1.15, 1.0);

const WIND = /* glsl */ `
  { vec3 at = instanceMatrix[3].xyz;
    float sway = sin(uTime*1.15 + at.x*0.31 + at.z*0.23) + 0.5*sin(uTime*2.7 + position.x*1.7 + at.z);
    transformed.xz += sway*uSway*vec2(0.9, 0.5)*position.y; }`;

/**
 * Trees (full geometry near the car, captured impostors beyond), distant forest
 * belts and roadside grass. All instanced; placement is deterministic.
 */
export class Vegetation {
  readonly spots: TreeSpot[] = [];
  private readonly time = { value: 0 };
  private readonly near: { leaves: InstancedMesh; trunk: InstancedMesh; model: TreeModel }[] = [];
  private readonly far: InstancedMesh[] = [];
  private readonly chunks: { mesh: InstancedMesh; s: number }[] = [];
  private readonly group = new Group();
  private readonly nearLimit: number;
  private readonly grassRange: number;
  private readonly last = new Vector3(1e9, 0, 0);
  private readonly byKind: TreeSpot[][] = [];

  constructor(
    scene: Scene,
    private readonly track: Track,
    tex: WorldTextures,
    renderer: WebGLRenderer,
    quality: QualityId,
    private readonly village: [number, number],
  ) {
    const q = QUALITY[quality];
    this.nearLimit = q.nearTrees;
    this.grassRange = q.grassRange;
    const models = [broadleaf(3), broadleaf(14), broadleaf(27), spruce(5), spruce(18), spruce(31)];
    const leafMat = this.leafMaterial(tex.leaves, LEAF);
    const needleMat = this.leafMaterial(tex.spruce, NEEDLE);
    const bark = new MeshStandardMaterial({ color: '#4b3f33', roughness: 0.95, envMapIntensity: 0.5 });

    this.placeTrees(q.trees);
    const atlas = this.capture(renderer, models, tex);
    models.forEach((model, k) => {
      const cap = Math.max(4, Math.ceil(q.nearTrees / 2));
      const leaves = new InstancedMesh(model.foliage, model.spruce ? needleMat : leafMat, cap);
      const trunk = new InstancedMesh(model.trunk, bark, cap);
      for (const m of [leaves, trunk]) {
        m.count = 0;
        m.castShadow = true;
        m.receiveShadow = true;
        m.frustumCulled = false;
        this.group.add(m);
      }
      this.near.push({ leaves, trunk, model });
      const list = this.spots.filter((t) => t.kind === k);
      this.byKind.push(list);
      const far = new InstancedMesh(this.billboard(model, k, models.length), atlas, Math.max(1, list.length));
      far.frustumCulled = false;
      far.count = 0;
      this.group.add(far);
      this.far.push(far);
    });
    this.group.add(this.belts(tex.treeline));
    this.plantGrass(tex.tufts, q.grassPerChunk);
    scene.add(this.group);
  }

  private inVillage(s: number): boolean {
    const [a, b] = this.village;
    return a < b ? s > a && s < b : s > a || s < b;
  }

  private leafMaterial(map: Texture, tint: Color): MeshStandardMaterial {
    const m = new MeshStandardMaterial({ map, color: tint, vertexColors: true, alphaTest: 0.42, side: DoubleSide, roughness: 0.78, envMapIntensity: 0.65 });
    m.onBeforeCompile = (s) => {
      s.uniforms.uTime = this.time;
      s.uniforms.uSway = { value: 0.0045 };
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime, uSway;').replace('#include <begin_vertex>', `#include <begin_vertex>\n#ifdef USE_INSTANCING\n${WIND}\n#endif`);
      s.fragmentShader = s.fragmentShader
        // Crown normals point outwards on both faces of a card.
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);')
        .replace(
          '#include <lights_fragment_end>',
          `#include <lights_fragment_end>
          #if NUM_DIR_LIGHTS > 0
            // Sunlight glowing through leaves seen against the light.
            float thru = pow(max(dot(-normalize(vViewPosition), directionalLights[0].direction), 0.0), 3.0);
            reflectedLight.directDiffuse += diffuseColor.rgb*directionalLights[0].color*(0.015 + 0.13*thru);
          #endif`,
        );
    };
    return m;
  }

  private placeTrees(count: number): void {
    const { track } = this;
    const r = rng(2024);
    const p = { x: 0, y: 0, z: 0 };
    let guard = 0;
    while (this.spots.length < count && guard++ < count * 14) {
      const s = r() * track.length;
      const side = r() < 0.5 ? 1 : -1;
      const near = r() < 0.55;
      const d = side * (near ? 13.5 + r() * r() * 34 : 40 + r() * 95);
      if (this.inVillage(s) && Math.abs(d) < 44 && r() < 0.86) continue;
      track.point(s, d, p);
      const pr = track.project(p.x, p.z);
      if (Math.abs(pr.d) < 13) continue;
      const y = track.height(p.x, p.z, pr);
      if (y < WATER_LEVEL + 0.8) continue;
      const wood = fbm2(p.x / 210 - 4, p.z / 210 + 2, 3);
      if (r() > smoothstep(-0.22, 0.2, wood) * 0.92 + 0.08) continue;
      const conifer = r() < smoothstep(-0.1, 0.35, fbm2(p.x / 260 + 20, p.z / 260, 2)) * 0.75 + 0.15;
      this.spots.push({ x: p.x, y, z: p.z, scale: 0.72 + r() * 0.5, turn: r() * TAU, kind: (conifer ? 3 : 0) + Math.floor(r() * 3), shade: 0.8 + r() * 0.35 });
    }
  }

  /** Photographs each tree model into an atlas for the distant billboards. */
  private capture(renderer: WebGLRenderer, models: TreeModel[], tex: WorldTextures): MeshStandardMaterial {
    const W = 192;
    const H = 320;
    const rt = new WebGLRenderTarget(W * models.length, H, { type: HalfFloatType, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter });
    const scene = new Scene();
    const leaf = new MeshBasicMaterial({ map: tex.leaves, vertexColors: true, alphaTest: 0.35, side: DoubleSide, color: LEAF });
    const needle = new MeshBasicMaterial({ map: tex.spruce, vertexColors: true, alphaTest: 0.35, side: DoubleSide, color: NEEDLE });
    const wood = new MeshBasicMaterial({ color: '#4b3f33' });
    const tone = renderer.toneMapping;
    const prevColor = renderer.getClearColor(new Color()).clone();
    const prevAlpha = renderer.getClearAlpha();
    renderer.toneMapping = 0;
    renderer.setRenderTarget(rt);
    renderer.setClearColor(new Color(0.05, 0.07, 0.025), 0);
    renderer.clear();
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    models.forEach((m, i) => {
      scene.clear();
      scene.add(new Mesh(m.foliage, m.spruce ? needle : leaf), new Mesh(m.trunk, wood));
      const cam = new OrthographicCamera(-m.radius, m.radius, m.height, -0.3, 0.1, 60);
      cam.position.set(0, 0, 25);
      cam.updateMatrixWorld();
      rt.viewport.set(i * W, 0, W, H);
      rt.scissor.set(i * W, 0, W, H);
      rt.scissorTest = true;
      renderer.setRenderTarget(rt);
      renderer.render(scene, cam);
    });
    renderer.setRenderTarget(null);
    renderer.autoClear = auto;
    renderer.toneMapping = tone;
    renderer.setClearColor(prevColor, prevAlpha);

    const mat = new MeshStandardMaterial({ map: rt.texture, alphaTest: 0.3, roughness: 0.85, envMapIntensity: 0.65, side: DoubleSide });
    mat.onBeforeCompile = (s) => {
      // Cylindrical billboard with a rounded normal, so the sun still shades it.
      s.vertexShader = s.vertexShader
        .replace(
          '#include <beginnormal_vertex>',
          `vec2 toCam = normalize(cameraPosition.xz - instanceMatrix[3].xz);
           vec3 bRight = vec3(toCam.y, 0.0, -toCam.x);
           vec3 objectNormal = normalize(bRight*normal.x*1.5 + vec3(0.0, 0.25 + normal.y, 0.0) + vec3(toCam.x, 0.0, toCam.y)*0.7);`,
        )
        .replace('#include <begin_vertex>', 'vec3 transformed = bRight*position.x + vec3(0.0, position.y, 0.0);');
      s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);');
    };
    return mat;
  }

  /** Quad whose `normal.xy` stores the position across the crown for shading. */
  private billboard(m: TreeModel, i: number, n: number): BufferGeometry {
    const g = new PlaneGeometry(m.radius * 2, m.height + 0.3, 2, 2).translate(0, (m.height - 0.3) / 2, 0);
    const uv = g.getAttribute('uv');
    const nor = g.getAttribute('normal');
    for (let k = 0; k < uv.count; k++) {
      nor.setXYZ(k, uv.getX(k) * 2 - 1, uv.getY(k) * 0.8, 0);
      uv.setX(k, (i + 0.01 + uv.getX(k) * 0.98) / n);
    }
    return g;
  }

  /** Photo tree-line draped over the terrain: cheap, dense forest at a distance. */
  private belts(map: Texture): Mesh {
    const { track } = this;
    const r = rng(99);
    const pos: number[] = [];
    const nor: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    const cols = 6;
    let made = 0;
    let guard = 0;
    while (made < 330 && guard++ < 5000) {
      const inner = made < 130;
      const ang = r() * TAU;
      const rad = inner ? 0 : 620 + r() * r() * 1500;
      let cx = 40 + Math.cos(ang) * rad;
      let cz = 400 + Math.sin(ang) * rad;
      if (inner) {
        const p = { x: 0, y: 0, z: 0 };
        track.point(r() * track.length, (r() < 0.5 ? 1 : -1) * (52 + r() * 150), p);
        cx = p.x;
        cz = p.z;
      }
      const pr = track.project(cx, cz);
      const mid = { x: track.x[pr.i], z: track.z[pr.i] };
      const f = new Vector3(mid.x - cx, 0, mid.z - cz).normalize();
      const w = inner ? 46 : 78;
      const h = (inner ? 13 : 19) * (0.85 + r() * 0.35);
      const cells: [number, number, number][] = [];
      let ok = true;
      for (let c = 0; c <= cols && ok; c++) {
        const o = (c / cols - 0.5) * w;
        const x = cx + f.z * o;
        const z = cz - f.x * o;
        const y = naturalHeight(x, z);
        const q = track.project(x, z);
        if (Math.abs(q.d) < 46 || y < WATER_LEVEL + 1 || y > 190) ok = false;
        cells.push([x, y - 1.2, z]);
      }
      if (!ok || (inner && fbm2(cx / 210 - 4, cz / 210 + 2, 3) < -0.12)) continue;
      const o = pos.length / 3;
      const flip = r() < 0.5;
      const shift = r() * 0.3;
      cells.forEach(([x, y, z], c) => {
        const u = shift + (flip ? 1 - c / cols : c / cols) * 0.7;
        // Taper both ends so a belt never finishes in a hard vertical edge.
        const end = Math.min(c, cols - c);
        pos.push(x, y, z, x, y + h * (end === 0 ? 0.08 : end === 1 ? 0.72 : 1), z);
        nor.push(f.x * 0.45, 0.7, f.z * 0.45, f.x * 0.35, 0.95, f.z * 0.35);
        uv.push(u, 0, u, 1);
        if (c < cols) idx.push(o + c * 2, o + c * 2 + 2, o + c * 2 + 1, o + c * 2 + 1, o + c * 2 + 2, o + c * 2 + 3);
      });
      made++;
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
    g.setIndex(idx);
    const m = new MeshStandardMaterial({ map, alphaTest: 0.4, side: DoubleSide, roughness: 0.9, color: new Color(0.62, 0.74, 0.58), envMapIntensity: 0.6 });
    m.onBeforeCompile = (s) => {
      s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);');
    };
    return new Mesh(g, m);
  }

  private plantGrass(map: Texture, perChunk: number): void {
    const { track } = this;
    const quad = (turn: number) => {
      const g = new PlaneGeometry(1, 1, 1, 1).translate(0, 0.5, 0).rotateY(turn);
      const n = g.getAttribute('normal');
      for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0);
      return g;
    };
    const geo = mergeGeometries([quad(0), quad(1.25)]);
    const mat = new MeshStandardMaterial({ map, alphaTest: 0.33, side: DoubleSide, roughness: 0.9, envMapIntensity: 0.7 });
    mat.onBeforeCompile = (s) => {
      s.uniforms.uTime = this.time;
      s.uniforms.uSway = { value: 0.07 };
      s.uniforms.uFar = { value: this.grassRange * 0.82 };
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime, uSway, uFar;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvMapUv.x = uv.x*0.3 + fract(dot(instanceMatrix[3].xz, vec2(0.317, 0.713)))*0.7;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          // Sink into the ground with distance instead of shimmering as dark specks.
          transformed.y *= smoothstep(uFar, uFar*0.45, distance(instanceMatrix[3].xyz, cameraPosition));
          ${WIND}`,
        );
      s.fragmentShader = s.fragmentShader
        .replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.rgb *= 0.6 + 0.55*vMapUv.y;')
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);');
    };
    const r = rng(7);
    const p = { x: 0, y: 0, z: 0 };
    const LEN = 40;
    const count = Math.ceil(track.length / LEN);
    const m = new Matrix4();
    const qn = new Quaternion();
    const up = new Vector3(0, 1, 0);
    const tint = new Color();
    for (let c = 0; c < count; c++) {
      const mesh = new InstancedMesh(geo, mat, perChunk);
      let n = 0;
      for (let i = 0; i < perChunk; i++) {
        const s = (c + r()) * LEN;
        const d = (r() < 0.5 ? 1 : -1) * (10.1 + 19 * r() ** 1.9);
        track.point(s, d, p);
        const y = track.height(p.x, p.z, { s, d, i: Math.floor(s / track.ds) % track.count });
        if (y < WATER_LEVEL + 0.3) continue;
        const mow = this.inVillage(s) ? 0.55 : 1;
        const h = (0.24 + r() * 0.42) * mow * (Math.abs(d) < 11 ? 0.6 : 1);
        qn.setFromAxisAngle(up, r() * TAU);
        m.compose(new Vector3(p.x, y - 0.04, p.z), qn, new Vector3(0.7 + r() * 0.5, h, 1));
        mesh.setMatrixAt(n, m);
        const dry = r();
        tint.setRGB(lerp(0.52, 0.82, dry), lerp(0.7, 0.8, dry), lerp(0.42, 0.5, dry));
        mesh.setColorAt(n, tint);
        n++;
      }
      mesh.count = n;
      mesh.receiveShadow = true;
      mesh.visible = false;
      mesh.computeBoundingSphere();
      this.group.add(mesh);
      this.chunks.push({ mesh, s: (c + 0.5) * LEN });
    }
  }

  /** Trees within `r` metres, for collision proxies. */
  nearby(x: number, z: number, r: number, out: TreeSpot[]): void {
    out.length = 0;
    for (const t of this.spots) if ((t.x - x) ** 2 + (t.z - z) ** 2 < r * r) out.push(t);
  }

  update(time: number, cam: Vector3, s: number): void {
    this.time.value = time;
    for (const c of this.chunks) c.mesh.visible = Math.abs(wrapDelta(c.s - s, this.track.length)) < this.grassRange;
    if (cam.distanceToSquared(this.last) < 36) return;
    this.last.copy(cam);
    // Nearest trees get full geometry, the rest are billboards.
    const dist = this.spots.map((t) => (t.x - cam.x) ** 2 + (t.z - cam.z) ** 2);
    const sorted = [...dist].sort((a, b) => a - b);
    const cut = Math.min(sorted[Math.min(this.nearLimit, sorted.length - 1)] ?? 0, 95 * 95);
    const m = new Matrix4();
    const q = new Quaternion();
    const up = new Vector3(0, 1, 0);
    const tint = new Color();
    const index = new Map(this.spots.map((t, i) => [t, i]));
    this.byKind.forEach((list, k) => {
      const { leaves, trunk } = this.near[k];
      const far = this.far[k];
      let n = 0;
      let f = 0;
      for (const t of list) {
        const close = dist[index.get(t)!] < cut && n < leaves.instanceMatrix.count;
        q.setFromAxisAngle(up, close ? t.turn : 0);
        m.compose(new Vector3(t.x, t.y - 0.1, t.z), q, new Vector3(t.scale, t.scale, t.scale));
        tint.setScalar(t.shade);
        if (close) {
          leaves.setMatrixAt(n, m);
          leaves.setColorAt(n, tint);
          trunk.setMatrixAt(n++, m);
        } else {
          far.setMatrixAt(f, m);
          far.setColorAt(f++, tint);
        }
      }
      leaves.count = trunk.count = n;
      far.count = f;
      for (const x of [leaves, trunk, far]) {
        x.instanceMatrix.needsUpdate = true;
        if (x.instanceColor) x.instanceColor.needsUpdate = true;
      }
    });
  }
}
