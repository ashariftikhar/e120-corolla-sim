import { Curve1D, clamp, smoothstep, type Points } from '../../core/math';
import type { Field, Vec3 } from './SurfaceMesh';

/**
 * Three-view description of a car body, in metres.
 * Origin: on the ground, centred between the axles. +Z forward, +Y up, +X left.
 */
export interface CarShapeSpec {
  min: Vec3;
  max: Vec3;
  frontAxle: number;
  rearAxle: number;
  wheelRadius: number;
  archRadius: number;
  /** Bonnet / belt / boot height along the centreline, by z. */
  top: Points;
  /** Lateral crown of that surface: height lost per x². */
  crown: Points;
  /** Half width of the body side, by z. */
  side: Points;
  /** How far the side tucks in, by height. */
  barrel: Points;
  /** Vertical shift of the barrel curve, by z (shoulder height). */
  shoulder: Points;
  /** Fillet radius between side and top, by z. */
  edge: Points;
  /** Nose and tail profile by height, and their plan-view sweep by |x|. */
  front: Points;
  frontPlan: Points;
  rear: Points;
  rearPlan: Points;
  bottom: number;
  roof: Points;
  roofCrown: number;
  /** Windscreen and rear glass: z by height, and sweep per x². */
  screen: Points;
  screenPlan: number;
  backlight: Points;
  backPlan: number;
  /** Cabin half width at the belt by z, and its lean-in by height. */
  cabin: Points;
  tumble: Points;
  /** Corolla-specific pressings (bonnet creases, boot lip, plate recess). */
  pressings?: boolean;
}

const rmax = (a: number, b: number, r: number): number => {
  const u = Math.max(a + r, 0);
  const v = Math.max(b + r, 0);
  return Math.min(Math.max(a, b), -r) + Math.sqrt(u * u + v * v);
};
const smin = (a: number, b: number, k: number): number => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
};

/** Builds the implicit surface: rounded intersection of the three views. */
export function carField(s: CarShapeSpec): Field {
  const top = new Curve1D(s.top, 0.12);
  const crown = new Curve1D(s.crown, 0.15);
  const side = new Curve1D(s.side, 0.12);
  const barrel = new Curve1D(s.barrel, 0.035);
  const shoulder = new Curve1D(s.shoulder, 0.25);
  const edge = new Curve1D(s.edge, 0.15);
  const front = new Curve1D(s.front, 0.02);
  const frontPlan = new Curve1D(s.frontPlan, 0.05);
  const rear = new Curve1D(s.rear, 0.012);
  const rearPlan = new Curve1D(s.rearPlan, 0.05);
  const roof = new Curve1D(s.roof, 0.12);
  const screen = new Curve1D(s.screen, 0.03);
  const backlight = new Curve1D(s.backlight, 0.03);
  const cabin = new Curve1D(s.cabin, 0.12);
  const tumble = new Curve1D(s.tumble, 0.03);
  const { frontAxle, rearAxle, wheelRadius, archRadius, bottom, pressings } = s;

  return (x, y, z) => {
    const ax = Math.abs(x);
    const x2 = ax * ax;

    // Lower body -------------------------------------------------------------
    const dz = z > 0 ? z - frontAxle : z - rearAxle;
    const ar = Math.hypot(dz, y - wheelRadius);
    const flare = y > wheelRadius - 0.12 ? smoothstep(archRadius + 0.14, archRadius + 0.005, ar) : 0;
    const ys = y - shoulder.at(z);
    const bs = barrel.slope(ys);
    let w = side.at(z) - barrel.at(ys) + flare * 0.013;
    let h = top.at(z) - crown.at(z) * x2;
    let tail = rear.at(y);
    if (pressings) {
      // Character line through the door handles.
      w -= 0.0045 * smoothstep(-0.028, 0.028, ys - 0.815);
      // V-shaped bonnet creases running from grille corners to A-pillars.
      if (z > 0.9) {
        const xc = 0.615 - 0.3 * clamp((z - 1.0) / 1.05);
        h += 0.011 * (1 - smoothstep(xc - 0.045, xc + 0.045, ax)) * smoothstep(0.95, 1.15, z);
      }
      // Boot-lid lip.
      if (z < -1.7) h += 0.013 * Math.exp(-(((z + 2.09) / 0.055) ** 2)) * smoothstep(0.72, 0.55, ax);
      // Number-plate recess.
      if (z < -1.9) tail += 0.016 * smoothstep(0.29, 0.25, ax) * smoothstep(0.735, 0.765, y) * smoothstep(0.935, 0.905, y);
    }
    const dSide = (ax - w) / Math.sqrt(1 + bs * bs);
    const ts = top.slope(z);
    const dTop = (y - h) / Math.sqrt(1 + ts * ts);
    let tub = rmax(dTop, dSide, edge.at(z));
    if (z > 0) {
      const fs = front.slope(y);
      const fp = frontPlan.slope(ax);
      tub = rmax(tub, (z - front.at(y) + frontPlan.at(ax)) / Math.sqrt(1 + fs * fs + fp * fp), 0.05);
    } else {
      const rs = rear.slope(y);
      const rp = rearPlan.slope(ax);
      tub = rmax(tub, (tail + rearPlan.at(ax) - z) / Math.sqrt(1 + rs * rs + rp * rp), 0.035);
    }
    tub = rmax(tub, bottom - y, 0.05);

    // Cabin --------------------------------------------------------------------
    if (y < 0.8) return tub;
    const us = tumble.slope(y);
    const dCab = (ax - cabin.at(z) + tumble.at(y)) / Math.sqrt(1 + us * us);
    const dRoof = y - roof.at(z) + s.roofCrown * x2;
    let gh = rmax(dRoof, dCab, 0.07);
    const wsS = screen.slope(y);
    const blS = backlight.slope(y);
    const mid = smoothstep(0.52, 0.3, ax);
    gh = rmax(gh, (z - screen.at(y) + s.screenPlan * x2) / Math.sqrt(1 + wsS * wsS), 0.055 + 0.12 * mid);
    gh = rmax(gh, (backlight.at(y) + s.backPlan * x2 - z) / Math.sqrt(1 + blS * blS), 0.06 + 0.16 * mid);
    return smin(tub, gh, 0.014);
  };
}

