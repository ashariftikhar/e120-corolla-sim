import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
  Vector3,
  type Scene,
} from 'three';
import { rng } from '../core/math';
import { canvasTexture } from '../vehicle/body/materials';

/** three only expands includes that start a line, hence the leading newline. */
const OUTPUT = '\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n';

/** Soft camera-facing sprites: tyre smoke, wet spray, dust and sparks. */
export class Particles {
  private readonly n: number;
  private head = 0;
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly look: Float32Array;
  private readonly tint: Float32Array;
  /** life, maxLife, growth, gravity */
  private readonly sim: Float32Array;
  private readonly peak: Float32Array;
  private readonly geo = new InstancedBufferGeometry();
  private readonly mat: ShaderMaterial;

  constructor(scene: Scene, count: number) {
    this.n = count;
    this.pos = new Float32Array(count * 3);
    this.vel = new Float32Array(count * 3);
    this.look = new Float32Array(count * 3); // size, alpha, rotation
    this.tint = new Float32Array(count * 3);
    this.sim = new Float32Array(count * 4);
    this.peak = new Float32Array(count);
    const quad = new PlaneGeometry(1, 1);
    this.geo.index = quad.index;
    this.geo.setAttribute('position', quad.getAttribute('position'));
    this.geo.setAttribute('uv', quad.getAttribute('uv'));
    for (const [name, arr] of [['iPos', this.pos], ['iLook', this.look], ['iTint', this.tint]] as const) {
      const a = new InstancedBufferAttribute(arr, 3);
      a.setUsage(DynamicDrawUsage);
      this.geo.setAttribute(name, a);
    }
    const r = rng(3);
    const puff = canvasTexture(128, 128, (c) => {
      c.fillStyle = '#000';
      c.fillRect(0, 0, 128, 128);
      c.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 46; i++) {
        const a = r() * 7;
        const q = r() * 30;
        const x = 64 + Math.cos(a) * q;
        const y = 64 + Math.sin(a) * q;
        const s = 12 + r() * 20;
        const g = c.createRadialGradient(x, y, 0, x, y, s);
        g.addColorStop(0, 'rgba(255,255,255,.12)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        c.fillStyle = g;
        c.fillRect(0, 0, 128, 128);
      }
    }, false);
    this.mat = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uMap: { value: puff }, uLight: { value: new Color(1, 1, 1) } },
      vertexShader: /* glsl */ `
        attribute vec3 iPos, iLook, iTint; varying vec2 vUv; varying vec3 vTint; varying float vA;
        void main(){ vUv = uv; vTint = iTint; vA = iLook.y;
          vec4 p = viewMatrix*vec4(iPos, 1.0); float c = cos(iLook.z), s = sin(iLook.z);
          p.xy += mat2(c, s, -s, c)*position.xy*iLook.x; gl_Position = projectionMatrix*p; }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap; uniform vec3 uLight; varying vec2 vUv; varying vec3 vTint; varying float vA;
        void main(){ float a = texture2D(uMap, vUv).r*vA; if (a < 0.004) discard;
          // Tints above 1 are self-lit (sparks); the rest take scene light.
          float glow = step(1.5, vTint.r); gl_FragColor = vec4(mix(vTint*uLight, vTint, glow), a); ${OUTPUT} }`,
    });
    const mesh = new Mesh(this.geo, this.mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 20;
    scene.add(mesh);
  }

  emit(p: Vector3, v: Vector3, o: { size: number; grow: number; alpha: number; life: number; tint: [number, number, number]; gravity?: number; jitter?: number }): void {
    const i = this.head;
    this.head = (i + 1) % this.n;
    const j = o.jitter ?? 0.15;
    const rnd = () => (Math.random() - 0.5) * 2 * j;
    this.pos.set([p.x + rnd(), p.y + rnd() * 0.4, p.z + rnd()], i * 3);
    this.vel.set([v.x + rnd() * 3, v.y + Math.abs(rnd()) * 2, v.z + rnd() * 3], i * 3);
    this.look.set([o.size, 0, Math.random() * 6.28], i * 3);
    this.tint.set(o.tint, i * 3);
    this.sim.set([o.life, o.life, o.grow, o.gravity ?? 0], i * 4);
    this.peak[i] = o.alpha;
  }

  update(dt: number, light: Color): void {
    (this.mat.uniforms.uLight.value as Color).copy(light);
    for (let i = 0; i < this.n; i++) {
      const life = this.sim[i * 4];
      if (life <= 0) continue;
      const left = Math.max(0, life - dt);
      this.sim[i * 4] = left;
      const t = left / this.sim[i * 4 + 1];
      const drag = Math.exp(-1.6 * dt);
      this.vel[i * 3] *= drag;
      this.vel[i * 3 + 2] *= drag;
      this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * drag - this.sim[i * 4 + 3] * dt;
      for (let a = 0; a < 3; a++) this.pos[i * 3 + a] += this.vel[i * 3 + a] * dt;
      this.look[i * 3] += this.sim[i * 4 + 2] * dt;
      this.look[i * 3 + 1] = left === 0 ? 0 : this.peak[i] * Math.min(1, (1 - t) * 9) * t;
    }
    for (const n of ['iPos', 'iLook', 'iTint']) this.geo.getAttribute(n).needsUpdate = true;
  }

  clear(): void {
    this.sim.fill(0);
    this.look.fill(0);
  }
}

