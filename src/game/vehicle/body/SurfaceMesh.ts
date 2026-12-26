import { BufferAttribute, BufferGeometry } from 'three';
import { clamp } from '../../core/math';

/** Signed field: negative inside, positive outside, roughly metric. */
export type Field = (x: number, y: number, z: number) => number;
export type Vec3 = readonly [number, number, number];
export type UvMode = 'side' | 'front' | 'top';

/**
 * Triangle mesh with the handful of operations a panel shop needs:
 *
 *   polygonize -> split -> split -> ... -> solidify -> toGeometry
 *
 * Every panel is cut from one continuous surface, so reflections flow across
 * shut-lines exactly as they do on pressed steel.
 */
export class SurfaceMesh {
  readonly pos: Float32Array;
  readonly nor: Float32Array;
  readonly idx: Uint32Array;

  constructor(pos: Float32Array | number[], nor: Float32Array | number[], idx: Uint32Array | number[]) {
    this.pos = pos instanceof Float32Array ? pos : new Float32Array(pos);
    this.nor = nor instanceof Float32Array ? nor : new Float32Array(nor);
    this.idx = idx instanceof Uint32Array ? idx : new Uint32Array(idx);
  }

  get vertexCount(): number {
    return this.pos.length / 3;
  }

  /** Surface-nets extraction with vertices projected back onto the true surface. */
  static polygonize(f: Field, min: Vec3, max: Vec3, cell: number): SurfaceMesh {
    const nx = Math.ceil((max[0] - min[0]) / cell) + 2;
    const ny = Math.ceil((max[1] - min[1]) / cell) + 2;
    const nz = Math.ceil((max[2] - min[2]) / cell) + 2;
    const val = new Float32Array(nx * ny * nz);
    const at = (i: number, j: number, k: number) => i + nx * (j + ny * k);

    // Evaluate in 4³ blocks; blocks far from the surface get one sample.
    const B = 4;
    const reach = B * cell * 0.87 * 1.7;
    for (let k0 = 0; k0 < nz; k0 += B) {
      for (let j0 = 0; j0 < ny; j0 += B) {
        for (let i0 = 0; i0 < nx; i0 += B) {
          const d = f(min[0] + (i0 + 1.5) * cell, min[1] + (j0 + 1.5) * cell, min[2] + (k0 + 1.5) * cell);
          const far = Math.abs(d) > reach;
          for (let k = k0; k < Math.min(k0 + B, nz); k++) {
            for (let j = j0; j < Math.min(j0 + B, ny); j++) {
              for (let i = i0; i < Math.min(i0 + B, nx); i++) {
                val[at(i, j, k)] = far ? d : f(min[0] + i * cell, min[1] + j * cell, min[2] + k * cell);
              }
            }
          }
        }
      }
    }

    const cellId = new Int32Array(nx * ny * nz).fill(-1);
    const pos: number[] = [];
    const nor: number[] = [];
    const idx: number[] = [];
    // The 12 cube edges as corner pairs (corner bits: x, y, z).
    const ca = [0, 0, 0, 4, 1, 1, 2, 2, 3, 4, 5, 6];
    const cb = [1, 2, 4, 6, 3, 5, 3, 6, 7, 5, 7, 7];
    const v = new Float64Array(8);
    const e = Math.min(0.004, cell * 0.2);

    for (let k = 0; k < nz - 1; k++) {
      for (let j = 0; j < ny - 1; j++) {
        for (let i = 0; i < nx - 1; i++) {
          let neg = 0;
          for (let c = 0; c < 8; c++) {
            v[c] = val[at(i + (c & 1), j + ((c >> 1) & 1), k + (c >> 2))];
            if (v[c] < 0) neg++;
          }
          if (neg === 0 || neg === 8) continue;
          let x = 0;
          let y = 0;
          let z = 0;
          let n = 0;
          for (let q = 0; q < 12; q++) {
            const a = ca[q];
            const b = cb[q];
            if (v[a] < 0 === v[b] < 0) continue;
            const t = v[a] / (v[a] - v[b]);
            x += (a & 1) + ((b & 1) - (a & 1)) * t;
            y += ((a >> 1) & 1) + (((b >> 1) & 1) - ((a >> 1) & 1)) * t;
            z += (a >> 2) + ((b >> 2) - (a >> 2)) * t;
            n++;
          }
          x = min[0] + (i + x / n) * cell;
          y = min[1] + (j + y / n) * cell;
          z = min[2] + (k + z / n) * cell;
          let gx = 0;
          let gy = 1;
          let gz = 0;
          for (let it = 0; it < 4; it++) {
            gx = f(x + e, y, z) - f(x - e, y, z);
            gy = f(x, y + e, z) - f(x, y - e, z);
            gz = f(x, y, z + e) - f(x, y, z - e);
            if (it === 3) break;
            const d = f(x, y, z);
            const g2 = (gx * gx + gy * gy + gz * gz) / (4 * e * e) + 1e-6;
            const s = clamp(d / g2, -cell, cell) / (2 * e);
            x -= gx * s;
            y -= gy * s;
            z -= gz * s;
          }
          const gl = Math.hypot(gx, gy, gz) || 1;
          cellId[at(i, j, k)] = pos.length / 3;
          pos.push(x, y, z);
          nor.push(gx / gl, gy / gl, gz / gl);
        }
      }
    }

    const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
      if (a < 0 || b < 0 || c < 0 || d < 0) return;
      if (flip) [b, d] = [d, b];
      const q = (p: number, r: number) =>
        (pos[p * 3] - pos[r * 3]) ** 2 + (pos[p * 3 + 1] - pos[r * 3 + 1]) ** 2 + (pos[p * 3 + 2] - pos[r * 3 + 2]) ** 2;
      if (q(a, c) < q(b, d)) idx.push(a, b, c, a, c, d);
      else idx.push(b, c, d, b, d, a);
    };
    for (let k = 1; k < nz - 1; k++) {
      for (let j = 1; j < ny - 1; j++) {
        for (let i = 1; i < nx - 1; i++) {
          const o = val[at(i, j, k)] < 0;
          if (o !== val[at(i + 1, j, k)] < 0)
            quad(cellId[at(i, j - 1, k - 1)], cellId[at(i, j, k - 1)], cellId[at(i, j, k)], cellId[at(i, j - 1, k)], !o);
          if (o !== val[at(i, j + 1, k)] < 0)
            quad(cellId[at(i - 1, j, k - 1)], cellId[at(i - 1, j, k)], cellId[at(i, j, k)], cellId[at(i, j, k - 1)], !o);
          if (o !== val[at(i, j, k + 1)] < 0)
            quad(cellId[at(i - 1, j - 1, k)], cellId[at(i, j - 1, k)], cellId[at(i, j, k)], cellId[at(i - 1, j, k)], !o);
        }
      }
    }
    return new SurfaceMesh(pos, nor, idx);
  }

  /** Keep the part where sign*field < level; cut edges are refined onto the contour. */
  private clip(field: Field, sign: 1 | -1, level: number): SurfaceMesh {
    const { pos, nor, idx } = this;
    const n = this.vertexCount;
    const s = new Float32Array(n);
    for (let i = 0; i < n; i++) s[i] = sign * field(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]) - level;
    const map = new Int32Array(n).fill(-1);
    const P: number[] = [];
    const N: number[] = [];
    const I: number[] = [];
    const cuts = new Map<number, number>();

    const keep = (i: number): number => {
      if (map[i] < 0) {
        map[i] = P.length / 3;
        P.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
        N.push(nor[i * 3], nor[i * 3 + 1], nor[i * 3 + 2]);
      }
      return map[i];
    };
    const cut = (i: number, j: number): number => {
      const key = i < j ? i * n + j : j * n + i;
      const hit = cuts.get(key);
      if (hit !== undefined) return hit;
      let a = 0;
      let b = 1;
      let fa = s[i];
      let fb = s[j];
      let t = fa / (fa - fb);
      const px = (q: number) => pos[i * 3 + q] + (pos[j * 3 + q] - pos[i * 3 + q]) * t;
      for (let it = 0; it < 4; it++) {
        const d = sign * field(px(0), px(1), px(2)) - level;
        if (Math.abs(d) < 2e-5) break;
        if (d < 0) {
          a = t;
          fa = d;
        } else {
          b = t;
          fb = d;
        }
        t = clamp(a + ((b - a) * fa) / (fa - fb || 1e-9), a, b);
      }
      t = clamp(t, 0.002, 0.998);
      const nx = nor[i * 3] + (nor[j * 3] - nor[i * 3]) * t;
      const ny = nor[i * 3 + 1] + (nor[j * 3 + 1] - nor[i * 3 + 1]) * t;
      const nz = nor[i * 3 + 2] + (nor[j * 3 + 2] - nor[i * 3 + 2]) * t;
      const l = Math.hypot(nx, ny, nz) || 1;
      const id = P.length / 3;
      P.push(px(0), px(1), px(2));
      N.push(nx / l, ny / l, nz / l);
      cuts.set(key, id);
      return id;
    };

    for (let t = 0; t < idx.length; t += 3) {
      const v = [idx[t], idx[t + 1], idx[t + 2]];
      const c = (s[v[0]] < 0 ? 1 : 0) + (s[v[1]] < 0 ? 1 : 0) + (s[v[2]] < 0 ? 1 : 0);
      if (c === 0) continue;
      if (c === 3) {
        I.push(keep(v[0]), keep(v[1]), keep(v[2]));
        continue;
      }
      // Rotate so the odd vertex is first.
      const odd = c === 1;
      let r = 0;
      while (s[v[r]] < 0 !== odd) r++;
      const a = v[r];
      const b = v[(r + 1) % 3];
      const d = v[(r + 2) % 3];
      if (odd) {
        I.push(keep(a), cut(a, b), cut(a, d));
      } else {
        const ab = cut(b, a);
        const ad = cut(d, a);
        const kb = keep(b);
        const kd = keep(d);
        I.push(kb, kd, ad, kb, ad, ab);
      }
    }
    return new SurfaceMesh(P, N, I);
  }

  /** Cut along field = 0, leaving a real gap of 2×gap between both parts. */
  split(field: Field, gap = 0): [inside: SurfaceMesh, outside: SurfaceMesh] {
    return [this.clip(field, 1, -gap), this.clip(field, -1, -gap)];
  }

  inside(field: Field): SurfaceMesh {
    return this.clip(field, 1, 0);
  }

  outside(field: Field): SurfaceMesh {
    return this.clip(field, -1, 0);
  }

  /** Move along normals. Pass a function for a varying depth (used for lamp bowls). */
  offset(d: number | Field): SurfaceMesh {
    const p = this.pos.slice();
    for (let i = 0; i < p.length; i += 3) {
      const k = typeof d === 'number' ? d : d(p[i], p[i + 1], p[i + 2]);
      p[i] += this.nor[i] * k;
      p[i + 1] += this.nor[i + 1] * k;
      p[i + 2] += this.nor[i + 2] * k;
    }
    return new SurfaceMesh(p, this.nor.slice(), this.idx);
  }

  /** Turn inside out: outer skin becomes inner trim. */
  flip(): SurfaceMesh {
    const idx = this.idx.slice();
    for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]];
    return new SurfaceMesh(this.pos, this.nor.map((v) => -v), idx);
  }

  recomputeNormals(): SurfaceMesh {
    const g = this.toGeometry();
    g.computeVertexNormals();
    return new SurfaceMesh(this.pos, (g.getAttribute('normal') as BufferAttribute).array as Float32Array, this.idx);
  }

  /**
   * Fold a flange inwards along every open edge. This is what makes a door read
   * as a pressed panel instead of a sheet of paper: a tiny rolled edge that
   * catches light, then a return of the given depth.
   */
  solidify(depth: number, bevel = 0.002): SurfaceMesh {
    const { pos, nor, idx } = this;
    const n = this.vertexCount;
    const seen = new Set<number>();
    for (let t = 0; t < idx.length; t += 3)
      for (let e = 0; e < 3; e++) seen.add(idx[t + e] * n + idx[t + ((e + 1) % 3)]);
    const edges: number[] = [];
    const out = new Map<number, [number, number, number]>();
    for (let t = 0; t < idx.length; t += 3) {
      for (let e = 0; e < 3; e++) {
        const a = idx[t + e];
        const b = idx[t + ((e + 1) % 3)];
        if (seen.has(b * n + a)) continue;
        edges.push(a, b);
        const ex = pos[b * 3] - pos[a * 3];
        const ey = pos[b * 3 + 1] - pos[a * 3 + 1];
        const ez = pos[b * 3 + 2] - pos[a * 3 + 2];
        for (const q of [a, b]) {
          const mx = nor[q * 3];
          const my = nor[q * 3 + 1];
          const mz = nor[q * 3 + 2];
          const o = out.get(q) ?? [0, 0, 0];
          o[0] += ey * mz - ez * my;
          o[1] += ez * mx - ex * mz;
          o[2] += ex * my - ey * mx;
          out.set(q, o);
        }
      }
    }
    const P = Array.from(pos);
    const N = Array.from(nor);
    const I = Array.from(idx);
    const ring = new Map<number, [number, number]>();
    for (const [q, o] of out) {
      const l = Math.hypot(o[0], o[1], o[2]) || 1;
      const [ox, oy, oz] = [o[0] / l, o[1] / l, o[2] / l];
      const [mx, my, mz] = [nor[q * 3], nor[q * 3 + 1], nor[q * 3 + 2]];
      const [px, py, pz] = [pos[q * 3], pos[q * 3 + 1], pos[q * 3 + 2]];
      const id = P.length / 3;
      P.push(px - mx * bevel + ox * bevel * 0.6, py - my * bevel + oy * bevel * 0.6, pz - mz * bevel + oz * bevel * 0.6);
      N.push(mx * 0.35 + ox * 0.94, my * 0.35 + oy * 0.94, mz * 0.35 + oz * 0.94);
      P.push(px - mx * depth, py - my * depth, pz - mz * depth);
      N.push(ox, oy, oz);
      ring.set(q, [id, id + 1]);
    }
    for (let e = 0; e < edges.length; e += 2) {
      const u = edges[e];
      const v = edges[e + 1];
      const [u1, u2] = ring.get(u)!;
      const [v1, v2] = ring.get(v)!;
      I.push(u, u1, v1, u, v1, v, u1, u2, v2, u1, v2, v1);
    }
    return new SurfaceMesh(P, N, I);
  }

  static merge(list: SurfaceMesh[]): SurfaceMesh {
    let nv = 0;
    let ni = 0;
    for (const m of list) {
      nv += m.pos.length;
      ni += m.idx.length;
    }
    const pos = new Float32Array(nv);
    const nor = new Float32Array(nv);
    const idx = new Uint32Array(ni);
    let v = 0;
    let i = 0;
    for (const m of list) {
      pos.set(m.pos, v);
      nor.set(m.nor, v);
      for (let q = 0; q < m.idx.length; q++) idx[i + q] = m.idx[q] + v / 3;
      v += m.pos.length;
      i += m.idx.length;
    }
    return new SurfaceMesh(pos, nor, idx);
  }

  /** Planar UVs in metres × scale, so textures keep a real-world size. */
  toGeometry(uv: UvMode = 'side', scale = 1): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new BufferAttribute(this.nor, 3));
    const n = this.vertexCount;
    const t = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const [x, y, z] = [this.pos[i * 3], this.pos[i * 3 + 1], this.pos[i * 3 + 2]];
      t[i * 2] = (uv === 'side' ? z : x) * scale;
      t[i * 2 + 1] = (uv === 'top' ? z : y) * scale;
    }
    g.setAttribute('uv', new BufferAttribute(t, 2));
    g.setIndex(new BufferAttribute(this.idx, 1));
    return g;
  }
}