/**
 * Toyota Corolla E120 sedan (ninth generation, 2000–2007).
 * 4.41 m long, 1.695 m wide, 1.47 m high, 2.60 m wheelbase.
 */
export const COROLLA_E120: CarShapeSpec = {
  min: [-0.96, 0.1, -2.36],
  max: [0.96, 1.56, 2.3],
  frontAxle: 1.3,
  rearAxle: -1.3,
  wheelRadius: 0.3075,
  archRadius: 0.352,
  top: [
    [-2.3, 1.05], [-2.12, 1.066], [-1.85, 1.076], [-1.5, 1.068], [-1.0, 1.035], [-0.4, 1.01],
    [0.3, 0.99], [0.9, 0.984], [1.12, 0.972], [1.4, 0.926], [1.7, 0.862], [1.95, 0.79], [2.1, 0.738], [2.3, 0.66],
  ],
  crown: [[-2.3, 0.07], [-1.4, 0.06], [-0.8, 0.045], [0.7, 0.045], [1.1, 0.06], [1.6, 0.055], [2.3, 0.05]],
  side: [
    [-2.35, 0.765], [-2.0, 0.808], [-1.7, 0.834], [-1.3, 0.8465], [-0.6, 0.8475], [0.6, 0.8475],
    [1.3, 0.8465], [1.65, 0.836], [1.95, 0.808], [2.3, 0.765],
  ],
  barrel: [
    [0.08, 0.13], [0.17, 0.075], [0.22, 0.045], [0.3, 0.02], [0.42, 0.005], [0.55, 0], [0.68, 0.003],
    [0.8, 0.014], [0.9, 0.033], [0.98, 0.058], [1.06, 0.095], [1.14, 0.14],
  ],
  shoulder: [[-2.3, 0.075], [-1.6, 0.065], [-0.9, 0.03], [0.2, 0], [0.9, -0.01], [1.4, -0.055], [2.1, -0.15], [2.3, -0.16]],
  edge: [[-2.3, 0.05], [-1.5, 0.055], [-1.0, 0.04], [0.8, 0.035], [1.2, 0.075], [1.8, 0.09], [2.3, 0.07]],
  front: [
    [0.1, 1.98], [0.17, 2.06], [0.22, 2.115], [0.3, 2.152], [0.42, 2.172], [0.52, 2.17], [0.6, 2.156],
    [0.66, 2.136], [0.74, 2.092], [0.8, 2.03], [0.9, 1.9],
  ],
  frontPlan: [
    [0, 0], [0.2, 0.01], [0.38, 0.038], [0.52, 0.085], [0.63, 0.145], [0.72, 0.225], [0.79, 0.33], [0.85, 0.5], [0.95, 0.9],
  ],
  rear: [
    [0.1, -2.02], [0.18, -2.1], [0.24, -2.165], [0.33, -2.212], [0.45, -2.232], [0.57, -2.23], [0.645, -2.218],
    [0.68, -2.2], [0.72, -2.172], [0.8, -2.168], [0.9, -2.166], [1.0, -2.158], [1.08, -2.142], [1.2, -2.1],
  ],
  rearPlan: [
    [0, 0], [0.3, 0.014], [0.48, 0.042], [0.6, 0.08], [0.7, 0.135], [0.77, 0.21], [0.82, 0.31], [0.87, 0.5], [0.95, 0.85],
  ],
  bottom: 0.175,
  roof: [
    [-1.7, 1.12], [-1.4, 1.262], [-1.15, 1.358], [-0.9, 1.418], [-0.6, 1.457], [-0.28, 1.471], [0.05, 1.462],
    [0.3, 1.434], [0.55, 1.385], [0.9, 1.29], [1.2, 1.2],
  ],
  roofCrown: 0.16,
  screen: [[0.8, 1.42], [0.93, 1.2], [0.985, 1.105], [1.1, 0.905], [1.2, 0.725], [1.3, 0.54], [1.38, 0.38], [1.46, 0.2], [1.56, -0.05]],
  screenPlan: 0.4,
  backlight: [[0.8, -2.04], [1.0, -1.735], [1.07, -1.622], [1.15, -1.488], [1.25, -1.31], [1.34, -1.13], [1.4, -0.99], [1.47, -0.8], [1.56, -0.5]],
  backPlan: 0.27,
  cabin: [
    [-1.9, 0.62], [-1.6, 0.668], [-1.25, 0.724], [-0.8, 0.764], [-0.3, 0.779], [0.2, 0.776], [0.6, 0.756], [0.9, 0.722], [1.2, 0.67],
  ],
  tumble: [[0.8, -0.02], [0.95, 0], [1.05, 0.027], [1.15, 0.064], [1.25, 0.109], [1.35, 0.163], [1.42, 0.21], [1.5, 0.28]],
  pressings: true,
};

