import { Matrix4, Vector3, type BufferAttribute, type Mesh } from 'three';
import { clamp, noise2 } from '../core/math';

/**
 * Soft-body style bodywork: an impact pushes nearby vertices along the hit
 * direction with a smooth, slightly crumpled falloff. Normals are re-derived from
 * the same displacement field, so dents shade correctly on any mesh, including a
 * hand-made .glb, without touching its topology.
 */
export class DamageModel {
  private readonly base = new Map<Mesh, { pos: Float32Array; nor: Float32Array }>();
  private cooldown = 0;

  constructor(private readonly meshes: Mesh[]) {}

  update(dt: number): void {
    this.cooldown = Math.max(0, this.cooldown - dt);
  }

  /** @param point world hit point, @param push world direction the panel is pushed */
  hit(point: Vector3, push: Vector3, speed: number): void {
    if (speed < 2.2 || this.cooldown > 0) return;
    this.cooldown = 0.12;
    const radius = clamp(0.32 + speed * 0.035, 0.35, 0.85);
    const depth = clamp((speed - 1.6) * 0.0105, 0.008, 0.13);
    const inv = new Matrix4();
    const c = new Vector3();
    const dir = new Vector3();
    const e = 0.012;

    for (const mesh of this.meshes) {
      mesh.updateWorldMatrix(true, false);
      inv.copy(mesh.matrixWorld).invert();
      c.copy(point).applyMatrix4(inv);
      dir.copy(push).transformDirection(inv);
      const pos = mesh.geometry.getAttribute('position') as BufferAttribute;
      const nor = mesh.geometry.getAttribute('normal') as BufferAttribute;
      const P = pos.array as Float32Array;
      const N = nor.array as Float32Array;
      let saved = this.base.get(mesh);
      let touched = false;

      // Scalar push at a point: smooth bump with creases.
      const field = (x: number, y: number, z: number): number => {
        const q = ((x - c.x) ** 2 + (y - c.y) ** 2 + (z - c.z) ** 2) / (radius * radius);
        if (q >= 1) return 0;
        const k = (1 - q) * (1 - q);
        return depth * k * (0.72 + 0.55 * noise2(x * 11 + z * 5, y * 11 - z * 7));
      };
      for (let i = 0; i < pos.count; i++) {
        const j = i * 3;
        const [x, y, z] = [P[j], P[j + 1], P[j + 2]];
        const d = field(x, y, z);
        if (d <= 0) continue;
        if (!saved) {
          saved = { pos: P.slice(), nor: N.slice() };
          this.base.set(mesh, saved);
        }
        touched = true;
        // Never crush a panel more than 20 cm from where it left the factory.
        const moved = Math.hypot(x - saved.pos[j], y - saved.pos[j + 1], z - saved.pos[j + 2]);
        const k = d * clamp(1 - moved / 0.2);
        // Tangents through the deformation give the new normal.
        const [nx, ny, nz] = [N[j], N[j + 1], N[j + 2]];
        const ax = Math.abs(ny) < 0.9 ? 0 : 1;
        const ay = 1 - ax;
        let tx = ay * nz;
        let ty = -ax * nz;
        let tz = ax * ny - ay * nx;
        const tl = Math.hypot(tx, ty, tz) || 1;
        tx /= tl;
        ty /= tl;
        tz /= tl;
        const bx = ny * tz - nz * ty;
        const by = nz * tx - nx * tz;
        const bz = nx * ty - ny * tx;
        const gt = (field(x + tx * e, y + ty * e, z + tz * e) - d) / e;
        const gb = (field(x + bx * e, y + by * e, z + bz * e) - d) / e;
        const ux = tx + dir.x * gt;
        const uy = ty + dir.y * gt;
        const uz = tz + dir.z * gt;
        const wx = bx + dir.x * gb;
        const wy = by + dir.y * gb;
        const wz = bz + dir.z * gb;
        const mx = uy * wz - uz * wy;
        const my = uz * wx - ux * wz;
        const mz = ux * wy - uy * wx;
        const ml = Math.hypot(mx, my, mz) || 1;
        N[j] = mx / ml;
        N[j + 1] = my / ml;
        N[j + 2] = mz / ml;
        P[j] = x + dir.x * k;
        P[j + 1] = y + dir.y * k;
        P[j + 2] = z + dir.z * k;
      }
      if (touched) {
        pos.needsUpdate = true;
        nor.needsUpdate = true;
      }
    }
  }

  repair(): void {
    for (const [mesh, s] of this.base) {
      const pos = mesh.geometry.getAttribute('position') as BufferAttribute;
      const nor = mesh.geometry.getAttribute('normal') as BufferAttribute;
      (pos.array as Float32Array).set(s.pos);
      (nor.array as Float32Array).set(s.nor);
      pos.needsUpdate = nor.needsUpdate = true;
    }
    this.base.clear();
  }
}
