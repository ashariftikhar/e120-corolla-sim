import type { PaintSpec } from './vehicle/body/materials';

/**
 * Toyota Corolla E120 1.8 (1ZZ-FE) with the 4-speed A245E automatic.
 * Published figures: 97–100 kW at 6000 rpm, 169–172 Nm at 4200 rpm, ~1170 kg kerb,
 * 2600 mm wheelbase, Cd 0.29, final drive 2.96. The dynamics below are tuned so the
 * simulated car lands on the road-test numbers (0–100 km/h ~11 s, ~185 km/h,
 * 100–0 in ~41 m, ~0.76 g, 10.6 m turning circle).
 */
export const COROLLA = {
  mass: 1245, // kerb weight + driver
  /** Centre of mass relative to the point on the ground midway between the axles. */
  cgHeight: 0.53,
  cgForward: 0.28,
  /** Pitch, yaw, roll inertia (kg·m²). */
  inertia: [1700, 1950, 470] as const,
  wheelbase: 2.6,
  frontAxle: 1.3,
  trackFront: 1.48,
  trackRear: 1.46,
  wheelRadius: 0.3075,
  wheelInertia: 1.05,
  unsprungMass: 36,

  steering: {
    /** Average front-wheel lock; Ackermann splits it into inner/outer angles. */
    maxAngle: 0.605,
    /** Steering-wheel turns per road-wheel angle (≈3.1 turns lock to lock). */
    ratio: 16.1,
  },
  suspension: {
    /** Deliberately soft: ~1.3 Hz ride, visible roll, squat and dive. */
    springFront: 21500,
    springRear: 18500,
    bumpFront: 1350,
    bumpRear: 1200,
    reboundFront: 2500,
    reboundRear: 2200,
    antiRollFront: 9500,
    antiRollRear: 4500,
    bumpTravel: 0.085,
    droopTravel: 0.095,
    rollCentre: 0.07,
    tyreStiffness: 185000,
    tyreDamping: 900,
  },
  brakes: { front: 1750, rear: 820, handbrake: 1900 },
  aero: { cdA: 0.655 },
  tyre: { mu: 0.975, longitudinal: 1.09, peakSlipRatio: 0.115, peakSlipAngle: 0.158, shape: 1.42, loadSensitivity: 0.16 },
} as const;

export const POWERTRAIN = {
  /** Full-throttle torque curve (rpm, Nm). */
  torque: [
    [0, 60], [600, 95], [1000, 114], [1500, 129], [2000, 141], [2600, 150], [3200, 158], [3800, 167], [4200, 171],
    [4800, 168], [5400, 163], [6000, 157], [6400, 143], [6800, 105], [7300, 30],
  ] as const,
  idleRpm: 750,
  limiterRpm: 6600,
  engineInertia: 0.165,
  forward: [3.643, 2.008, 1.296, 0.892] as const,
  reverse: 2.977,
  finalDrive: 2.962,
  efficiency: 0.86,
  converter: { k: 0.00272, stallRatio: 1.92, coupling: 0.87 },
} as const;

export const PAINTS: PaintSpec[] = [
  { id: 'silver', name: 'Silver', color: '#7f868d', metallic: 1 },
  { id: 'white', name: 'White', color: '#d3d6d5', metallic: 0 },
  { id: 'red', name: 'Dark red', color: '#7d0f17', metallic: 0.8 },
  { id: 'blue', name: 'Deep blue', color: '#14305f', metallic: 0.9 },
  { id: 'green', name: 'Pine green', color: '#16392f', metallic: 0.85 },
  { id: 'beige', name: 'Beige', color: '#b3a68c', metallic: 0.9 },
  { id: 'black', name: 'Black', color: '#0b0c0e', metallic: 0.5 },
];

export type QualityId = 'low' | 'medium' | 'high';

export interface QualitySpec {
  carDetail: 1 | 2 | 3;
  maxPixelRatio: number;
  shadowSize: number;
  shadowRange: number;
  ssao: boolean;
  bloom: boolean;
  smaa: boolean;
  skySize: number;
  envSize: number;
  grassPerChunk: number;
  grassRange: number;
  trees: number;
  nearTrees: number;
  rainDrops: number;
  particles: number;
  headlightShadows: boolean;
}

