import { Color, Mesh, ShaderMaterial, Vector3, type BufferGeometry } from 'three';

/** Wiper geometry on the glass: pivot x, arm length and full sweep (radians). */
export const WIPERS = [
  { x: 0.5, length: 0.94, sweep: 1.62 },
  { x: -0.1, length: 0.78, sweep: 1.5 },
] as const;

/**
 * Raindrops on the windscreen. Each drop has a birth time measured from the last
 * wiper pass over that spot, so blades really do clear the glass and rain really
 * does fill it again. Drops show a tiny upside-down world: dark above, sky below.
 */
export class WindscreenRain {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>;

  constructor(glass: BufferGeometry) {
    const mat = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: 2,
      uniforms: { uTime: { value: 0 }, uRain: { value: 0 }, uPhase: { value: 0 }, uCycle: { value: 1 }, uRate: { value: 0 }, uLight: { value: new Color() }, uCam: { value: new Vector3() } },
      vertexShader: /* glsl */ `
        varying vec2 vP; varying float vD; uniform vec3 uCam;
        void main(){ vP = vec2(position.x, (position.y - 0.99)*1.98); vec4 w = modelMatrix*vec4(position, 1.0); vD = distance(w.xyz, uCam); gl_Position = projectionMatrix*viewMatrix*w; }`,
      fragmentShader: /* glsl */ `
        varying vec2 vP; varying float vD; uniform float uTime, uRain, uPhase, uCycle, uRate; uniform vec3 uLight;
        float h(vec2 p){ p = fract(p*vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x*p.y); }
        // Seconds since a blade last crossed this point; large where none reaches.
        float dry(vec2 q, float px, float len, float sweep){
          vec2 r = vec2(px - q.x, q.y + 0.02); float l = length(r), a = atan(r.y, r.x);
          if (uRate < 0.01 || l > len || l < 0.06 || a < 0.0 || a > sweep) return 30.0;
          float u = acos(clamp(1.0 - 2.0*a/sweep, -1.0, 1.0))/6.2831853;
          return min(mod(uPhase - u, uCycle), mod(uPhase - (1.0 - u), uCycle))/uRate;
        }
        vec4 drops(vec2 p, float cell, float since, float slip){
          p.y += slip; vec2 g = p/cell, i = floor(g); float r1 = h(i + 0.3), r2 = h(i + 7.7), r3 = h(i + 13.1);
          float age = since - r1*2.6/max(uRain, 0.12);
          if (age < 0.0 || r3 > 0.35 + 0.6*uRain) return vec4(0.0);
          float R = (0.12 + 0.24*r2)*min(1.0, 0.45 + age*0.8);
          vec2 n = (fract(g) - 0.5 - (vec2(r2, r3) - 0.5)*0.42)/R; n.x *= 1.12;
          float d = length(n); if (d > 1.0) return vec4(0.0);
          float sky = smoothstep(0.45, -0.55, n.y);
          float light = mix(0.2, 1.5, sky)*(1.0 - 0.5*d*d) + 1.6*smoothstep(0.32, 0.12, length(n - vec2(-0.3, 0.42)));
          return vec4(vec3(light), smoothstep(1.0, 0.72, d)*0.62);
        }
        void main(){
          if (uRain < 0.03 || vD > 6.0) discard;
          float t = min(dry(vP, ${WIPERS[0].x.toFixed(2)}, ${WIPERS[0].length.toFixed(2)}, ${WIPERS[0].sweep.toFixed(2)}), dry(vP, ${WIPERS[1].x.toFixed(2)}, ${WIPERS[1].length.toFixed(2)}, ${WIPERS[1].sweep.toFixed(2)}));
          vec4 c = drops(vP, 0.021, t, 0.0);
          vec4 b = drops(vP + 0.37, 0.041, t*0.8, uTime*0.004);
          c = b.a > c.a ? b : c;
          c.a *= smoothstep(6.0, 3.5, vD);
          if (c.a < 0.01) discard;
          gl_FragColor = vec4(uLight*c.rgb, c.a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new Mesh(glass, mat);
    this.mesh.renderOrder = 12;
    this.mesh.visible = false;
  }

  /** @param phase wiper position in cycles, @param rate cycles per second (0 = parked) */
  update(time: number, rain: number, phase: number, cycle: number, rate: number, light: Color, cam: Vector3): void {
    this.mesh.visible = rain > 0.03;
    const u = this.mesh.material.uniforms;
    u.uTime.value = time;
    u.uRain.value = rain;
    u.uPhase.value = phase;
    u.uCycle.value = cycle;
    u.uRate.value = rate;
    (u.uLight.value as Color).copy(light);
    (u.uCam.value as Vector3).copy(cam);
  }
}
