import { Group, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, Object3D, Vector3, type Material, type WebGLRenderer } from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { ASSETS } from '../assets';
import { DEG } from '../core/math';
import { buildCorolla } from './body/CorollaBuilder';
import { createGlass, createPaint, type PaintSpec } from './body/materials';
import type { CarRig, DoorId, DoorRig, WheelId, WheelRig } from './rig';

/**
 * Node names accepted in a .glb, case-insensitive. Add your own patterns here if
 * your model uses a different convention; nothing else needs to change.
 */
const CORNER: Record<WheelId, string> = {
  FL: '(fl|lf|front[_ .-]?left|left[_ .-]?front)',
  FR: '(fr|rf|front[_ .-]?right|right[_ .-]?front)',
  RL: '(rl|lr|bl|(rear|back)[_ .-]?left|left[_ .-]?(rear|back))',
  RR: '(rr|br|(rear|back)[_ .-]?right|right[_ .-]?(rear|back))',
};
const part = (name: string, id: WheelId) => new RegExp(`^${name}[_ .-]?${CORNER[id]}|^${CORNER[id]}[_ .-]?${name}`, 'i');

const NODE_ALIASES = {
  boot: /^(boot|trunk|tailgate|boot_lid|trunk_lid)/i,
  steeringWheel: /^steering[_ .-]?wheel/i,
  speedNeedle: /^needle[_ .-]?(speed|kmh|speedo)/i,
  rpmNeedle: /^needle[_ .-]?(rpm|tach|rev)/i,
  handbrake: /^(hand|parking)[_ .-]?brake/i,
  selector: /^(gear[_ .-]?(selector|lever|stick)|shifter)/i,
  eye: /^(driver[_ .-]?eye|camera[_ .-]?driver)/i,
};

const MATERIAL_ALIASES = {
  paint: /paint|carpaint|body[_ .-]?colou?r|exterior[_ .-]?body/i,
  glass: /glass|window|windscreen|windshield/i,
  head: /head[_ .-]?(light|lamp)|low[_ .-]?beam|high[_ .-]?beam/i,
  tail: /tail[_ .-]?(light|lamp)|brake[_ .-]?(light|lamp)|stop[_ .-]?lamp/i,
  reverse: /revers/i,
  left: /(indicator|turn|blinker).*(l|left)$/i,
  right: /(indicator|turn|blinker).*(r|right)$/i,
};

/** Used only when a door's origin was left at the scene centre instead of the hinge. */
const DEFAULT_HINGE: Record<DoorId, [number, number, number]> = {
  FL: [0.765, 0.6, 0.79],
  FR: [-0.765, 0.6, 0.79],
  RL: [0.765, 0.6, -0.288],
  RR: [-0.765, 0.6, -0.288],
  BOOT: [0, 1.062, -1.6],
};
const LABEL: Record<DoorId, string> = { FL: 'Front left door', FR: 'Front right door', RL: 'Rear left door', RR: 'Rear right door', BOOT: 'Boot lid' };

/**
 * Downloads the model with progress. Returns null for "no such file", including
 * hosts that answer every URL with an HTML page, by checking the glTF magic number.
 */
async function fetchModel(url: string, onProgress: (f: number) => void): Promise<ArrayBuffer | null> {
  const res = await fetch(url).catch(() => null);
  if (!res?.ok || !res.body) return null;
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size === 0 && String.fromCharCode(...value.subarray(0, 4)) !== 'glTF') {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
    size += value.length;
    if (total) onProgress(size / total);
  }
  const out = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out.buffer;
}

function createLoader(renderer: WebGLRenderer): { loader: GLTFLoader; dispose: () => void } {
  const draco = new DRACOLoader().setDecoderPath(ASSETS.vehicle.dracoPath);
  const ktx2 = new KTX2Loader().setTranscoderPath(ASSETS.vehicle.ktx2Path).detectSupport(renderer);
  const loader = new GLTFLoader().setDRACOLoader(draco).setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
  return {
    loader,
    dispose: () => {
      draco.dispose();
      ktx2.dispose();
    },
  };
}