/** Closed 2-D outline with an exact signed distance; the "scissors" for panels. */
export class Outline {
  private readonly p: Float64Array;
  private readonly box: [number, number, number, number];

  /** `smooth` runs a spline through the points; `round` fillets straight corners. */
  constructor(points: ReadonlyArray<readonly [number, number]>, opts: { smooth?: boolean; round?: number } = {}) {
    const n = points.length;
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = points[(i + n - 1) % n];
      const b = points[i];
      const c = points[(i + 1) % n];
      if (opts.smooth) {
        const d = points[(i + 2) % n];
        for (let s = 0; s < 8; s++) {
          const t = s / 8;
          for (let q = 0; q < 2; q++) {
            const [p0, p1, p2, p3] = [a[q], b[q], c[q], d[q]];
            out.push(p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0))));
          }
        }
      } else if (opts.round) {
        const la = Math.hypot(a[0] - b[0], a[1] - b[1]);
        const lc = Math.hypot(c[0] - b[0], c[1] - b[1]);
        const ra = Math.min(opts.round, la * 0.45) / la;
        const rc = Math.min(opts.round, lc * 0.45) / lc;
        for (let s = 0; s <= 5; s++) {
          const t = s / 5;
          for (let q = 0; q < 2; q++) {
            const u = b[q] + (a[q] - b[q]) * ra;
            const w = b[q] + (c[q] - b[q]) * rc;
            out.push(u * (1 - t) * (1 - t) + 2 * b[q] * t * (1 - t) + w * t * t);
          }
        }
      } else out.push(b[0], b[1]);
    }
    this.p = Float64Array.from(out);
    const us = out.filter((_, i) => i % 2 === 0);
    const vs = out.filter((_, i) => i % 2 === 1);
    this.box = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
  }

  sd(u: number, v: number): number {
    const b = this.box;
    const dx = Math.max(b[0] - u, 0, u - b[1]);
    const dy = Math.max(b[2] - v, 0, v - b[3]);
    if (dx > 0.1 || dy > 0.1) return Math.hypot(dx, dy);
    const p = this.p;
    const n = p.length;
    let d = Infinity;
    let s = 1;
    for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
      const ex = p[j] - p[i];
      const ey = p[j + 1] - p[i + 1];
      const wx = u - p[i];
      const wy = v - p[i + 1];
      const t = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey + 1e-12));
      const bx = wx - ex * t;
      const by = wy - ey * t;
      const q = bx * bx + by * by;
      if (q < d) d = q;
      const c1 = v >= p[i + 1];
      const c2 = v < p[j + 1];
      const c3 = ex * wy > ey * wx;
      if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) s = -s;
    }
    return s * Math.sqrt(d);
  }
}
