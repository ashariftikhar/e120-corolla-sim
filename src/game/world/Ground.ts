import { BufferAttribute, BufferGeometry, CircleGeometry, Group, Mesh, MeshStandardMaterial, Vector2, Vector4, type Scene } from 'three';
import { clamp, fbm2, lerp, noise2, smoothstep } from '../core/math';
import { ROAD, WATER_LEVEL, type Track } from './Track';
import type { WorldTextures } from './textures';

/** Street lighting is evaluated in road coordinates: any number of lamps for free. */
export const LAMP_SPACING = 36;
export const LAMP_OFFSET = 9.4;

const COMMON = /* glsl */ `
uniform sampler2D uNoise, uGravel;
uniform float uTime, uWet, uRain, uLamp;
uniform vec4 uVillage; // start, end, lap length, lamp spacing
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0 - 2.0*f); return texture2D(uNoise, (i + f + 0.5)/256.0, -8.0).r; }
float h21(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x*p.y); }
vec3 lampLight(vec2 r){
  float u = mod(r.y - uVillage.x, uVillage.z);
  float span = mod(uVillage.y - uVillage.x, uVillage.z);
  if (uLamp < 0.01 || u > span) return vec3(0.0);
  float ds = mod(u, uVillage.w) - uVillage.w*0.5;
  float side = -${(LAMP_OFFSET - 2.2).toFixed(1)};
  float q = 60.0 + ds*ds + (r.x - side)*(r.x - side);
  return vec3(1.0, 0.72, 0.42)*uLamp*150.0*7.7/(q*sqrt(q));
}`;

/**
 * Road surface: photo asphalt broken up with wear, repairs and cracks, painted
 * markings with worn edges, and a wetness model (darkening, gloss, puddles with
 * rain rings). `uv` holds (lateral offset, lap distance) in metres.
 */