const shift = (p: Points, dx: number, dy = 0, sy = 1): Points => p.map(([a, b]) => [a + dx, b * sy + dy] as const);

/** Silhouettes for AI traffic, derived from the same three-view system. */
export const TRAFFIC_SHAPES: Record<'saloon' | 'hatch' | 'suv' | 'van', CarShapeSpec> = {
  saloon: {
    ...COROLLA_E120,
    pressings: false,
    side: COROLLA_E120.side.map(([z, w]) => [z, w + 0.02] as const),
    top: COROLLA_E120.top.map(([z, h]) => [z, h - 0.03 + (z < -1 ? -0.03 : 0)] as const),
    roof: shift(COROLLA_E120.roof, -0.06, -0.03),
    screen: shift(COROLLA_E120.screen, 0, -0.06),
    backlight: shift(COROLLA_E120.backlight, 0, -0.08),
  },
  hatch: {
    ...COROLLA_E120,
    pressings: false,
    min: [-0.96, 0.1, -2.1],
    rear: shift(COROLLA_E120.rear, 0, 0.3),
    top: [[-2.1, 1.02], [-1.5, 1.03], [-0.4, 1.0], [0.9, 0.975], [1.12, 0.965], [1.4, 0.92], [1.7, 0.862], [1.95, 0.79], [2.1, 0.738], [2.3, 0.66]],
    roof: [[-2.0, 1.36], [-1.6, 1.425], [-1.1, 1.468], [-0.5, 1.488], [0.05, 1.475], [0.3, 1.445], [0.55, 1.39], [0.9, 1.29], [1.2, 1.2]],
    backlight: [[0.8, -1.93], [1.0, -1.89], [1.1, -1.85], [1.25, -1.74], [1.38, -1.6], [1.47, -1.46], [1.56, -1.3]],
    backPlan: 0.22,
    cabin: [[-1.95, 0.66], [-1.6, 0.71], [-1.0, 0.758], [-0.3, 0.775], [0.2, 0.772], [0.6, 0.752], [0.9, 0.72], [1.2, 0.67]],
  },
  suv: {
    ...COROLLA_E120,
    pressings: false,
    min: [-1.02, 0.14, -2.4],
    max: [1.02, 1.82, 2.4],
    wheelRadius: 0.35,
    archRadius: 0.41,
    bottom: 0.24,
    side: COROLLA_E120.side.map(([z, w]) => [z, w + 0.065] as const),
    barrel: shift(COROLLA_E120.barrel, 0.1),
    top: [[-2.35, 1.16], [-1.5, 1.17], [-0.4, 1.14], [0.9, 1.12], [1.15, 1.1], [1.5, 1.06], [1.8, 1.01], [2.05, 0.93], [2.3, 0.82]],
    front: shift(COROLLA_E120.front, 0.14, 0.05),
    rear: shift(COROLLA_E120.rear, 0.12, 0.02),
    roof: [[-2.2, 1.6], [-1.7, 1.68], [-1.0, 1.72], [-0.4, 1.73], [0.1, 1.71], [0.35, 1.67], [0.6, 1.6], [0.95, 1.48], [1.2, 1.4]],
    screen: [[0.9, 1.4], [1.07, 1.2], [1.12, 1.12], [1.3, 0.85], [1.45, 0.61], [1.58, 0.4], [1.7, 0.18], [1.82, -0.05]],
    backlight: [[0.9, -2.2], [1.15, -2.14], [1.3, -2.08], [1.5, -1.97], [1.65, -1.84], [1.72, -1.74], [1.82, -1.6]],
    backPlan: 0.18,
    cabin: [[-2.2, 0.72], [-1.6, 0.775], [-0.6, 0.812], [0.2, 0.808], [0.6, 0.786], [0.9, 0.752], [1.2, 0.7]],
    tumble: [[0.9, -0.02], [1.08, 0], [1.2, 0.025], [1.35, 0.066], [1.5, 0.12], [1.62, 0.172], [1.7, 0.22], [1.8, 0.3]],
  },
  van: {
    ...COROLLA_E120,
    pressings: false,
    min: [-1.06, 0.14, -2.7],
    max: [1.06, 2.16, 2.4],
    frontAxle: 1.42,
    rearAxle: -1.55,
    wheelRadius: 0.33,
    archRadius: 0.385,
    bottom: 0.24,
    side: [[-2.7, 0.93], [-1.0, 0.94], [0.9, 0.935], [1.5, 0.92], [2.0, 0.88], [2.35, 0.83]],
    barrel: [[0.1, 0.09], [0.22, 0.05], [0.35, 0.012], [0.55, 0], [0.9, 0.004], [1.1, 0.016], [1.25, 0.035]],
    shoulder: [[-2.7, 0.1], [2.4, 0.06]],
    top: [[-2.65, 1.24], [0.9, 1.2], [1.3, 1.16], [1.6, 1.08], [1.9, 0.96], [2.1, 0.86], [2.35, 0.74]],
    front: shift(COROLLA_E120.front, 0.1, 0.06),
    rear: [[0.1, -2.42], [0.24, -2.5], [0.4, -2.56], [0.6, -2.56], [0.7, -2.52], [1.2, -2.51], [1.4, -2.49]],
    rearPlan: [[0, 0], [0.7, 0.01], [0.84, 0.04], [0.92, 0.12], [1.0, 0.35]],
    roof: [[-2.65, 2.0], [-1.5, 2.045], [-0.4, 2.05], [0.3, 2.02], [0.55, 1.95], [0.9, 1.78], [1.3, 1.6]],
    roofCrown: 0.05,
    screen: [[0.9, 1.85], [1.1, 1.6], [1.2, 1.48], [1.4, 1.24], [1.6, 0.99], [1.8, 0.73], [1.95, 0.5], [2.1, 0.22]],
    screenPlan: 0.3,
    backlight: [[0.9, -2.5], [1.3, -2.49], [1.7, -2.46], [1.95, -2.42], [2.1, -2.36]],
    backPlan: 0.05,
    cabin: [[-2.6, 0.87], [-1.0, 0.9], [0.6, 0.895], [1.0, 0.87], [1.5, 0.81]],
    tumble: [[0.9, -0.01], [1.15, 0], [1.4, 0.025], [1.7, 0.065], [1.95, 0.11], [2.1, 0.15]],
  },
};