/** Maps a loaded scene onto the CarRig contract. Throws if the wheels are missing. */
function bindGltf(gltf: GLTF, paintSpec: PaintSpec): CarRig {
  const root = new Group();
  root.name = 'corolla_e120';
  const model = gltf.scene;
  model.scale.multiplyScalar(ASSETS.vehicle.scale);
  model.rotation.y += ASSETS.vehicle.rotationY;
  root.add(model);
  root.updateMatrixWorld(true);

  const find = (re: RegExp): Object3D | null => {
    let hit: Object3D | null = null;
    model.traverse((o) => {
      if (!hit && re.test(o.name)) hit = o;
    });
    return hit;
  };
  /** Re-parents a node under a fresh pivot without moving it. */
  const pivotAt = (node: Object3D, at?: Vector3): Group => {
    const g = new Group();
    g.position.copy(at ?? node.getWorldPosition(new Vector3()));
    root.add(g);
    g.updateMatrixWorld(true);
    return g;
  };

  // Materials -------------------------------------------------------------------
  const paint: MeshPhysicalMaterial[] = [];
  const lamps: CarRig['lamps'] = { head: [], tail: [], reverse: [], left: [], right: [] };
  const swapped = new Map<Material, Material>();
  const deformable: Mesh[] = [];
  const convert = (m: Material): Material => {
    const known = swapped.get(m);
    if (known) return known;
    let next = m;
    const src = m as MeshStandardMaterial;
    if (MATERIAL_ALIASES.paint.test(m.name)) {
      const p = createPaint(paintSpec);
      // Keep authored detail maps; colour comes from the paint selector.
      p.normalMap = src.normalMap ?? null;
      p.aoMap = src.aoMap ?? null;
      p.name = m.name;
      paint.push(p);
      next = p;
    } else if (MATERIAL_ALIASES.glass.test(m.name)) next = createGlass(0.42);
    else {
      for (const key of ['head', 'tail', 'reverse', 'left', 'right'] as const) {
        if (!MATERIAL_ALIASES[key].test(m.name)) continue;
        if (src.emissive && src.emissive.getHex() === 0) src.emissive.copy(src.color);
        lamps[key].push(src);
        break;
      }
    }
    swapped.set(m, next);
    return next;
  };
  model.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    o.material = Array.isArray(o.material) ? o.material.map(convert) : convert(o.material);
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    o.castShadow = !mats.every((m) => m.transparent);
    o.receiveShadow = true;
    if (mats.some((m) => paint.includes(m as MeshPhysicalMaterial))) deformable.push(o);
  });

  // Wheels ------------------------------------------------------------------------
  const wheels = {} as Record<WheelId, WheelRig>;
  for (const id of ['FL', 'FR', 'RL', 'RR'] as const) {
    const node = find(part('(wheel|tyre|tire)', id));
    if (!node) throw new Error(`model has no node matching wheel_${id}`);
    const hub = pivotAt(node);
    const spin = new Group();
    hub.add(spin);
    spin.updateMatrixWorld(true);
    spin.attach(node);
    // Brake calipers named caliper_XX steer with the hub but do not spin.
    const caliper = find(part('(caliper|brake)', id));
    if (caliper) hub.attach(caliper);
    wheels[id] = { hub, spin };
  }

  // Doors -------------------------------------------------------------------------
  const doors: DoorRig[] = [];
  for (const id of ['FL', 'FR', 'RL', 'RR', 'BOOT'] as const) {
    const node = id === 'BOOT' ? find(NODE_ALIASES.boot) : find(part('door', id));
    if (!node) continue;
    const at = node.getWorldPosition(new Vector3());
    const hinge = at.length() < 0.05 ? new Vector3(...DEFAULT_HINGE[id]) : at;
    const pivot = pivotAt(node, hinge);
    pivot.attach(node);
    const sign = id[1] === 'L' ? 1 : -1;
    doors.push({
      id,
      label: LABEL[id],
      pivot,
      axis: id === 'BOOT' ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0),
      openAngle: id === 'BOOT' ? 66 * DEG : -sign * (id[0] === 'F' ? 63 : 60) * DEG,
      latch: id === 'BOOT' ? new Vector3(0, 0.75, -2.15) : new Vector3(sign * 0.82, 0.82, id[0] === 'F' ? -0.24 : -1.15),
    });
  }

  // Parts that rotate about their own local Z keep their authored tilt in a holder.
  const spinner = (re: RegExp): Object3D | null => {
    const node = find(re);
    if (!node?.parent) return null;
    const holder = new Group();
    holder.position.copy(node.position);
    holder.quaternion.copy(node.quaternion);
    node.parent.add(holder);
    const inner = new Group();
    holder.add(inner);
    inner.add(node);
    node.position.set(0, 0, 0);
    node.quaternion.identity();
    return inner;
  };
  const eye = find(NODE_ALIASES.eye)?.getWorldPosition(new Vector3()) ?? new Vector3(0.365, 1.165, -0.12);

  return {
    source: 'gltf',
    root,
    wheels,
    doors,
    steeringWheel: spinner(NODE_ALIASES.steeringWheel),
    speedNeedle: spinner(NODE_ALIASES.speedNeedle),
    rpmNeedle: spinner(NODE_ALIASES.rpmNeedle),
    handbrakeLever: find(NODE_ALIASES.handbrake),
    selector: find(NODE_ALIASES.selector),
    throttlePedal: null,
    brakePedal: null,
    wipers: [],
    cabinDetail: null,
    windscreen: null,
    paint,
    lamps,
    deformable,
    eye,
  };
}

/** Loads the .glb from the manifest, or builds the procedural E120 if there is none. */
export async function loadCorolla(renderer: WebGLRenderer, paint: PaintSpec, detail: number, onProgress: (f: number) => void): Promise<CarRig> {
  const { url, enabled } = ASSETS.vehicle;
  if (enabled) {
    const data = await fetchModel(url, onProgress);
    if (data) {
      const { loader, dispose } = createLoader(renderer);
      try {
        return bindGltf(await loader.parseAsync(data, url.slice(0, url.lastIndexOf('/') + 1)), paint);
      } catch (e) {
        console.warn(`[assets] ${url} could not be used (${(e as Error).message}); falling back to the procedural car.`);
      } finally {
        dispose();
      }
    } else console.info(`[assets] No model at ${url}; building the procedural E120.`);
  }
  return buildCorolla(createPaint(paint), detail);
}