export const QUALITY: Record<QualityId, QualitySpec> = {
  low: {
    carDetail: 1, maxPixelRatio: 1.25, shadowSize: 1024, shadowRange: 38, ssao: false, bloom: false, smaa: false, skySize: 1024, envSize: 512,
    grassPerChunk: 160, grassRange: 70, trees: 520, nearTrees: 24, rainDrops: 1400, particles: 90, headlightShadows: false,
  },
  medium: {
    carDetail: 2, maxPixelRatio: 1.25, shadowSize: 2048, shadowRange: 52, ssao: false, bloom: true, smaa: true, skySize: 2048, envSize: 512,
    grassPerChunk: 420, grassRange: 100, trees: 1000, nearTrees: 50, rainDrops: 3500, particles: 160, headlightShadows: false,
  },
  high: {
    carDetail: 3, maxPixelRatio: 1.5, shadowSize: 4096, shadowRange: 70, ssao: true, bloom: true, smaa: true, skySize: 2048, envSize: 1024,
    grassPerChunk: 900, grassRange: 130, trees: 1500, nearTrees: 90, rainDrops: 6500, particles: 260, headlightShadows: true,
  },
};

export interface LevelSpec {
  name: string;
  /** One line shown before the drive: what is different this time. */
  brief: string;
  startHour: number;
  /** Game hours that pass per real minute. */
  hoursPerMinute: number;
  /** 0–1. Drives rain, wet road, spray and wipers. */
  rain: number;
  cloud: number;
  haze: number;
  /** Tyre friction multiplier. */
  grip: number;
  traffic: number;
  /** Lane closures around the lap, and the half-width left open beside them. */
  closures: number;
  closureEdge: number;
  /** Required speed at each checkpoint, km/h. */
  gateSpeed: number;
  startTime: number;
  gateTime: number;
}

const LEVELS: LevelSpec[] = [
  { name: 'Morning run', brief: 'Dry road, light traffic. Learn the lap.', startHour: 8.6, hoursPerMinute: 0.2, rain: 0, cloud: 0.34, haze: 0.2, grip: 1, traffic: 5, closures: 0, closureEdge: 8, gateSpeed: 45, startTime: 40, gateTime: 27 },
  { name: 'School traffic', brief: 'Twice the traffic, and the gates want 55.', startHour: 14.8, hoursPerMinute: 0.25, rain: 0, cloud: 0.48, haze: 0.18, grip: 1, traffic: 10, closures: 0, closureEdge: 8, gateSpeed: 55, startTime: 38, gateTime: 25 },
  { name: 'Roadworks', brief: 'Outer lanes closed in three places. The sun is going down.', startHour: 17.25, hoursPerMinute: 0.45, rain: 0, cloud: 0.42, haze: 0.38, grip: 1, traffic: 10, closures: 3, closureEdge: 3.75, gateSpeed: 55, startTime: 40, gateTime: 27 },
  { name: 'First rain', brief: 'Wet road, a quarter less grip. Brake earlier.', startHour: 10.5, hoursPerMinute: 0.25, rain: 0.65, cloud: 0.92, haze: 0.6, grip: 0.76, traffic: 11, closures: 1, closureEdge: 3.75, gateSpeed: 60, startTime: 38, gateTime: 27 },
  { name: 'Night shift', brief: 'Headlights on. Gates at 70, two closures.', startHour: 21.4, hoursPerMinute: 0.3, rain: 0, cloud: 0.35, haze: 0.4, grip: 0.97, traffic: 12, closures: 2, closureEdge: 3.75, gateSpeed: 70, startTime: 36, gateTime: 24 },
  { name: 'Storm warning', brief: 'Heavy rain at dusk, four closures, a third less grip.', startHour: 17.7, hoursPerMinute: 0.5, rain: 1, cloud: 1, haze: 0.75, grip: 0.67, traffic: 13, closures: 4, closureEdge: 3.65, gateSpeed: 65, startTime: 36, gateTime: 25 },
];

/** Levels past the hand-written set keep tightening every parameter. */
export function getLevel(index: number): LevelSpec {
  if (index < LEVELS.length) return LEVELS[index];
  const over = index - LEVELS.length + 1;
  const base = LEVELS[2 + ((index - LEVELS.length) % 4)];
  return {
    ...base,
    name: `${base.name} ${['II', 'III', 'IV', 'V', 'VI'][Math.floor((index - LEVELS.length) / 4)] ?? '+'}`,
    brief: `Same road, less margin: more traffic, faster gates, narrower gaps.`,
    startHour: (base.startHour + over * 1.7) % 24,
    grip: Math.max(0.52, base.grip - 0.02 * over),
    traffic: Math.min(18, base.traffic + over),
    closures: Math.min(6, base.closures + Math.ceil(over / 2)),
    closureEdge: Math.max(3.25, base.closureEdge - 0.05 * over),
    gateSpeed: Math.min(95, base.gateSpeed + 3 * over),
    gateTime: Math.max(18, base.gateTime - 0.6 * over),
  };
}

export const GATES_PER_LAP = 8;
/** Fixed simulation step (s). */
export const STEP = 1 / 120;
