import {
  CanvasTexture,
  Color,
  CustomBlending,
  DoubleSide,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  OneFactor,
  OneMinusSrcAlphaFactor,
  RepeatWrapping,
  SRGBColorSpace,
  Vector2,
  type Texture,
} from 'three';
import { rng } from '../../core/math';

export interface PaintSpec {
  id: string;
  name: string;
  color: string;
  /** 0 = solid colour, 1 = metallic base coat under the clearcoat. */
  metallic: number;
}

export function canvasTexture(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void, srgb = true): CanvasTexture {
  const el = document.createElement('canvas');
  el.width = w;
  el.height = h;
  draw(el.getContext('2d')!);
  const t = new CanvasTexture(el);
  if (srgb) t.colorSpace = SRGBColorSpace;
  t.wrapS = t.wrapT = RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

/** Tangent-space normal map from a height function sampled on a wrapping grid. */
export function normalTexture(size: number, strength: number, height: (x: number, y: number) => number): CanvasTexture {
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) h[y * size + x] = height(x, y);
  return canvasTexture(
    size,
    size,
    (c) => {
      const img = c.createImageData(size, size);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const dx = (h[y * size + ((x + 1) % size)] - h[y * size + ((x + size - 1) % size)]) * strength;
          const dy = (h[((y + 1) % size) * size + x] - h[((y + size - 1) % size) * size + x]) * strength;
          const l = Math.sqrt(dx * dx + dy * dy + 1);
          const i = (y * size + x) * 4;
          img.data[i] = (-dx / l) * 127 + 128;
          img.data[i + 1] = (dy / l) * 127 + 128;
          img.data[i + 2] = (1 / l) * 127 + 128;
          img.data[i + 3] = 255;
        }
      }
      c.putImageData(img, 0, 0);
    },
    false,
  );
}

/**
 * Two-layer automotive paint: pigmented (optionally metallic) base plus a
 * glossy clearcoat. Metallic flake is a sparkle in the base-layer roughness,
 * evaluated in object space so it needs no UVs and also works on a GLB body.
 */
