import { N8AOPostPass } from 'n8ao';
import {
  BloomEffect,
  BrightnessContrastEffect,
  EffectComposer,
  EffectPass,
  HueSaturationEffect,
  RenderPass,
  SMAAEffect,
  SMAAPreset,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
} from 'postprocessing';
import { ACESFilmicToneMapping, HalfFloatType, NoToneMapping, PCFSoftShadowMap, ShaderChunk, WebGLRenderer, type PerspectiveCamera, type Scene } from 'three';
import { QUALITY, type QualityId } from '../config';

/**
 * Two global shader tweaks, applied before any material compiles:
 *  1. Fog brightens towards the sun, so haze matches the sky behind it.
 *  2. Sun shadows fade out at the border of the shadow map instead of ending in a
 *     hard line across the road.
 */
let patched = false;
function patchShaderChunks(): void {
  if (patched) return;
  patched = true;
  ShaderChunk.fog_fragment = ShaderChunk.fog_fragment.replace(
    'gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );',
    /* glsl */ `
    vec3 airColor = fogColor;
    #if defined( STANDARD ) && NUM_DIR_LIGHTS > 0
      float towardSun = max( dot( normalize( - vViewPosition ), directionalLights[ 0 ].direction ), 0.0 );
      airColor += directionalLights[ 0 ].color * ( 0.012 * pow( towardSun, 3.0 ) + 0.05 * pow( towardSun, 24.0 ) );
    #endif
    gl_FragColor.rgb = mix( gl_FragColor.rgb, airColor, fogFactor );`,
  );
  ShaderChunk.shadowmap_pars_fragment = ShaderChunk.shadowmap_pars_fragment.replace(
    'return mix( 1.0, shadow, shadowIntensity );',
    /* glsl */ `
    vec2 rim = min( shadowCoord.xy, 1.0 - shadowCoord.xy );
    return mix( 1.0, shadow, shadowIntensity * smoothstep( 0.0, 0.07, min( rim.x, rim.y ) ) );`,
  );
}

/** Owns the WebGL renderer, the post chain and dynamic resolution. */
export class RenderPipeline {
  readonly renderer: WebGLRenderer;
  private composer: EffectComposer | null = null;
  private bloom: BloomEffect | null = null;
  private vignette: VignetteEffect | null = null;
  private scene: Scene | null = null;
  private camera: PerspectiveCamera | null = null;
  private width = 1;
  private height = 1;
  /** Multiplies the pixel ratio; lowered automatically when frames run long. */
  private scale = 1;
  private slow = 0;
  private fast = 0;

  constructor(
    canvas: HTMLCanvasElement,
    readonly quality: QualityId,
  ) {
    patchShaderChunks();
    const q = QUALITY[quality];
    // Post-processed tiers antialias with SMAA; the direct path uses MSAA.
    this.renderer = new WebGLRenderer({ canvas, antialias: !q.smaa, powerPreference: 'high-performance', stencil: false, depth: true });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFSoftShadowMap;
    this.renderer.info.autoReset = false;
  }

  attach(scene: Scene, camera: PerspectiveCamera): void {
    this.scene = scene;
    this.camera = camera;
    const q = QUALITY[this.quality];
    if (!q.bloom && !q.ssao) {
      // No grading pass on this tier, so use the curve with contrast built in.
      this.renderer.toneMapping = ACESFilmicToneMapping;
      return;
    }
    // HDR all the way: tone mapping happens once, at the end of the chain.
    this.renderer.toneMapping = NoToneMapping;
    const composer = new EffectComposer(this.renderer, { frameBufferType: HalfFloatType, multisampling: 0 });
    composer.addPass(new RenderPass(scene, camera));
    if (q.ssao) {
      // Screen-space ambient occlusion: contact shadows under the car, in the
      // wheel arches and between grass and road. Half resolution keeps it cheap.
      const ao = new N8AOPostPass(scene, camera, this.width, this.height);
      ao.configuration.aoRadius = 1.3;
      ao.configuration.distanceFalloff = 0.9;
      ao.configuration.intensity = 2.6;
      ao.configuration.halfRes = true;
      ao.setQualityMode('Medium');
      composer.addPass(ao);
    }
    // Bloom threshold sits above sunlit paint so only lamps, sun glints and the sky glow.
    this.bloom = new BloomEffect({ luminanceThreshold: 1.6, luminanceSmoothing: 0.5, intensity: 0.55, mipmapBlur: true, radius: 0.72 });
    this.vignette = new VignetteEffect({ offset: 0.32, darkness: 0.42 });
    const tone = new ToneMappingEffect({ mode: ToneMappingMode.AGX });
    // AgX is neutral by design; a touch of contrast and colour gives it a film look.
    const look = [new BrightnessContrastEffect({ contrast: 0.11, brightness: -0.012 }), new HueSaturationEffect({ saturation: 0.2 })];
    composer.addPass(new EffectPass(camera, this.bloom, tone, ...look, this.vignette));
    if (q.smaa) composer.addPass(new EffectPass(camera, new SMAAEffect({ preset: this.quality === 'high' ? SMAAPreset.HIGH : SMAAPreset.MEDIUM })));
    this.composer = composer;
  }

  /** The bloom threshold follows exposure so a dim headlight glows at night but not at noon. */
  setExposure(exposure: number): void {
    this.renderer.toneMappingExposure = this.composer ? exposure : exposure * 0.6;
    if (this.bloom) this.bloom.luminanceMaterial.threshold = 1.7 / exposure;
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    const ratio = Math.min(window.devicePixelRatio || 1, QUALITY[this.quality].maxPixelRatio) * this.scale;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(this.width, this.height, false);
    this.composer?.setSize(this.width, this.height, false);
    if (this.camera) {
      this.camera.aspect = this.width / this.height;
      this.camera.updateProjectionMatrix();
    }
  }

  /** Lowers resolution on sustained slow frames, restores it when there is headroom. */
  adapt(dt: number): void {
    if (dt > 0.2) return; // tab switch or loading hitch
    this.slow = dt > 0.0235 ? this.slow + dt : Math.max(0, this.slow - dt * 2);
    this.fast = dt < 0.0175 ? this.fast + dt : 0;
    if (this.slow > 1.6 && this.scale > 0.55) {
      this.scale = Math.max(0.55, this.scale - 0.12);
      this.slow = 0;
      this.resize(this.width, this.height);
    } else if (this.fast > 14 && this.scale < 1) {
      this.scale = Math.min(1, this.scale + 0.06);
      this.fast = 0;
      this.resize(this.width, this.height);
    }
  }

  render(dt: number): void {
    if (!this.scene || !this.camera) return;
    this.renderer.info.reset();
    if (this.composer) this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.composer?.dispose();
    this.renderer.dispose();
  }
}
