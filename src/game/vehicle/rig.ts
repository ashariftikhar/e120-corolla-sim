import type { BufferGeometry, Group, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, Object3D, Vector3 } from 'three';

export type WheelId = 'FL' | 'FR' | 'RL' | 'RR';
export type DoorId = 'FL' | 'FR' | 'RL' | 'RR' | 'BOOT';

export const WHEEL_IDS: readonly WheelId[] = ['FL', 'FR', 'RL', 'RR'];

export interface WheelRig {
  /** Moves with the suspension and steers. Origin at the wheel centre. */
  hub: Object3D;
  /** Child of hub; rotates about local X. */
  spin: Object3D;
}

export interface DoorRig {
  id: DoorId;
  label: string;
  /** Rotates about `axis`; origin must sit on the hinge line. */
  pivot: Object3D;
  axis: Vector3;
  /** Signed fully-open angle in radians. */
  openAngle: number;
  /** Closed-edge position in car space: where the latch clicks (spatial audio). */
  latch: Vector3;
}

export interface LampSet {
  head: MeshStandardMaterial[];
  /** Combined tail + stop lamps. */
  tail: MeshStandardMaterial[];
  reverse: MeshStandardMaterial[];
  left: MeshStandardMaterial[];
  right: MeshStandardMaterial[];
}

/**
 * The contract between visuals and simulation. The simulation only ever talks to
 * this interface, so the procedural car and a hand-modelled .glb are
 * interchangeable (see CorollaModel.ts for the node-name mapping).
 *
 * Space: metres, +Z forward, +Y up, +X = car's left, origin on the ground
 * centred between the axles.
 */
export interface CarRig {
  source: 'procedural' | 'gltf';
  root: Group;
  wheels: Record<WheelId, WheelRig>;
  doors: DoorRig[];
  /** Rotates about local Z; positive = steering left. */
  steeringWheel: Object3D | null;
  speedNeedle: Object3D | null;
  rpmNeedle: Object3D | null;
  handbrakeLever: Object3D | null;
  selector: Object3D | null;
  throttlePedal: Object3D | null;
  brakePedal: Object3D | null;
  wipers: Object3D[];
  /** Small cabin parts, hidden when the camera cannot make them out. */
  cabinDetail: Object3D | null;
  /** Windscreen surface in car space, for raindrops. */
  windscreen: BufferGeometry | null;
  paint: MeshPhysicalMaterial[];
  lamps: LampSet;
  /** Meshes that crumple on impact. */
  deformable: Mesh[];
  /** Driver's eye point for the cockpit camera. */
  eye: Vector3;
}

/** Gauge sweep shared by the 3-D cluster texture and the needle animation. */
export const GAUGE = { sweep: (260 * Math.PI) / 180, maxKmh: 220, maxRpm: 8000 } as const;
