import { clamp, fbm2, lerp, noise2, smoothstep, wrap, wrapDelta } from '../core/math';

/** Road cross-section, metres from the centreline. */
export const ROAD = {
  lane: 3.5,
  /** Two lanes each way; the painted edge line. */
  edge: 7,
  /** End of asphalt. */
  paved: 8.1,
  /** End of gravel verge. */
  verge: 9.8,
  rail: 9.15,
} as const;

export const WATER_LEVEL = -5.2;

const SCALE = 1.22;
const RAW: [number, number][] = [
  [0, 0], [220, -10], [400, 40], [510, 170], [500, 330], [390, 430], [400, 560], [300, 680], [130, 690],
  [20, 600], [-90, 520], [-240, 560], [-390, 500], [-450, 350], [-380, 220], [-400, 80], [-310, -30], [-160, -20],
];
const LAKE: [number, number, number] = [20 * SCALE, 300 * SCALE, 210];

export interface Projection {
  /** Distance along the lap (m) and signed lateral offset (+ = left). */
  s: number;
  d: number;
  /** Nearest sample index: pass it back as a hint for O(1) tracking. */
  i: number;
}

export interface Closure {
  s0: number;
  s1: number;
  /** +1 = left (oncoming) side, -1 = right side. */
  side: 1 | -1;
  edge: number;
}

export type SurfaceKind = 'asphalt' | 'gravel' | 'grass';

export interface GroundSample {
  y: number;
  nx: number;
  ny: number;
  nz: number;
  kind: SurfaceKind;
  /** Lateral offset, so callers can tell which side they are on. */
  d: number;
  s: number;
  i: number;
}

export const newGround = (): GroundSample => ({ y: 0, nx: 0, ny: 1, nz: 0, kind: 'asphalt', d: 0, s: 0, i: -1 });

/** Undisturbed countryside: rolling hills, a lake basin and a mountain rim. */
export function naturalHeight(x: number, z: number): number {
  let h = fbm2(x / 340 + 3.1, z / 340 - 7.7, 4) * 26 + fbm2(x / 90, z / 90, 3) * 3.2;
  const dl = Math.hypot(x - LAKE[0], (z - LAKE[1]) * 1.15) / LAKE[2];
  h -= 19 * smoothstep(1.35, 0.35, dl);
  const r = Math.hypot(x - 40, z - 400);
  const rim = smoothstep(760, 2300, r);
  if (rim > 0) h += rim * (150 + 190 * (0.5 + fbm2(x / 520 + 11, z / 520 + 5, 5)) + 40 * fbm2(x / 130, z / 130, 4));
  return h;
}

/**
 * The lap: a closed, uniformly sampled centreline with elevation, curvature and
 * superelevation. Every system (physics, traffic, scoring, scenery) shares the
 * same (s, d) coordinates, so "how far off the lane centre am I" is one lookup.
 */
export class Track {
  readonly count: number;
  readonly length: number;
  readonly ds: number;
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly z: Float64Array;
  /** Unit tangent in the ground plane. */
  readonly tx: Float64Array;
  readonly tz: Float64Array;
  /** Signed curvature, + = left. */
  readonly k: Float64Array;
  readonly bank: Float64Array;
  readonly grade: Float64Array;
  readonly railLeft: Uint8Array;
  readonly railRight: Uint8Array;
  closures: Closure[] = [];

  private readonly cell = 16;
  private readonly gx0: number;
  private readonly gz0: number;
  private readonly gw: number;
  private readonly gh: number;
  private readonly grid: Int32Array;

