/**
 * ASSET MANIFEST — the one place to plug in real files.
 *
 * Everything here is optional. If a file is missing the game falls back to its
 * built-in procedural version, so you can replace assets one at a time.
 *
 * ── 1. CAR MODEL ────────────────────────────────────────────────────────────────
 * Drop the file at  public/models/corolla_e120.glb  and reload. No code changes.
 * Preparation in Blender (or similar):
 *   · Units in metres, transforms applied, exported as glTF 2.0 binary (+Y up),
 *     nose pointing along glTF +Z, origin on the ground between the axles.
 *   · Separate objects for each moving part. Names are matched loosely
 *     (see NODE_ALIASES in vehicle/CorollaModel.ts), e.g.
 *       wheel_FL wheel_FR wheel_RL wheel_RR   origin at the wheel centre
 *       door_FL door_FR door_RL door_RR boot  origin on the hinge line
 *       steering_wheel                        origin on the column axis
 *       needle_speed needle_rpm               optional gauges
 *   · Materials matched by name: paint, glass, headlight, taillight, reverse,
 *     indicator_L, indicator_R. Paint is swapped for the clearcoat shader.
 *   · Draco, Meshopt and KTX2 compression are all supported. Aim for
 *     150–400k triangles and 2K textures.
 *
 * ── 2. HDRI SKY ─────────────────────────────────────────────────────────────────
 * The default sky is a procedural HDR panorama re-rendered as time passes and
 * filtered into image-based lighting. To use a photographed panorama instead, put a
 * 2K–4K equirectangular .hdr in public/hdri/ and set `enabled: true`. A photo has a
 * fixed sun, so time of day then stops moving; set `sun` to match it.
 *
 * ── 3. ENGINE & EFFECT RECORDINGS ───────────────────────────────────────────────
 * Engine: seamless mono loops (1–3 s, 44.1/48 kHz, .ogg or .m4a), each recorded at a
 * steady speed, in two sets: foot down (`load`) and foot off (`coast`). The mixer
 * crossfades neighbouring loops and bends their pitch between recordings, so 5–7
 * points from idle to redline are enough. One-shots: trimmed to the transient,
 * mono, peak around -3 dBFS.
 */

const base = import.meta.env.BASE_URL;

export interface EngineLoop {
  rpm: number;
  url: string;
}

export const ASSETS = {
  vehicle: {
    /** Placeholder: probed at start-up, procedural car used when absent. */
    url: `${base}models/corolla_e120.glb`,
    enabled: true,
    /** Applied after loading, for models with a different scale or facing. */
    scale: 1,
    rotationY: 0,
    /** Decoders for compressed files (only fetched when a model needs them). */
    dracoPath: 'https://www.gstatic.com/draco/versioned/decoders/1.5.7/',
    ktx2Path: 'https://cdn.jsdelivr.net/npm/three@0.180.0/examples/jsm/libs/basis/',
  },
  hdri: {
    enabled: false,
    url: `${base}hdri/clear_day_2k.hdr`,
    /** Direction towards the sun in the photo. */
    sun: [0.45, 0.62, 0.64] as [number, number, number],
  },
  audio: {
    enabled: false,
    load: [
      { rpm: 800, url: `${base}audio/engine_load_0800.ogg` },
      { rpm: 1800, url: `${base}audio/engine_load_1800.ogg` },
      { rpm: 3000, url: `${base}audio/engine_load_3000.ogg` },
      { rpm: 4400, url: `${base}audio/engine_load_4400.ogg` },
      { rpm: 6000, url: `${base}audio/engine_load_6000.ogg` },
    ] as EngineLoop[],
    coast: [
      { rpm: 800, url: `${base}audio/engine_coast_0800.ogg` },
      { rpm: 2400, url: `${base}audio/engine_coast_2400.ogg` },
      { rpm: 4400, url: `${base}audio/engine_coast_4400.ogg` },
    ] as EngineLoop[],
    /** Keys match SampleName in audio/synth.ts. */
    samples: {
      doorOpen: `${base}audio/door_open.ogg`,
      doorClose: `${base}audio/door_close.ogg`,
      starter: `${base}audio/starter.ogg`,
      squeal: `${base}audio/tyre_squeal_loop.ogg`,
      crash: `${base}audio/crash.ogg`,
    } as Record<string, string>,
  },
};