function roadMaterial(tex: WorldTextures, u: GroundUniforms, simple: boolean): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ map: tex.asphalt, normalMap: tex.asphaltNormal, roughness: 0.9, metalness: 0, envMapIntensity: 0.9 });
  if (simple) m.defines = { ...m.defines, SIMPLE_ROAD: '' };
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, u);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vRoad;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvRoad = uv;');
    s.fragmentShader = s.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec2 vRoad; float gPuddle, gRough; ${COMMON}
        vec2 rings(vec2 p){ vec2 o = vec2(0.0); for (int k = 0; k < 3; k++){ float fk = float(k); vec2 q = p*(2.6 + fk*0.9) + fk*7.3, c = floor(q), f = fract(q) - 0.5;
          float h = h21(c + fk*13.1), age = fract(uTime*1.25 + h); vec2 e = f - (vec2(h21(c + 3.7), h21(c + 9.2)) - 0.5)*0.5; float d = length(e), w = d - age*0.46;
          o += e/(d + 1e-3)*sin(w*52.0)*smoothstep(0.07, 0.0, abs(w))*(1.0 - age); } return o; }`,
      )
      .replace(
        '#include <map_fragment>',
        `{
        vec2 r = vRoad;
        vec3 c = mix(texture2D(map, r*0.43).rgb, texture2D(map, r.yx*0.171 + 0.37).rgb, 0.4);
        float big = vn(r*vec2(0.11, 0.035)), mid = vn(r*0.42);
        c *= 0.5 + 0.26*big + 0.14*mid;
        gRough = 0.9;
        // Polished wheel tracks and the oil line between them.
        float lane = abs(fract(r.x/3.5) - 0.5)*3.5;
        float track = exp(-pow((lane - 0.76)/0.3, 2.0));
        c *= 1.0 - 0.13*track; gRough -= 0.12*track;
        #ifndef SIMPLE_ROAD
        c *= 1.0 - 0.2*exp(-pow(lane/0.36, 2.0))*smoothstep(0.35, 0.8, vn(r*vec2(0.5, 0.05) + 4.0));
        // Rectangular repairs with a tar joint.
        vec2 g = vec2((r.x + 7.0)/3.5, r.y/19.0), gi = floor(g), gf = fract(g);
        float hh = h21(gi + 0.5);
        if (hh > 0.87 && abs(r.x) < 7.0){
          vec2 e = abs(gf - 0.5) - vec2(0.36 + 0.1*h21(gi + 2.0), 0.14 + 0.2*h21(gi + 5.0));
          float d = max(e.x*3.5, e.y*19.0);
          c *= mix(1.0, 0.74, smoothstep(0.02, -0.02, d));
          c *= 1.0 - 0.45*smoothstep(0.05, 0.015, abs(d));
        }
        // Fatigue cracks run along the lane, not across it.
        float cr = abs(vn(vec2(r.x*1.25 + vn(r*vec2(1.4, 0.8))*0.3, r.y*0.045)) - 0.5);
        c *= 1.0 - 0.32*smoothstep(0.011, 0.001, cr)*smoothstep(0.55, 0.72, vn(r*vec2(0.3, 0.05) + 3.0));
        #endif
        // Markings, antialiased in road space.
        vec2 fw = fwidth(r)*0.75 + 0.004;
        #define STRIPE(x0, w) smoothstep(w + fw.x, w - fw.x, abs(abs(r.x) - x0))
        float dash = smoothstep(4.2 + fw.y, 4.2 - fw.y, abs(mod(r.y, 12.0) - 6.0)*2.0);
        float paint = max(STRIPE(7.0, 0.075), STRIPE(0.13, 0.06));
        paint = max(paint, STRIPE(3.5, 0.06)*dash);
        paint *= 0.55 + 0.42*smoothstep(0.22, 0.6, vn(r*vec2(7.0, 4.0))*0.6 + mid*0.5);
        c = mix(c, vec3(0.62, 0.62, 0.59), paint);
        gRough = mix(gRough, 0.62, paint);
        // Rain: dark film everywhere, standing water in the low spots.
        float low = vn(vec2(r.x*0.3, r.y*0.055) + 11.0)*0.72 + mid*0.2 + track*0.1 + smoothstep(6.4, 8.0, abs(r.x))*0.1;
        gPuddle = smoothstep(0.5, 0.66, low)*smoothstep(0.35, 0.95, uWet);
        c *= mix(1.0, mix(0.5, 0.8, paint), uWet);
        gRough = mix(gRough, 0.3, uWet*0.9);
        gRough = mix(gRough, 0.035, gPuddle);
        diffuseColor.rgb = c;
        }`,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
      .replace(
        '#include <normal_fragment_maps>',
        `{ vec3 n = texture2D(normalMap, vRoad*0.43).xyz*2.0 - 1.0;
          float far = clamp(1.0 - vViewPosition.z/55.0, 0.0, 1.0);
          n.xy *= mix(0.75, 0.3, uWet)*(1.0 - gPuddle*0.97)*(0.35 + 0.65*far);
          if (uRain > 0.02) n.xy += rings(vRoad)*uRain*(0.1 + 0.3*gPuddle)*clamp(1.0 - vViewPosition.z/26.0, 0.0, 1.0);
          normal = normalize(tbn*n); }`,
      )
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb*0.318*lampLight(vRoad);');
  };
  return m;
}

/** Grass, gravel verge and distant hills. `uv` = (lateral offset, lap distance). */
function landMaterial(tex: WorldTextures, u: GroundUniforms): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ map: tex.grass, roughness: 0.96, metalness: 0, vertexColors: true, envMapIntensity: 0.75 });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, u);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vRoad; varying vec3 vLand;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRoad = uv; vLand = position;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec2 vRoad; varying vec3 vLand; float gGravel; ${COMMON}`)
      .replace(
        '#include <map_fragment>',
        `{ vec2 w = vLand.xz;
          float d = vViewPosition.z;
          vec3 g = mix(texture2D(map, w*0.29).rgb, texture2D(map, w.yx*0.061 + 0.4).rgb, 0.35 + 0.5*clamp(d/90.0, 0.0, 1.0));
          g = mix(vec3(dot(g, vec3(0.3, 0.6, 0.1))), g, 0.72);
          g *= vec3(0.78, 0.98, 0.7)*(0.6 + 0.46*vn(w*0.07));
          vec3 s = texture2D(uGravel, w*0.46).rgb*0.72;
          gGravel = smoothstep(10.5, 9.3, abs(vRoad.x) + (vn(w*1.1) - 0.5)*1.7);
          diffuseColor.rgb = mix(g*vColor, s, gGravel);
          diffuseColor.rgb *= mix(1.0, 0.68, uWet); }`,
      )
      .replace('#include <color_fragment>', '')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(0.96, mix(0.82, 0.45, gGravel), uWet);')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb*0.318*lampLight(vRoad)*step(abs(vRoad.x), 44.9);');
  };
  return m;
}