  constructor() {
    // Spline through the control points, then smooth so curvature eases in and out.
    const n = RAW.length;
    let px: number[] = [];
    let pz: number[] = [];
    for (let i = 0; i < n; i++) {
      const [a, b, c, d] = [0, 1, 2, 3].map((o) => RAW[(i + o + n - 1) % n]);
      for (let j = 0; j < 60; j++) {
        const t = j / 60;
        const h = (q: 0 | 1) =>
          SCALE * (b[q] + 0.5 * t * (c[q] - a[q] + t * (2 * a[q] - 5 * b[q] + 4 * c[q] - d[q] + t * (3 * (b[q] - c[q]) + d[q] - a[q]))));
        px.push(h(0));
        pz.push(h(1));
      }
    }
    const resample = (m: number) => {
      const L = px.length;
      const acc = [0];
      for (let i = 0; i < L; i++) acc.push(acc[i] + Math.hypot(px[(i + 1) % L] - px[i], pz[(i + 1) % L] - pz[i]));
      const total = acc[L];
      const qx: number[] = [];
      const qz: number[] = [];
      let j = 0;
      for (let i = 0; i < m; i++) {
        const s = (i / m) * total;
        while (acc[j + 1] < s) j++;
        const t = (s - acc[j]) / (acc[j + 1] - acc[j]);
        qx.push(lerp(px[j], px[(j + 1) % L], t));
        qz.push(lerp(pz[j], pz[(j + 1) % L], t));
      }
      px = qx;
      pz = qz;
      return total;
    };
    const blur = (a: number[], r: number, passes: number) => {
      const m = a.length;
      for (let p = 0; p < passes; p++) {
        const o = new Array<number>(m);
        let sum = 0;
        for (let i = -r; i <= r; i++) sum += a[wrap(i, m)];
        for (let i = 0; i < m; i++) {
          o[i] = sum / (2 * r + 1);
          sum += a[wrap(i + r + 1, m)] - a[wrap(i - r, m)];
        }
        a = o;
      }
      return a;
    };
    const approx = resample(1600);
    px = blur(px, 9, 3);
    pz = blur(pz, 9, 3);
    this.count = Math.round(approx / 2);
    this.length = resample(this.count);
    // One more pass: smoothing shortens the loop slightly, so measure it again.
    this.length = resample(this.count);
    this.ds = this.length / this.count;
    const m = this.count;
    this.x = Float64Array.from(px);
    this.z = Float64Array.from(pz);
    this.tx = new Float64Array(m);
    this.tz = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      const dx = px[(i + 1) % m] - px[(i + m - 1) % m];
      const dz = pz[(i + 1) % m] - pz[(i + m - 1) % m];
      const l = Math.hypot(dx, dz);
      this.tx[i] = dx / l;
      this.tz[i] = dz / l;
    }
    let k: number[] = [];
    for (let i = 0; i < m; i++) {
      const a = (i + m - 1) % m;
      const b = (i + 1) % m;
      // Heading = atan2(tx, tz); its derivative is + for left turns.
      const cross = this.tz[a] * this.tx[b] - this.tx[a] * this.tz[b];
      k.push(Math.asin(clamp(cross, -1, 1)) / (2 * this.ds));
    }
    k = blur(k, 4, 2);
    this.k = Float64Array.from(k);
    this.bank = Float64Array.from(blur(k.map((v) => clamp(v * 9, -0.055, 0.055)), 8, 2));

    // Elevation follows the land, smoothed to a drivable grade.
    let h = Array.from({ length: m }, (_, i) => naturalHeight(px[i], pz[i]));
    h = blur(h, 36, 3).map((v) => Math.max(v, WATER_LEVEL + 3.2));
    h = blur(h, 12, 2);
    this.y = Float64Array.from(h);
    this.grade = new Float64Array(m);
    for (let i = 0; i < m; i++) this.grade[i] = (h[(i + 1) % m] - h[(i + m - 1) % m]) / (2 * this.ds);

    // Guard rails on the outside of bends and wherever the ground drops away.
    this.railLeft = new Uint8Array(m);
    this.railRight = new Uint8Array(m);
    for (let i = 0; i < m; i++) {
      for (const [side, arr] of [[1, this.railLeft], [-1, this.railRight]] as const) {
        const ox = px[i] + this.tz[i] * side * 32;
        const oz = pz[i] - this.tx[i] * side * 32;
        const drop = h[i] - naturalHeight(ox, oz);
        if (k[i] * side < -1 / 175 || drop > 6.5) for (let q = -9; q <= 9; q++) arr[wrap(i + q, m)] = 1;
      }
    }

