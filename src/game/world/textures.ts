import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RedFormat, RepeatWrapping, SRGBColorSpace, TextureLoader, type Texture } from 'three';
import asphaltUrl from '../../assets/textures/asphalt.webp';
import facadeUrl from '../../assets/textures/facade.webp';
import grassUrl from '../../assets/textures/grass.webp';
import gravelUrl from '../../assets/textures/gravel.webp';
import leavesUrl from '../../assets/textures/leaves.webp';
import spruceUrl from '../../assets/textures/spruce.webp';
import treelineUrl from '../../assets/textures/treeline.webp';
import tuftsUrl from '../../assets/textures/tufts.webp';
import { fbm2, rng } from '../core/math';
import { normalTexture } from '../vehicle/body/materials';

export interface WorldTextures {
  asphalt: Texture;
  asphaltNormal: Texture;
  grass: Texture;
  gravel: Texture;
  leaves: Texture;
  spruce: Texture;
  tufts: Texture;
  treeline: Texture;
  facade: Texture;
  /** Tileable single-channel noise used by several shaders. */
  noise: Texture;
  waterNormal: Texture;
}

/** Bump-to-normal from the photo's own luminance: stones up, binder down. */
function normalFromPhoto(tex: Texture, size: number, strength: number): Texture {
  const el = document.createElement('canvas');
  el.width = el.height = size;
  const c = el.getContext('2d', { willReadFrequently: true })!;
  c.drawImage(tex.image as CanvasImageSource, 0, 0, size, size);
  const d = c.getImageData(0, 0, size, size).data;
  return normalTexture(size, strength, (x, y) => {
    const i = (y * size + x) * 4;
    return (d[i] * 0.3 + d[i + 1] * 0.6 + d[i + 2] * 0.1) / 255;
  });
}

export async function loadWorldTextures(anisotropy: number): Promise<WorldTextures> {
  const loader = new TextureLoader();
  const get = async (url: string, repeat: boolean): Promise<Texture> => {
    const t = await loader.loadAsync(url);
    t.colorSpace = SRGBColorSpace;
    t.anisotropy = anisotropy;
    if (repeat) t.wrapS = t.wrapT = RepeatWrapping;
    return t;
  };
  const [asphalt, grass, gravel, leaves, spruce, tufts, treeline, facade] = await Promise.all([
    get(asphaltUrl, true),
    get(grassUrl, true),
    get(gravelUrl, true),
    get(leavesUrl, false),
    get(spruceUrl, false),
    get(tuftsUrl, false),
    get(treelineUrl, false),
    get(facadeUrl, false),
  ]);
  const asphaltNormal = normalFromPhoto(asphalt, 512, 3.2);
  asphaltNormal.anisotropy = anisotropy;

  const r = rng(77);
  const noise = new DataTexture(new Uint8Array(256 * 256).map(() => r() * 255), 256, 256, RedFormat);
  noise.wrapS = noise.wrapT = RepeatWrapping;
  noise.magFilter = LinearFilter;
  noise.minFilter = LinearMipmapLinearFilter;
  noise.generateMipmaps = true;
  noise.needsUpdate = true;

  // Wrapping wave field for the lake.
  const N = 128;
  const waterNormal = normalTexture(N, 5, (x, y) => {
    const u = x / N;
    const v = y / N;
    const a = fbm2(u * 6, v * 6, 4);
    const b = fbm2((u - 1) * 6, v * 6, 4);
    const c = fbm2(u * 6, (v - 1) * 6, 4);
    const d = fbm2((u - 1) * 6, (v - 1) * 6, 4);
    return a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;
  });
  return { asphalt, asphaltNormal, grass, gravel, leaves, spruce, tufts, treeline, facade, noise, waterNormal };
}