export function createPaint(spec: PaintSpec): MeshPhysicalMaterial {
  const m = new MeshPhysicalMaterial({ clearcoat: 1, clearcoatRoughness: 0.035, envMapIntensity: 1.05 });
  m.name = 'car_paint';
  const flake = { value: 0 };
  m.userData.flake = flake;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uFlake = flake;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vObj;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObj = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vObj; uniform float uFlake;
        float flakeHash(vec3 p){ p = fract(p * vec3(.1031,.1030,.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        { float fade = uFlake * clamp(1.0 - length(vViewPosition) / 3.4, 0.0, 1.0);
          float f = flakeHash(floor(vObj * 1400.0));
          roughnessFactor = clamp(roughnessFactor + (f - 0.5) * 0.3 * fade, 0.05, 1.0);
          diffuseColor.rgb *= 1.0 + (f - 0.5) * 0.2 * fade; }`,
      );
  };
  applyPaint(m, spec);
  return m;
}

export function applyPaint(m: MeshPhysicalMaterial, spec: PaintSpec): void {
  m.color.set(spec.color);
  m.metalness = spec.metallic * 0.62;
  m.roughness = spec.metallic ? 0.36 : 0.48;
  (m.userData.flake as { value: number }).value = spec.metallic;
}

/**
 * Car glass. Blending is ONE / ONE_MINUS_SRC_ALPHA, so reflections are added at
 * full strength while the opacity only tints what is behind the pane.
 */
export function createGlass(tint: number, color = '#06090a'): MeshPhysicalMaterial {
  const m = new MeshPhysicalMaterial({
    color,
    roughness: 0.02,
    metalness: 0,
    ior: 1.52,
    transparent: true,
    opacity: tint,
    envMapIntensity: 1.25,
    side: DoubleSide,
    depthWrite: false,
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
  });
  m.name = 'car_glass';
  return m;
}

const std = (name: string, o: ConstructorParameters<typeof MeshStandardMaterial>[0]): MeshStandardMaterial => {
  const m = new MeshStandardMaterial(o);
  m.name = name;
  return m;
};

function speckle(size: number, seed: number, soft: number): Float32Array {
  const r = rng(seed);
  let a = new Float32Array(size * size).map(() => r());
  for (let p = 0; p < soft; p++) {
    const b = new Float32Array(size * size);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const q = (i: number, j: number) => a[((y + j + size) % size) * size + ((x + i + size) % size)];
        b[y * size + x] = (q(0, 0) * 2 + q(1, 0) + q(-1, 0) + q(0, 1) + q(0, -1)) / 6;
      }
    a = b;
  }
  return a;
}

/** Every non-paint material the car uses, created once per vehicle. */
export function createCarMaterials() {
  const grain = speckle(128, 11, 2);
  const plasticNormal = normalTexture(128, 2.6, (x, y) => grain[y * 128 + x]);
  const fabricNormal = normalTexture(128, 1.4, (x, y) => Math.sin(x * 0.785) * Math.sin(y * 0.785) * 0.5 + grain[y * 128 + x] * 0.6);
  const prism = normalTexture(64, 5, (x, y) => Math.abs((x % 16) - 8) / 8 + Math.abs((y % 16) - 8) / 8);
  const ribs = normalTexture(64, 3, (x) => Math.abs((x % 16) - 8) / 8);
  const meshTex = canvasTexture(64, 64, (c) => {
    c.fillStyle = '#000';
    c.fillRect(0, 0, 64, 64);
    c.strokeStyle = '#fff';
    c.lineWidth = 7;
    for (const [x, y] of [[0, 0], [64, 0], [32, 32], [0, 64], [64, 64]]) {
      c.beginPath();
      c.moveTo(x, y - 20);
      c.lineTo(x + 30, y);
      c.lineTo(x, y + 20);
      c.lineTo(x - 30, y);
      c.closePath();
      c.stroke();
    }
  });
  const lens = (name: string, color: string, op: number) => {
    const m = new MeshPhysicalMaterial({
      color,
      roughness: 0.16,
      clearcoat: 1,
      clearcoatRoughness: 0.02,
      normalMap: prism,
      normalScale: new Vector2(0.55, 0.55),
      emissive: new Color(color),
      emissiveIntensity: 0,
      transparent: op < 1,
      opacity: op,
    });
    m.name = name;
    return m;
  };
  return {
    glass: createGlass(0.42),
    lampGlass: createGlass(0.05, '#0a0c0d'),
    trim: std('trim_black', { color: '#0b0b0c', roughness: 0.42, metalness: 0.0 }),
    rubber: std('rubber', { color: '#0a0a0b', roughness: 0.85 }),
    under: std('underbody', { color: '#0c0c0d', roughness: 0.95, side: DoubleSide }),
    plastic: std('plastic', { color: '#1b1c1e', roughness: 0.74, normalMap: plasticNormal, normalScale: new Vector2(0.22, 0.22), envMapIntensity: 0.35 }),
    plasticLight: std('plastic_light', { color: '#8f8b82', roughness: 0.86, normalMap: plasticNormal, normalScale: new Vector2(0.14, 0.14), envMapIntensity: 0.3, side: DoubleSide }),
    fabric: std('fabric', { color: '#4a4b50', roughness: 0.97, normalMap: fabricNormal, normalScale: new Vector2(0.45, 0.45), envMapIntensity: 0.3 }),
    carpet: std('carpet', { color: '#1a1a1c', roughness: 1, envMapIntensity: 0.25, side: DoubleSide }),
    chrome: std('chrome', { color: '#dfe2e4', roughness: 0.1, metalness: 1, envMapIntensity: 1.1 }),
    reflector: std('reflector', { color: '#5d6267', roughness: 0.3, metalness: 1, normalMap: ribs, normalScale: new Vector2(0.45, 0.45), envMapIntensity: 0.75, side: DoubleSide }),
    alloy: std('alloy', { color: '#a9adb2', roughness: 0.3, metalness: 0.92, envMapIntensity: 1.1 }),
    disc: std('brake_disc', { color: '#6d6f72', roughness: 0.38, metalness: 0.95 }),
    grille: std('grille', { color: '#2b2d2f', roughness: 0.5, metalness: 0.35, bumpMap: meshTex, bumpScale: 3, map: meshTex }),
    redLens: lens('lens_red', '#8d0505', 0.97),
    amberLens: lens('lens_amber', '#d46a10', 0.94),
    clearLens: lens('lens_clear', '#c9cdd0', 0.9),
    bulb: std('bulb_head', { color: '#e8eef2', roughness: 0.15, emissive: new Color('#fff1d8'), emissiveIntensity: 0 }),
    amberBulb: std('bulb_amber', { color: '#d98a2a', roughness: 0.25, emissive: new Color('#ff8a12'), emissiveIntensity: 0 }),
  };
}

export type CarMaterials = ReturnType<typeof createCarMaterials>;

export function plateTexture(text: string): Texture {
  return canvasTexture(512, 160, (c) => {
    c.fillStyle = '#f4f4ef';
    c.fillRect(0, 0, 512, 160);
    c.strokeStyle = '#16181a';
    c.lineWidth = 6;
    c.beginPath();
    c.roundRect(7, 7, 498, 146, 16);
    c.stroke();
    c.fillStyle = '#14171a';
    c.font = '800 112px "Overpass Variable", "DIN Alternate", Arial Narrow, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, 256, 88);
  });
}