    // Coarse lookup grid for global projection.
    const pad = 140;
    this.gx0 = Math.min(...px) - pad;
    this.gz0 = Math.min(...pz) - pad;
    this.gw = Math.ceil((Math.max(...px) + pad - this.gx0) / this.cell);
    this.gh = Math.ceil((Math.max(...pz) + pad - this.gz0) / this.cell);
    this.grid = new Int32Array(this.gw * this.gh);
    for (let j = 0; j < this.gh; j++) {
      for (let i = 0; i < this.gw; i++) {
        const cx = this.gx0 + (i + 0.5) * this.cell;
        const cz = this.gz0 + (j + 0.5) * this.cell;
        let best = 0;
        let bd = Infinity;
        for (let q = 0; q < m; q += 4) {
          const d = (px[q] - cx) ** 2 + (pz[q] - cz) ** 2;
          if (d < bd) {
            bd = d;
            best = q;
          }
        }
        this.grid[j * this.gw + i] = best;
      }
    }
  }

  /** Nearest point on the centreline. With a hint the search is purely local. */
  project(x: number, z: number, hint = -1, out: Projection = { s: 0, d: 0, i: 0 }): Projection {
    const m = this.count;
    let c = hint;
    let win = 5;
    if (c < 0) {
      const i = clamp(Math.floor((x - this.gx0) / this.cell), 0, this.gw - 1);
      const j = clamp(Math.floor((z - this.gz0) / this.cell), 0, this.gh - 1);
      c = this.grid[j * this.gw + i];
      win = 12;
    }
    const d2 = (i: number) => (this.x[i] - x) ** 2 + (this.z[i] - z) ** 2;
    let best = wrap(c, m);
    let bd = d2(best);
    for (let q = -win; q <= win; q++) {
      const i = wrap(c + q, m);
      const d = d2(i);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    // Keep walking if the minimum sits on the window edge.
    for (let guard = 0; guard < 200; guard++) {
      const a = wrap(best + 1, m);
      const b = wrap(best - 1, m);
      const da = d2(a);
      const db = d2(b);
      if (da < bd) [best, bd] = [a, da];
      else if (db < bd) [best, bd] = [b, db];
      else break;
    }
    // A stale hint can settle on the wrong side of the loop: start over globally.
    if (hint >= 0 && bd > 3600) return this.project(x, z, -1, out);
    const f = clamp(((x - this.x[best]) * this.tx[best] + (z - this.z[best]) * this.tz[best]) / this.ds, -1, 1);
    const fi = best + f;
    const i0 = Math.floor(fi);
    const t = fi - i0;
    const a = wrap(i0, m);
    const b = wrap(i0 + 1, m);
    const cx = lerp(this.x[a], this.x[b], t);
    const cz = lerp(this.z[a], this.z[b], t);
    const tx = lerp(this.tx[a], this.tx[b], t);
    const tz = lerp(this.tz[a], this.tz[b], t);
    out.s = wrap(fi * this.ds, this.length);
    out.d = (x - cx) * tz - (z - cz) * tx;
    out.i = best;
    return out;
  }

  /** Interpolated scalar at distance s. */
  read(a: Float64Array, s: number): number {
    const f = wrap(s, this.length) / this.ds;
    const i = Math.floor(f);
    return lerp(a[i % this.count], a[(i + 1) % this.count], f - i);
  }

  /** Smooth centreline height (cubic, so tyres never feel the sample joints). */
  private centreY(s: number): number {
    const m = this.count;
    const f = wrap(s, this.length) / this.ds;
    const i = Math.floor(f);
    const t = f - i;
    const a = i % m;
    const b = (i + 1) % m;
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * this.y[a] + (t3 - 2 * t2 + t) * this.ds * this.grade[a] + (3 * t2 - 2 * t3) * this.y[b] + (t3 - t2) * this.ds * this.grade[b];
  }

  /** Height of the engineered cross-section (valid out to the verge). */
  roadHeight(s: number, d: number): number {
    const e = this.read(this.bank, s);
    const a = Math.abs(d);
    const crown = 0.016 * (1 - Math.abs(e) / 0.055);
    const p = Math.min(a, ROAD.paved);
    let y = this.centreY(s) - e * clamp(d, -ROAD.paved, ROAD.paved) - crown * p;
    if (a > ROAD.paved) y -= (a - ROAD.paved) * 0.06;
    return y;
  }

  /** World position at (s, d); y follows the road surface. */
  point(s: number, d: number, out: { x: number; y: number; z: number }): void {
    const x = this.read(this.x, s);
    const z = this.read(this.z, s);
    const tx = this.read(this.tx, s);
    const tz = this.read(this.tz, s);
    out.x = x + tz * d;
    out.z = z - tx * d;
    out.y = this.roadHeight(s, d);
  }

  /** Heading angle about +Y at s (0 = facing +Z). */
  heading(s: number): number {
    return Math.atan2(this.read(this.tx, s), this.read(this.tz, s));
  }

  /** Terrain height anywhere, blended into the road's cut and fill. */
  height(x: number, z: number, p: Projection): number {
    const a = Math.abs(p.d);
    if (a < ROAD.verge) return this.roadHeight(p.s, p.d);
    const edge = this.roadHeight(p.s, Math.sign(p.d) * ROAD.verge);
    const w = smoothstep(ROAD.verge - 1, 48, a);
    const ditch = 0.45 * smoothstep(ROAD.verge, 12, a) * smoothstep(17, 12.5, a);
    const bumps = noise2(x * 0.23, z * 0.23) * 0.16 * smoothstep(ROAD.verge, 14, a);
    return lerp(edge, naturalHeight(x, z), w) - ditch + bumps;
  }

  private readonly proj: Projection = { s: 0, d: 0, i: 0 };

  /** Full ground query used by the tyres, camera and particles. */
  ground(x: number, z: number, out: GroundSample): GroundSample {
    const p = this.project(x, z, out.i, this.proj);
    const a = Math.abs(p.d);
    out.s = p.s;
    out.d = p.d;
    out.i = p.i;
    out.y = this.height(x, z, p);
    if (a < ROAD.verge) {
      out.kind = a < ROAD.paved ? 'asphalt' : 'gravel';
      const g = this.read(this.grade, p.s);
      const e = this.read(this.bank, p.s) + Math.sign(p.d) * 0.014;
      const tx = this.tx[p.i];
      const tz = this.tz[p.i];
      const nx = -g * tx + e * tz;
      const nz = -g * tz - e * tx;
      const l = Math.sqrt(nx * nx + nz * nz + 1);
      out.nx = nx / l;
      out.ny = 1 / l;
      out.nz = nz / l;
      // Surface texture: gentle waves, fine grain and the rumble strip.
      out.y += noise2(x * 0.42, z * 0.42) * 0.0045 + noise2(x * 2.1, z * 2.1) * 0.0018;
      if (a > ROAD.edge + 0.08 && a < ROAD.edge + 0.46) out.y += 0.007 * Math.max(0, Math.sin((p.s * Math.PI * 2) / 0.62));
      if (a > ROAD.paved) out.y += noise2(x * 3.1, z * 3.1) * 0.011;
    } else {
      out.kind = 'grass';
      const e = 0.6;
      const q: Projection = { s: 0, d: 0, i: p.i };
      const hx = this.height(x + e, z, this.project(x + e, z, p.i, q));
      const hz = this.height(x, z + e, this.project(x, z + e, p.i, q));
      const nx = (out.y - hx) / e;
      const nz = (out.y - hz) / e;
      const l = Math.sqrt(nx * nx + nz * nz + 1);
      out.nx = nx / l;
      out.ny = 1 / l;
      out.nz = nz / l;
      out.y += noise2(x * 1.7, z * 1.7) * 0.02;
    }
    return out;
  }

  /** Physical lateral limit (guard rail or closure barrier) on one side, or Infinity. */
  limit(s: number, side: 1 | -1): number {
    const i = Math.floor(wrap(s, this.length) / this.ds) % this.count;
    let l = (side > 0 ? this.railLeft : this.railRight)[i] ? ROAD.rail : Infinity;
    for (const c of this.closures) if (c.side === side) l = Math.min(l, this.closureEdge(c, s));
    return l;
  }

  /** Where a closure's barrier line runs at s, including the entry/exit taper. */
  closureEdge(c: Closure, s: number): number {
    const u = wrapDelta(s - c.s0, this.length);
    const len = c.s1 - c.s0;
    if (u < 0 || u > len) return Infinity;
    // The taper must face the flow: long on entry, short on exit.
    const entry = c.side < 0 ? u : len - u;
    const exit = len - entry;
    return lerp(ROAD.rail, c.edge, Math.min(smoothstep(0, 42, entry), smoothstep(0, 14, exit)));
  }

  /** Drivable half-width on a side for markings, AI and scoring. */
  openEdge(s: number, side: 1 | -1): number {
    let l: number = ROAD.edge;
    for (const c of this.closures) if (c.side === side) l = Math.min(l, this.closureEdge(c, s));
    return l;
  }
}
