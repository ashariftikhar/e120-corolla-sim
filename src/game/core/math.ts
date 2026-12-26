/** Small numeric toolkit shared by physics, procedural geometry and gameplay. */

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export const clamp = (v: number, lo = 0, hi = 1): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const invLerp = (a: number, b: number, v: number): number => clamp((v - a) / (b - a));
export const smoothstep = (e0: number, e1: number, v: number): number => {
  const t = clamp((v - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
/** Frame-rate independent exponential approach. */
export const damp = (a: number, b: number, lambda: number, dt: number): number => b + (a - b) * Math.exp(-lambda * dt);
/** Move towards a target at a limited rate. */
export const approach = (a: number, b: number, step: number): number => (a < b ? Math.min(a + step, b) : Math.max(a - step, b));
export const wrap = (v: number, n: number): number => ((v % n) + n) % n;
/** Signed shortest difference on a ring of circumference n. */
export const wrapDelta = (d: number, n: number): number => {
  const w = wrap(d, n);
  return w > n / 2 ? w - n : w;
};

/** Deterministic PRNG (mulberry32) so the world is identical on every load. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hash = (x: number, y: number): number => {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** Quintic-smoothed value noise in [-1, 1]. */
export function noise2(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hash(ix, iy);
  const b = hash(ix + 1, iy);
  const c = hash(ix, iy + 1);
  const d = hash(ix + 1, iy + 1);
  return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1;
}

export function fbm2(x: number, y: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  for (let i = 0; i < octaves; i++) {
    sum += noise2(x, y) * amp;
    const nx = x * 1.62 + y * 1.18 + 17.3;
    y = y * 1.62 - x * 1.18 + 9.1;
    x = nx;
    amp *= 0.5;
  }
  return sum;
}

export type Points = ReadonlyArray<readonly [number, number]>;

/**
 * Keyed 1-D curve: monotone cubic through the keys, optionally blurred so the
 * second derivative is continuous too (visible as clean reflections on the car
 * body), then baked to a lookup table with cubic sampling.
 */
export class Curve1D {
  private readonly lut: Float64Array;
  private readonly x0: number;
  private readonly scale: number;
  private readonly n: number;

  constructor(points: Points, smooth = 0, n = 512) {
    const p = [...points].sort((a, b) => a[0] - b[0]);
    const k = p.length;
    this.n = n;
    this.x0 = p[0][0];
    const range = p[k - 1][0] - this.x0 || 1;
    this.scale = (n - 1) / range;

    // Fritsch–Carlson tangents: never overshoots a key.
    const d: number[] = [];
    for (let i = 0; i < k - 1; i++) d.push((p[i + 1][1] - p[i][1]) / (p[i + 1][0] - p[i][0]));
    const m: number[] = [d[0] ?? 0];
    for (let i = 1; i < k - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]));
    m.push(d[k - 2] ?? 0);

    let lut = new Float64Array(n);
    let s = 0;
    for (let i = 0; i < n; i++) {
      const x = this.x0 + i / this.scale;
      while (s < k - 2 && x > p[s + 1][0]) s++;
      const h = p[s + 1] ? p[s + 1][0] - p[s][0] : 1;
      const t = clamp((x - p[s][0]) / h);
      const y0 = p[s][1];
      const y1 = p[s + 1] ? p[s + 1][1] : y0;
      const t2 = t * t;
      const t3 = t2 * t;
      lut[i] = (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * h * m[s] + (-2 * t3 + 3 * t2) * y1 + (t3 - t2) * h * (m[s + 1] ?? 0);
    }
    const r = Math.round((smooth * this.scale) / 1.8);
    for (let pass = 0; pass < 3 && r > 0; pass++) {
      const out = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        // Shrink the kernel near the ends so end values stay put.
        const q = Math.min(r, i, n - 1 - i);
        let acc = 0;
        for (let j = -q; j <= q; j++) acc += lut[i + j];
        out[i] = acc / (2 * q + 1);
      }
      lut = out;
    }
    this.lut = lut;
  }

  at(x: number): number {
    const { lut, n } = this;
    const t = clamp((x - this.x0) * this.scale, 0, n - 1.000001);
    const i = Math.floor(t);
    const f = t - i;
    const p1 = lut[i];
    const p2 = lut[i + 1];
    const p0 = i > 0 ? lut[i - 1] : p1;
    const p3 = i < n - 2 ? lut[i + 2] : p2;
    return p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)));
  }

  slope(x: number): number {
    const e = 1.5 / this.scale;
    return (this.at(x + e) - this.at(x - e)) / (2 * e);
  }
}