interface GroundUniforms {
  [key: string]: { value: unknown };
  uTime: { value: number };
  uWet: { value: number };
  uRain: { value: number };
  uLamp: { value: number };
}

/** Road ribbon, verges, terrain out to the hills, and the lake. */
export class Ground {
  readonly group = new Group();
  readonly uniforms: GroundUniforms;
  private readonly water: MeshStandardMaterial;

  constructor(
    scene: Scene,
    private readonly track: Track,
    tex: WorldTextures,
    village: [number, number],
    lowDetail: boolean,
  ) {
    this.uniforms = {
      uNoise: { value: tex.noise }, uGravel: { value: tex.gravel }, uTime: { value: 0 }, uWet: { value: 0 }, uRain: { value: 0 }, uLamp: { value: 0 },
      uVillage: { value: new Vector4(village[0], village[1], track.length, LAMP_SPACING) },
    };
    const land = landMaterial(tex, this.uniforms);
    const add = (g: BufferGeometry, m: MeshStandardMaterial) => {
      const mesh = new Mesh(g, m);
      mesh.receiveShadow = true;
      this.group.add(mesh);
      return mesh;
    };
    // The ribbon is split into sections so off-screen road is culled.
    const paved = [-ROAD.paved, -5.6, -2.8, 0, 2.8, 5.6, ROAD.paved];
    const offs = [ROAD.paved - 0.02, 8.9, ROAD.verge, 10.8, 12.4, 14.6, 17.5, 21.5, 27, 34, 44];
    const road = roadMaterial(tex, this.uniforms, lowDetail);
    const sections = 12;
    for (let q = 0; q < sections; q++) {
      const a = Math.floor((q / sections) * track.count);
      const b = Math.floor(((q + 1) / sections) * track.count);
      add(this.ribbon(a, b, 1, paved, false), road);
      add(this.ribbon(a, b, 2, offs, true), land);
      add(this.ribbon(a, b, 2, offs.map((v) => -v).reverse(), true), land);
    }
    add(this.terrain(lowDetail ? 150 : 220), land);

    this.water = new MeshStandardMaterial({ color: '#0b1a1c', roughness: 0.07, metalness: 0, normalMap: tex.waterNormal, normalScale: new Vector2(0.16, 0.16), envMapIntensity: 1 });
    tex.waterNormal.repeat.set(70, 70);
    const lake = add(new CircleGeometry(330, 48).rotateX(-Math.PI / 2), this.water);
    lake.position.set(24, WATER_LEVEL, 366);
    scene.add(this.group);
  }

