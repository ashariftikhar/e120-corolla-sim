import {
  BackSide,
  Color,
  DataTexture,
  DirectionalLight,
  EquirectangularReflectionMapping,
  FogExp2,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Mesh,
  OrthographicCamera,
  PMREMGenerator,
  PlaneGeometry,
  RedFormat,
  RepeatWrapping,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
  WebGLRenderTarget,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { ASSETS } from '../assets';
import { QUALITY, type QualityId } from '../config';
import { DEG, clamp, damp, lerp, rng, smoothstep } from '../core/math';

/** Extraterrestrial sunlight in scene units; everything else follows from it. */
const SOLAR = 10;
const BETA_R = [5.8e-3, 13.56e-3, 33.1e-3];
const BETA_O = [0.65e-3, 1.88e-3, 0.085e-3];

const SKY_VERT = /* glsl */ `
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/**
 * HDR sky panorama: single-scattering atmosphere (Rayleigh, Mie, ozone) with a lit
 * cloud layer. Alpha stores cloud transmittance so the sun disc hides behind clouds.
 */
const SKY_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uNoise;
uniform vec3 uSun, uCloudSun, uAmbient, uGroundLight;
uniform float uCloud, uRain, uHaze, uTime, uGround;
#define PI 3.14159265359
const float RE = 6371.0, RA = 6431.0;
const vec3 bR = vec3(5.8e-3, 13.56e-3, 33.1e-3), bO = vec3(0.65e-3, 1.88e-3, 0.085e-3);

float exitDist(vec3 o, vec3 d, float r){ float b = dot(o, d); return -b + sqrt(max(b*b - dot(o,o) + r*r, 0.0)); }
vec3 density(float h){ return vec3(exp(-h/8.0), exp(-h/1.2), max(0.0, 1.0 - abs(h - 25.0)/15.0)); }
vec3 sunlight(vec3 p, float bM){
  float b = dot(p, uSun), c = dot(p, p) - RE*RE;
  if (b < 0.0 && b*b - c > 0.0) return vec3(0.0);
  float s = exitDist(p, uSun, RA) / 5.0; vec3 od = vec3(0.0);
  for (int i = 0; i < 5; i++) od += density(length(p + uSun*s*(float(i) + 0.5)) - RE) * s;
  return exp(-(bR*od.x + bM*1.11*od.y + bO*od.z));
}
vec3 atmosphere(vec3 d){
  d.y = max(d.y, 0.0); d = normalize(d);
  vec3 o = vec3(0.0, RE + 0.2, 0.0);
  float L = exitDist(o, d, RA), bM = 4.0e-3*(1.0 + 4.0*uHaze), mu = dot(d, uSun);
  float pR = 0.0597*(1.0 + mu*mu), g = 0.78, pM = 0.0796*(1.0 - g*g)/pow(1.0 + g*g - 2.0*g*mu, 1.5);
  vec3 sum = vec3(0.0), od = vec3(0.0); float t0 = 0.0;
  for (int i = 0; i < 14; i++){
    float f = (float(i) + 1.0)/14.0, t1 = L*f*f, ds = t1 - t0;
    vec3 p = o + d*(t0 + ds*0.5), rho = density(length(p) - RE)*ds;
    od += rho;
    vec3 T = exp(-(bR*od.x + bM*1.11*od.y + bO*od.z));
    sum += T * sunlight(p, bM) * (bR*rho.x*(pR + 0.055) + bM*rho.y*(pM + 0.05));
    t0 = t1;
  }
  // Single scattering leaves the horizon slightly green; real skies fill in blue.
  return sum * ${(SOLAR * 1.3).toFixed(2)} * vec3(0.95, 0.955, 1.12);
}
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0 - 2.0*f); return texture2D(uNoise, (i + f + 0.5)/256.0).r; }
float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 6; i++){ s += a*vnoise(p); p = mat2(1.6, 1.2, -1.2, 1.6)*p + 7.31; a *= 0.51; } return s; }
float cloudAt(vec2 p){
  vec2 w = vec2(uTime*0.0045, uTime*0.0017);
  float c = fbm(p*0.85 + w)*0.82 + fbm(p*3.3 - w*0.6)*0.2;
  float cov = mix(0.67, 0.27, uCloud);
  return smoothstep(cov, cov + 0.24, c);
}
void main(){
  float phi = (vUv.x - 0.5)*2.0*PI, th = (vUv.y - 0.5)*PI;
  vec3 d = vec3(cos(th)*cos(phi), sin(th), cos(th)*sin(phi));
  vec3 col = atmosphere(d) + uAmbient*0.02 + vec3(0.0046, 0.0064, 0.0122);
  float open = 1.0;

  float over = smoothstep(0.72, 1.0, uCloud);
  vec3 grey = (uAmbient*0.55 + uCloudSun*0.028)*mix(1.0, 0.62, uRain);
  col = mix(col, grey*(0.62 + 0.55*smoothstep(0.0, 0.7, d.y)), over*0.92);
  open *= 1.0 - over*0.985;

  if (d.y > 0.008){
    vec2 p = d.xz/(d.y + 0.085)*1.12;
    float c = cloudAt(p);
    if (c > 0.002){
      vec2 s = normalize(uSun.xz + 1e-4)*mix(0.17, 0.05, clamp(uSun.y, 0.0, 1.0));
      float occ = c*0.75 + cloudAt(p + s)*0.8 + cloudAt(p + s*2.3)*0.55;
      float T = exp(-occ*1.7), mu = dot(d, uSun);
      float silver = 0.34*pow(max(mu, 0.0), 14.0)*(1.0 - c*0.7);
      vec3 lit = uCloudSun*(T*0.23 + 0.02 + silver) + uAmbient*(0.95 - 0.35*c);
      lit *= mix(1.0, 0.5, uRain);
      float a = c*smoothstep(0.008, 0.13, d.y)*mix(0.94, 0.75, over);
      col = mix(col, lit, a);
      open *= 1.0 - a;
    }
  }
  if (uGround > 0.5){
    // Reflection-only foreground: tree line and ground, so car paint picks up a horizon.
    float az = phi*7.0;
    float h = 0.03 + 0.075*vnoise(vec2(az*1.3, 3.0)) + 0.028*vnoise(vec2(az*9.0, 8.0));
    float tree = smoothstep(h + 0.012, h - 0.012, d.y);
    col = mix(col, uGroundLight*vec3(0.030, 0.040, 0.018), tree*0.93);
    col = mix(col, uGroundLight*vec3(0.105, 0.105, 0.098), smoothstep(0.0, -0.05, d.y));
  }
  gl_FragColor = vec4(min(col, vec3(60.0)), open);
}`;

const DOME_FRAG = /* glsl */ `
precision highp float;
varying vec3 vDir;
uniform sampler2D uA, uB;
uniform float uMix, uNight;
uniform vec3 uSun, uSunColor, uMoon;
float h31(vec3 p){ p = fract(p*0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y)*p.z); }
void main(){
  vec3 d = normalize(vDir);
  vec2 uv = vec2(atan(d.z, d.x)*0.15915494 + 0.5, asin(clamp(d.y, -1.0, 1.0))*0.31830989 + 0.5);
  vec4 s = mix(texture2D(uA, uv), texture2D(uB, uv), uMix);
  vec3 c = s.rgb;
  float mu = dot(d, uSun);
  c += uSunColor*(smoothstep(0.99990, 0.99996, mu)*70.0 + pow(max(mu, 0.0), 900.0)*1.4)*s.a*smoothstep(-0.02, 0.01, d.y);
  if (uNight > 0.01 && d.y > 0.0){
    vec3 q = d*210.0, i = floor(q);
    float h = h31(i);
    float star = step(0.9965, h)*smoothstep(0.42, 0.05, length(fract(q) - 0.5))*(0.3 + 0.7*fract(h*917.0));
    c += star*uNight*s.a*vec3(0.32, 0.35, 0.42)*smoothstep(0.02, 0.25, d.y);
    float m = dot(d, uMoon);
    c += vec3(0.95, 0.97, 1.0)*(smoothstep(0.99984, 0.99989, m)*2.2 + pow(max(m, 0.0), 500.0)*0.05)*uNight*(0.15 + 0.85*s.a);
  }
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export interface SkyState {
  hour: number;
  cloud: number;
  rain: number;
  haze: number;
}

/** Sun, moon, sky panorama, image-based lighting, fog and exposure. */
export class Environment {
  readonly sun = new DirectionalLight('#ffffff', 1);
  readonly fog = new FogExp2('#ffffff', 0.001);
  readonly sunDir = new Vector3(0, 1, 0);
  /** Average incoming light, used to tint unlit effects (rain, smoke, spray). */
  readonly ambient = new Color();
  state: SkyState = { hour: 9, cloud: 0.3, rain: 0, haze: 0.3 };
  exposure = 1;
  /** 0 by day, 1 in full darkness. Street lamps and windows follow it. */
  night = 0;
  /** Extra brightness from lightning. */
  flash = 0;

  private readonly pmrem: PMREMGenerator;
  private readonly sky: [WebGLRenderTarget, WebGLRenderTarget];
  private readonly envSource: WebGLRenderTarget;
  private envMap: WebGLRenderTarget | null = null;
  private readonly painter: ShaderMaterial;
  private readonly dome: Mesh<SphereGeometry, ShaderMaterial>;
  private readonly quad = new Scene();
  private readonly quadCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private front = 0;
  private tile = -1;
  private wait = 0;
  private lastEnv = { hour: -99, cloud: -1, rain: -1 };
  private readonly tiles: number;
  private readonly range: number;
  private readonly moon = new Vector3(-0.42, 0.58, -0.38).normalize();
  private readonly lightMatrix = new Matrix4();
  private readonly v = new Vector3();
  private photo: Texture | null = null;
  private clock = 0;
  private solveIn = 0;

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly scene: Scene,
    quality: QualityId,
  ) {
    const q = QUALITY[quality];
    this.tiles = quality === 'low' ? 12 : 16;
    this.range = q.shadowRange;
    this.pmrem = new PMREMGenerator(renderer);
    const r = rng(5);
    const noise = new DataTexture(new Uint8Array(256 * 256).map(() => r() * 255), 256, 256, RedFormat);
    noise.wrapS = noise.wrapT = RepeatWrapping;
    noise.minFilter = noise.magFilter = LinearFilter;
    noise.needsUpdate = true;

    const target = (w: number) => {
      const t = new WebGLRenderTarget(w, w / 2, { type: HalfFloatType, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter });
      t.texture.wrapS = RepeatWrapping;
      t.texture.mapping = EquirectangularReflectionMapping;
      return t;
    };
    this.sky = [target(q.skySize), target(q.skySize)];
    this.envSource = target(q.envSize);
    this.painter = new ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uNoise: { value: noise }, uSun: { value: new Vector3() }, uCloudSun: { value: new Color() }, uAmbient: { value: new Color() },
        uGroundLight: { value: new Color() }, uCloud: { value: 0 }, uRain: { value: 0 }, uHaze: { value: 0 }, uTime: { value: 0 }, uGround: { value: 0 },
      },
    });
    const plane = new Mesh(new PlaneGeometry(2, 2), this.painter);
    plane.frustumCulled = false;
    this.quad.add(plane);

    this.dome = new Mesh(
      new SphereGeometry(1, 32, 16),
      new ShaderMaterial({
        side: BackSide,
        depthWrite: false,
        depthTest: true,
        uniforms: {
          uA: { value: this.sky[0].texture }, uB: { value: this.sky[1].texture }, uMix: { value: 0 }, uNight: { value: 0 },
          uSun: { value: this.sunDir }, uSunColor: { value: new Color() }, uMoon: { value: this.moon },
        },
        vertexShader: /* glsl */ `varying vec3 vDir; void main(){ vDir = position; vec4 p = projectionMatrix*vec4(mat3(viewMatrix)*position, 1.0); gl_Position = p.xyww; }`,
        fragmentShader: DOME_FRAG,
      }),
    );
    this.dome.frustumCulled = false;
    this.dome.renderOrder = -1000;
    scene.add(this.dome);

    const { sun } = this;
    sun.castShadow = true;
    sun.shadow.mapSize.set(q.shadowSize, q.shadowSize);
    Object.assign(sun.shadow.camera, { left: -this.range, right: this.range, top: this.range, bottom: -this.range, near: 1, far: 420 });
    sun.shadow.bias = -0.00018;
    sun.shadow.normalBias = (this.range * 2 * 1.6) / q.shadowSize;
    scene.add(sun, sun.target);
    scene.fog = this.fog;
  }

  /**
   * Optional photographed sky. Loads the .hdr from the manifest, uses it as the
   * background and as image-based lighting, and pins the sun to match.
   */
  async loadHDRI(): Promise<boolean> {
    if (!ASSETS.hdri.enabled) return false;
    try {
      const tex = await new HDRLoader().loadAsync(ASSETS.hdri.url);
      tex.mapping = EquirectangularReflectionMapping;
      this.photo = tex;
      this.scene.background = tex;
      this.dome.visible = false;
      this.scene.environment = this.pmrem.fromEquirectangular(tex).texture;
      return true;
    } catch {
      console.info(`[assets] HDRI not found at ${ASSETS.hdri.url}; using the procedural sky.`);
      return false;
    }
  }

  /** Jump to a state and rebuild sky and lighting right away (level start). */
  snap(state: SkyState): void {
    this.state = { ...state };
    this.solve();
    if (this.photo) return;
    for (const t of this.sky) this.paint(t, 0);
    this.dome.material.uniforms.uMix.value = 0;
    this.tile = -1;
    this.wait = 1.5;
    this.relight();
  }

  /** Sunlight at ground level after crossing the atmosphere. */
  private transmittance(el: number, haze: number): [number, number, number] {
    const deg = el / DEG;
    if (deg < -1.2) return [0, 0, 0];
    const m = 1 / (Math.max(Math.sin(el), -0.02) + 0.15 * Math.max(deg + 3.885, 0.35) ** -1.253);
    const mie = 4.44e-3 * 1.2 * (1 + 4 * haze);
    const fade = smoothstep(-1.2, 0.8, deg);
    return [0, 1, 2].map((i) => Math.exp(-m * (BETA_R[i] * 8 + mie + BETA_O[i] * 15 * 0.8)) * fade) as [number, number, number];
  }

  /** CPU copy of the sky model for one direction; feeds fog and ambient colour. */
  private airlight(d: Vector3): [number, number, number] {
    const { sunDir: s } = this;
    const RE = 6371;
    const RA = 6431;
    const bM = 4e-3 * (1 + 4 * this.state.haze);
    const exit = (o: Vector3, v: Vector3) => {
      const b = o.dot(v);
      return -b + Math.sqrt(Math.max(b * b - o.lengthSq() + RA * RA, 0));
    };
    const o = new Vector3(0, RE + 0.2, 0);
    const L = exit(o, d);
    const mu = d.dot(s);
    const pR = 0.0597 * (1 + mu * mu);
    const pM = (0.0796 * (1 - 0.6084)) / (1.6084 - 1.56 * mu) ** 1.5;
    const out: [number, number, number] = [0, 0, 0];
    const od = [0, 0, 0];
    let t0 = 0;
    for (let i = 0; i < 12; i++) {
      const t1 = L * ((i + 1) / 12) ** 2;
      const ds = t1 - t0;
      const p = o.clone().addScaledVector(d, t0 + ds / 2);
      const h = p.length() - RE;
      const rho = [Math.exp(-h / 8) * ds, Math.exp(-h / 1.2) * ds, Math.max(0, 1 - Math.abs(h - 25) / 15) * ds];
      for (let c = 0; c < 3; c++) od[c] += rho[c];
      t0 = t1;
      const b = p.dot(s);
      if (b < 0 && b * b - p.lengthSq() + RE * RE > 0) continue;
      const step = exit(p, s) / 4;
      const so = [0, 0, 0];
      for (let j = 0; j < 4; j++) {
        const hs = p.clone().addScaledVector(s, step * (j + 0.5)).length() - RE;
        so[0] += Math.exp(-hs / 8) * step;
        so[1] += Math.exp(-hs / 1.2) * step;
        so[2] += Math.max(0, 1 - Math.abs(hs - 25) / 15) * step;
      }
      for (let c = 0; c < 3; c++) {
        const T = Math.exp(-(BETA_R[c] * (od[0] + so[0]) + bM * 1.11 * (od[1] + so[1]) + BETA_O[c] * (od[2] + so[2])));
        out[c] += T * (BETA_R[c] * rho[0] * (pR + 0.055) + bM * rho[1] * (pM + 0.05)) * SOLAR * 1.3;
      }
    }
    return [out[0] * 0.95, out[1] * 0.955, out[2] * 1.12];
  }

  /** Derives every light level from the clock and the weather. */
  private solve(): void {
    const { hour, cloud, rain, haze } = this.state;
    // Solar path for ~38° latitude, a little after the spring equinox.
    const lat = 38 * DEG;
    const dec = 8 * DEG;
    const H = (hour - 12.2) * 15 * DEG;
    const sinEl = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(H);
    const el = Math.asin(sinEl);
    const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(lat) - Math.tan(dec) * Math.cos(lat));
    this.sunDir.set(-Math.sin(az) * Math.cos(el), sinEl, Math.cos(az) * Math.cos(el));

    const T = this.transmittance(el, haze);
    const over = smoothstep(0.55, 0.97, cloud);
    const zen = this.airlight(new Vector3(0, 1, 0));
    const h1 = this.airlight(new Vector3(0.71, 0.05, 0.71).normalize());
    const h2 = this.airlight(new Vector3(-0.71, 0.05, -0.71).normalize());
    const h3 = this.airlight(new Vector3(0.71, 0.05, -0.71).normalize());
    this.night = smoothstep(2 * DEG, -7 * DEG, el);

    // Unobstructed sun drives the clouds; the ground gets what comes through.
    const u = this.painter.uniforms;
    (u.uCloudSun.value as Color).setRGB(T[0] * SOLAR, T[1] * SOLAR, T[2] * SOLAR);
    (u.uAmbient.value as Color).setRGB(...([0, 1, 2].map((i) => zen[i] * 0.8 + (h1[i] + h2[i] + h3[i]) * 0.12 + 0.004) as [number, number, number]));
    (u.uSun.value as Vector3).copy(this.sunDir);
    u.uCloud.value = cloud;
    u.uRain.value = rain;
    u.uHaze.value = haze;

    const { sun, fog } = this;
    const direct = 1 - 0.965 * over;
    const lum = (T[0] * 0.21 + T[1] * 0.72 + T[2] * 0.07) * SOLAR;
    if (lum > 0.02) {
      sun.color.setRGB(T[0], T[1], T[2]);
      sun.intensity = SOLAR * direct;
      this.v.copy(this.sunDir);
      if (this.v.y < 0.035) this.v.setY(0.035).normalize();
    } else {
      sun.color.setRGB(0.62, 0.74, 1);
      sun.intensity = 0.13 * this.night * (1 - over * 0.85);
      this.v.copy(this.moon);
    }
    (this.dome.material.uniforms.uSunColor.value as Color).setRGB(T[0] * SOLAR, T[1] * SOLAR, T[2] * SOLAR);
    this.dome.material.uniforms.uNight.value = this.night;

    // Haze takes the colour of the horizon; cloud cover drains it to grey.
    const amb = u.uAmbient.value as Color;
    const grey = [amb.r, amb.g, amb.b].map((c, i) => (c * 0.55 + T[i] * SOLAR * 0.028) * 0.66 * lerp(1, 0.62, rain));
    fog.color.setRGB(...([0, 1, 2].map((i) => lerp(h2[i] * 0.42 + h3[i] * 0.42, grey[i], over * 0.92) + [0.003, 0.0042, 0.0078][i]) as [number, number, number]));
    fog.density = 0.00042 + 0.0011 * haze + 0.0017 * rain;

    const skyE = (amb.r * 0.3 + amb.g * 0.6 + amb.b * 0.1) * Math.PI * lerp(1, 0.8, over) + lum * 0.09 * over;
    const total = lum * direct * Math.max(sinEl, 0) + skyE;
    (u.uGroundLight.value as Color).setRGB(...([0, 1, 2].map((i) => (T[i] * SOLAR * direct * Math.max(sinEl, 0) + [amb.r, amb.g, amb.b][i] * 2.6) + 0.012) as [number, number, number]));
    this.ambient.setRGB(...([0, 1, 2].map((i) => T[i] * SOLAR * direct * 0.11 + [amb.r, amb.g, amb.b][i] * 0.75 + 0.012) as [number, number, number]));
    this.exposure = clamp(0.98 * (6.2 / (total + 0.035)) ** 0.58, 0.72, 7.5);
  }

  private paint(target: WebGLRenderTarget, ground: number): void {
    const { renderer } = this;
    this.painter.uniforms.uGround.value = ground;
    this.painter.uniforms.uTime.value = this.clock;
    const prev = renderer.getRenderTarget();
    const tone = renderer.toneMapping;
    renderer.toneMapping = 0;
    renderer.setRenderTarget(target);
    renderer.render(this.quad, this.quadCam);
    renderer.setRenderTarget(prev);
    renderer.toneMapping = tone;
  }

  /** Re-filters the panorama into roughness-aware image-based lighting. */
  private relight(): void {
    this.paint(this.envSource, 1);
    this.envMap = this.pmrem.fromEquirectangular(this.envSource.texture, this.envMap ?? undefined);
    this.scene.environment = this.envMap.texture;
    this.lastEnv = { hour: this.state.hour, cloud: this.state.cloud, rain: this.state.rain };
  }

  /** @param focus car position, @param ahead unit driving direction */
  update(dt: number, focus: Vector3, ahead: Vector3): void {
    this.clock += dt;
    // The sun moves slowly: a few updates a second are indistinguishable from more.
    this.solveIn -= dt;
    if (this.solveIn <= 0) {
      this.solveIn = 0.2;
      this.solve();
    }
    this.flash = damp(this.flash, 0, 7, dt);
    this.scene.environmentIntensity = 1 + this.flash * 5;

    if (this.photo) {
      this.v.set(...ASSETS.hdri.sun).normalize();
    } else if (this.tile < 0) {
      this.wait -= dt;
      // Crossfade the two panoramas while waiting, so clouds drift smoothly.
      const m = this.dome.material.uniforms.uMix;
      m.value = clamp(m.value + (this.front === 1 ? dt : -dt) / 2.2);
      if (this.wait <= 0) this.tile = 0;
    } else {
      // Paint the hidden panorama a strip at a time to avoid a frame spike.
      const back = this.sky[1 - this.front];
      const h = back.height / this.tiles;
      back.scissorTest = true;
      back.scissor.set(0, Math.floor(this.tile * h), back.width, Math.ceil(h));
      this.paint(back, 0);
      back.scissorTest = false;
      if (++this.tile >= this.tiles) {
        this.tile = -1;
        this.front = 1 - this.front;
        this.wait = 2.4;
        const e = this.lastEnv;
        if (Math.abs(e.hour - this.state.hour) > 0.02 || Math.abs(e.cloud - this.state.cloud) > 0.02 || Math.abs(e.rain - this.state.rain) > 0.03) this.relight();
      }
    }

    // Keep the shadow map centred ahead of the car, snapped to whole texels.
    const { sun } = this;
    const texel = (this.range * 2) / sun.shadow.mapSize.x;
    const c = new Vector3().copy(focus).addScaledVector(ahead, this.range * 0.5);
    this.lightMatrix.lookAt(this.v, new Vector3(), new Vector3(0, 1, 0));
    const inv = this.lightMatrix.clone().invert();
    c.applyMatrix4(inv);
    c.x = Math.round(c.x / texel) * texel;
    c.y = Math.round(c.y / texel) * texel;
    c.applyMatrix4(this.lightMatrix);
    sun.target.position.copy(c);
    sun.position.copy(c).addScaledVector(this.v, 210);
    sun.target.updateMatrixWorld();
  }

  dispose(): void {
    for (const t of [...this.sky, this.envSource]) t.dispose();
    this.envMap?.dispose();
    this.pmrem.dispose();
  }
}