/** Rubber laid on the road: a ring buffer of short quads per wheel. */
export class SkidMarks {
  private readonly max = 1400;
  private readonly pos = new Float32Array(this.max * 12);
  private readonly alpha = new Float32Array(this.max * 4);
  private readonly geo = new BufferGeometry();
  private next = 0;
  private readonly last: ({ x: number; y: number; z: number; lx: number; lz: number; a: number } | null)[] = [null, null, null, null];

  constructor(scene: Scene) {
    const idx: number[] = [];
    for (let i = 0; i < this.max; i++) idx.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3);
    const p = new BufferAttribute(this.pos, 3);
    const a = new BufferAttribute(this.alpha, 1);
    p.setUsage(DynamicDrawUsage);
    a.setUsage(DynamicDrawUsage);
    this.geo.setAttribute('position', p);
    this.geo.setAttribute('aA', a);
    this.geo.setIndex(idx);
    const mat = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
      vertexShader: 'attribute float aA; varying float vA; void main(){ vA = aA; gl_Position = projectionMatrix*viewMatrix*vec4(position, 1.0); }',
      fragmentShader: `varying float vA; void main(){ if (vA < 0.01) discard; gl_FragColor = vec4(vec3(0.006), vA); ${OUTPUT} }`,
    });
    const mesh = new Mesh(this.geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;
    scene.add(mesh);
  }

  /** Call every frame per wheel; strength 0 lifts the "pen". */
  mark(wheel: number, p: { x: number; y: number; z: number }, side: { x: number; z: number }, strength: number, width = 0.17): void {
    const prev = this.last[wheel];
    if (strength < 0.06) {
      this.last[wheel] = null;
      return;
    }
    const cur = { x: p.x, y: p.y + 0.014, z: p.z, lx: (side.x * width) / 2, lz: (side.z * width) / 2, a: Math.min(0.62, strength * 0.62) };
    if (!prev) {
      this.last[wheel] = cur;
      return;
    }
    const d = Math.hypot(cur.x - prev.x, cur.z - prev.z);
    if (d < 0.22) return;
    if (d < 4) {
      const i = this.next;
      this.next = (i + 1) % this.max;
      this.pos.set(
        [prev.x + prev.lx, prev.y, prev.z + prev.lz, prev.x - prev.lx, prev.y, prev.z - prev.lz, cur.x + cur.lx, cur.y, cur.z + cur.lz, cur.x - cur.lx, cur.y, cur.z - cur.lz],
        i * 12,
      );
      this.alpha.set([prev.a, prev.a, cur.a, cur.a], i * 4);
      this.geo.getAttribute('position').needsUpdate = true;
      this.geo.getAttribute('aA').needsUpdate = true;
    }
    this.last[wheel] = cur;
  }

  clear(): void {
    this.alpha.fill(0);
    this.last.fill(null);
    this.geo.getAttribute('aA').needsUpdate = true;
  }
}

/**
 * Rain volume that follows the camera. Drops wrap inside a box in the vertex
 * shader, and streaks lean along the velocity relative to the camera, so driving
 * fast turns falling rain into rain coming at you.
 */
export class Rain {
  private readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;

  constructor(scene: Scene, count: number) {
    const g = new InstancedBufferGeometry();
    const quad = new PlaneGeometry(1, 1);
    g.index = quad.index;
    g.setAttribute('position', quad.getAttribute('position'));
    const r = rng(8);
    g.setAttribute('aSeed', new InstancedBufferAttribute(new Float32Array(count * 4).map(() => r()), 4));
    g.instanceCount = count;
    const mat = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      uniforms: { uCam: { value: new Vector3() }, uVel: { value: new Vector3() }, uTime: { value: 0 }, uAmount: { value: 0 }, uLight: { value: new Color() }, uClear: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute vec4 aSeed; uniform vec3 uCam, uVel; uniform float uTime, uAmount, uClear; varying float vA, vX;
        void main(){
          vec3 box = vec3(30.0, 16.0, 30.0);
          vec3 fall = vec3(1.4, -9.2 - aSeed.w*2.6, 0.7);
          vec3 p = mod(aSeed.xyz*box + fall*uTime - uCam + box*0.5, box) - box*0.5;
          vec3 rel = fall - uVel; float sp = length(rel); vec3 dir = rel/sp;
          vec3 side = normalize(cross(dir, p + vec3(0.001)));
          float dist = length(p);
          vA = step(aSeed.w, uAmount)*smoothstep(15.0, 9.0, dist)*smoothstep(uClear, uClear + 0.7, dist);
          vX = position.x*2.0;
          vec3 w = uCam + p + dir*position.y*(0.1 + sp*0.017) + side*position.x*(0.0045 + dist*0.0011);
          gl_Position = projectionMatrix*viewMatrix*vec4(w, 1.0);
          if (vA < 0.01) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `uniform vec3 uLight; varying float vA, vX; void main(){ gl_FragColor = vec4(uLight*1.15 + 0.004, vA*0.26*(1.0 - vX*vX)); ${OUTPUT} }`,
    });
    this.mesh = new Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 25;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  update(time: number, amount: number, cam: Vector3, vel: Vector3, light: Color, cockpit: boolean): void {
    this.mesh.visible = amount > 0.02;
    if (!this.mesh.visible) return;
    const u = this.mesh.material.uniforms;
    u.uTime.value = time % 1000;
    u.uAmount.value = amount;
    (u.uCam.value as Vector3).copy(cam);
    (u.uVel.value as Vector3).copy(vel);
    (u.uLight.value as Color).copy(light);
    u.uClear.value = cockpit ? 2.4 : 0.4;
  }
}