  /** Land colour: meadow, dry patches, and forest floor on the hills. */
  private tint(x: number, y: number, z: number, out: number[]): void {
    const dry = smoothstep(0.02, 0.4, fbm2(x / 130 + 9, z / 130, 3));
    const wood = Math.max(smoothstep(0.05, 0.3, fbm2(x / 210 - 4, z / 210 + 2, 3)), smoothstep(34, 60, y));
    const shore = smoothstep(WATER_LEVEL + 1.4, WATER_LEVEL + 0.2, y);
    const high = smoothstep(150, 260, y + fbm2(x / 90, z / 90, 3) * 60);
    let r = lerp(0.62, 0.95, dry);
    let g = lerp(0.78, 0.88, dry);
    let b = lerp(0.66, 0.78, dry);
    // Hillsides are forest: dark, slightly blue, so haze reads as distance.
    const hill = smoothstep(26, 58, y);
    r = lerp(r, lerp(0.36, 0.2, hill), wood * 0.85);
    g = lerp(g, lerp(0.45, 0.24, hill), wood * 0.85);
    b = lerp(b, lerp(0.5, 0.36, hill), wood * 0.85);
    // Shoreline mud, then bare rock near the ridges.
    r = lerp(lerp(r, 0.62, shore), 0.66, high);
    g = lerp(lerp(g, 0.56, shore), 0.56, high);
    b = lerp(lerp(b, 0.7, shore), 1.35, high);
    out.push(r, g, b);
  }

  private ribbon(a: number, b: number, step: number, offs: number[], land: boolean): BufferGeometry {
    const { track } = this;
    const pos: number[] = [];
    const uv: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const p = { x: 0, y: 0, z: 0 };
    const w = offs.length;
    const rows: number[] = [];
    for (let i = a; i < b; i += step) rows.push(i);
    rows.push(b);
    for (const i of rows) {
      const s = i * track.ds;
      for (let j = 0; j < w; j++) {
        const d = offs[j];
        track.point(s, d, p);
        let y = p.y;
        const ad = Math.abs(d);
        if (land && ad > ROAD.verge - 0.01) {
          y = track.height(p.x, p.z, { s, d, i: i % track.count });
          if (ad > 43) y -= 0.7; // tuck the outer edge under the terrain mesh
        }
        pos.push(p.x, y, p.z);
        uv.push(d, s);
        if (land) this.tint(p.x, y, p.z, col);
      }
    }
    for (let r = 0; r < rows.length - 1; r++) {
      for (let j = 0; j < w - 1; j++) {
        const o = r * w + j;
        idx.push(o, o + w, o + 1, o + 1, o + w, o + w + 1);
      }
    }
    return finish(pos, uv, idx, col);
  }

  private terrain(n: number): BufferGeometry {
    const { track } = this;
    const cx = (Math.min(...track.x) + Math.max(...track.x)) / 2;
    const cz = (Math.min(...track.z) + Math.max(...track.z)) / 2;
    const pos: number[] = [];
    const uv: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    // Fine cells around the lap, coarse ones towards the horizon.
    const warp = (u: number) => 790 * u + 1750 * u ** 5;
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        const x = cx + warp((i / n) * 2 - 1);
        const z = cz + warp((j / n) * 2 - 1);
        const p = track.project(x, z);
        const ad = Math.abs(p.d);
        const y = track.height(x, z, p) - 1.1 * smoothstep(42, 32, ad) + noise2(x / 14, z / 14) * 0.5 * smoothstep(60, 120, ad);
        pos.push(x, y, z);
        uv.push(clamp(ad, 45, 200), p.s);
        this.tint(x, y, z, col);
      }
    }
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const o = j * (n + 1) + i;
        idx.push(o, o + n + 1, o + 1, o + 1, o + n + 1, o + n + 2);
      }
    }
    return finish(pos, uv, idx, col);
  }

  update(time: number, wet: number, rain: number, lamps: number): void {
    const u = this.uniforms;
    u.uTime.value = time;
    u.uWet.value = wet;
    u.uRain.value = rain;
    u.uLamp.value = lamps;
    this.water.normalMap!.offset.set(time * 0.006, time * 0.0042);
    this.water.normalScale.setScalar(0.14 + rain * 0.25);
  }
}

function finish(pos: number[], uv: number[], idx: number[], col: number[]): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  if (col.length) g.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
