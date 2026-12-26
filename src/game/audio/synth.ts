import { TAU, clamp, lerp, rng } from '../core/math';

/**
 * Offline sound synthesis. Produces plain sample arrays with the same shape as
 * recorded files (engine loops at fixed RPM, one-shots, ambience loops), so real
 * recordings can replace any of them one by one (see assets.ts).
 */
export const RATE = 44100;

/** RBJ biquad, processed in place. */
type FilterKind = 'low' | 'high' | 'band' | 'peak';
function biquad(x: Float32Array, kind: FilterKind, freq: number, q: number, gain = 0): Float32Array {
  const w = (TAU * clamp(freq, 10, RATE * 0.45)) / RATE;
  const c = Math.cos(w);
  const al = Math.sin(w) / (2 * q);
  const A = 10 ** (gain / 40);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1 + al;
  let a2 = 1 - al;
  const a1 = -2 * c;
  if (kind === 'low') {
    b0 = b2 = (1 - c) / 2;
    b1 = 1 - c;
  } else if (kind === 'high') {
    b0 = b2 = (1 + c) / 2;
    b1 = -(1 + c);
  } else if (kind === 'band') {
    b0 = al;
    b2 = -al;
  } else {
    b0 = 1 + al * A;
    b1 = -2 * c;
    b2 = 1 - al * A;
    a0 = 1 + al / A;
    a2 = 1 - al / A;
  }
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    const y = (b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1;
    x1 = v;
    y2 = y1;
    y1 = y;
    x[i] = y;
  }
  return x;
}

const secs = (s: number): Float32Array => new Float32Array(Math.round(s * RATE));
function mix(out: Float32Array, x: Float32Array, g: number): Float32Array {
  for (let i = 0; i < out.length; i++) out[i] += x[i % x.length] * g;
  return out;
}
function level(x: Float32Array, rms: number, drive = 0): Float32Array {
  let s = 0;
  for (const v of x) s += v * v;
  const k = 1 / (Math.sqrt(s / x.length) || 1);
  for (let i = 0; i < x.length; i++) x[i] = drive > 0 ? (Math.tanh(x[i] * k * drive) / drive) * rms : x[i] * k * rms;
  return x;
}
function peak(x: Float32Array, p: number): Float32Array {
  let m = 0;
  for (const v of x) m = Math.max(m, Math.abs(v));
  for (let i = 0; i < x.length; i++) x[i] *= p / (m || 1);
  return x;
}
/** Runs a filter chain over two copies and keeps the second: the loop is seamless. */
function looped(x: Float32Array, fn: (y: Float32Array) => void): Float32Array {
  const y = new Float32Array(x.length * 2);
  y.set(x);
  y.set(x, x.length);
  fn(y);
  return y.slice(x.length);
}
const noise = (n: number, seed: number): Float32Array => {
  const r = rng(seed);
  return new Float32Array(n).map(() => r() * 2 - 1);
};

/**
 * One steady-state engine loop: a four-cylinder four-stroke fires twice per
 * revolution. Each firing is a pressure pulse with its own strength and timing;
 * the pulses excite the exhaust pipe (comb + formants), the intake growls with
 * throttle, and the valve gear ticks on top.
 */
export function engineLoop(rpm: number, load: number, seed: number): Float32Array {
  const cycle = 120 / rpm; // two revolutions
  const cycles = Math.max(6, Math.round(1.15 / cycle));
  const n = Math.round(cycles * cycle * RATE);
  const r = rng(seed);
  const wrapAdd = (a: Float32Array, i: number, v: number) => {
    a[((i % n) + n) % n] += v;
  };
  const cylinder = [1, 0.9, 1.06, 0.95];
  const skew = [0, 0.012, -0.008, 0.006];
  const exhaust = new Float32Array(n);
  const intake = new Float32Array(n);
  const envelope = new Float32Array(n);
  const ticks = new Float32Array(n);
  const rise = 0.0017 * (1800 / rpm) ** 0.42;
  const len = Math.round(rise * 9 * RATE);

  for (let c = 0; c < cycles; c++) {
    for (let k = 0; k < 4; k++) {
      const t = (c + (k + skew[k]) / 4) * cycle * RATE;
      // Coasting is lumpy, full load is even.
      const vary = lerp(0.5 + r() * 0.75, 0.92 + r() * 0.16, load);
      const a = cylinder[k] * vary;
      for (let i = 0; i < len; i++) {
        const x = i / RATE / rise;
        const p = x * Math.exp(1 - x) - 0.32 * Math.max(0, x - 1.4) * Math.exp(1.6 - x);
        wrapAdd(exhaust, Math.round(t) + i, p * a);
        wrapAdd(envelope, Math.round(t) + i, Math.exp(-x * 0.8) * a);
      }
      const ti = t + cycle * RATE * 0.11;
      const li = Math.round((cycle / 4) * 0.8 * RATE);
      for (let i = 0; i < li; i++) wrapAdd(intake, Math.round(ti) + i, Math.sin((Math.PI * i) / li) ** 2 * a);
      for (let q = 0; q < 2; q++) wrapAdd(ticks, Math.round(t + ((q + r() * 0.05) / 2) * (cycle / 4) * RATE), 0.7 + r() * 0.6);
    }
  }
  // Remove DC so the resonators only see pressure changes.
  for (const a of [exhaust, intake]) {
    let m = 0;
    for (const v of a) m += v;
    m /= n;
    for (let i = 0; i < n; i++) a[i] -= m;
  }
  const hiss = noise(n, seed + 1);

  const pipe = looped(exhaust, (y) => {
    // Pressure wave bouncing along ~2.9 m of hot exhaust.
    const d = Math.round(0.0116 * RATE);
    let lp = 0;
    for (let i = d; i < y.length; i++) {
      lp += (y[i - d] - lp) * 0.42;
      y[i] -= lp * 0.46;
    }
    biquad(y, 'peak', 112, 1.6, 7);
    biquad(y, 'peak', 238, 2.4, 6 + 3 * load);
    biquad(y, 'peak', 455, 2.2, 4 + 5 * load);
    biquad(y, 'peak', 860, 2.0, 2 + 6 * load);
    biquad(y, 'low', lerp(520, 1500, load) + rpm * 0.06, 0.8);
    biquad(y, 'high', 42, 0.7);
  });
  const growl = looped(intake, (y) => {
    biquad(y, 'peak', 205, 2.2, 10);
    biquad(y, 'peak', 540, 2.8, 9);
    biquad(y, 'low', 1700, 0.7);
  });
  const roar = looped(new Float32Array(n).map((_, i) => hiss[i] * (0.25 + envelope[i])), (y) => {
    biquad(y, 'band', 640 + rpm * 0.12, 0.8);
  });
  const valve = looped(new Float32Array(n).map((_, i) => ticks[i] + hiss[i] * 0.02), (y) => {
    biquad(y, 'band', 3400, 1.4);
    biquad(y, 'high', 1500, 0.7);
  });
  const out = new Float32Array(n);
  mix(out, level(pipe, 1), 1);
  mix(out, level(growl, 1), 0.12 + 0.62 * load);
  mix(out, level(roar, 1), 0.07 + 0.2 * load + (rpm / 6500) * 0.1);
  mix(out, level(valve, 1), 0.1 - 0.05 * load);
  // Accessory whine, an exact number of cycles so it loops.
  const f = Math.round(((rpm / 60) * 11.7 * n) / RATE) * TAU / n;
  for (let i = 0; i < n; i++) out[i] += Math.sin(i * f) * 0.03;
  return level(out, 0.2, 1.15);
}

const decay = (i: number, tau: number): number => Math.exp(-i / RATE / tau);
const ping = (out: Float32Array, at: number, f: number, tau: number, g: number, phase = 0): void => {
  const o = Math.round(at * RATE);
  for (let i = 0; i + o < out.length && i < tau * RATE * 7; i++) out[i + o] += Math.sin((TAU * f * i) / RATE + phase) * decay(i, tau) * g;
};
const burst = (out: Float32Array, at: number, seed: number, tau: number, g: number, kind: FilterKind, f: number, q = 0.8): void => {
  const n = noise(Math.round(tau * 7 * RATE), seed);
  for (let i = 0; i < n.length; i++) n[i] *= decay(i, tau) * Math.min(1, i / 40);
  biquad(n, kind, f, q);
  const o = Math.round(at * RATE);
  for (let i = 0; i < n.length && i + o < out.length; i++) out[i + o] += n[i] * g;
};
const sineLoop = (n: number, f: number, fn: (phase: number, i: number) => number): Float32Array => {
  const w = (Math.round((f * n) / RATE) * TAU) / n;
  return new Float32Array(n).map((_, i) => fn(i * w, i));
};

export type SampleName =
  | 'starter' | 'doorOpen' | 'doorClose' | 'bootClose' | 'squeal' | 'road' | 'wind' | 'hiss' | 'gravel' | 'rain' | 'roofRain' | 'crash' | 'thud' | 'scrape' | 'horn'
  | 'tick' | 'chime' | 'gate' | 'miss' | 'thunder' | 'birds' | 'crickets' | 'cone' | 'traffic' | 'splash';

/** Recipes run lazily, one per task, so loading never blocks the page for long. */
export const RECIPES: Record<SampleName, () => Float32Array> = {
  starter: () => {
    const o = secs(1.05);
    let ph = 0;
    const n = noise(o.length, 4);
    for (let i = 0; i < o.length; i++) {
      const t = i / RATE;
      const chug = 0.55 + 0.45 * Math.sin(TAU * 7.8 * t) ** 2;
      ph += (178 + 34 * chug + 18 * Math.min(1, t * 5)) / RATE;
      const s = 2 * (ph % 1) - 1;
      o[i] = (s * 0.5 + Math.sin(ph * TAU * 5) * 0.28 + n[i] * 0.16) * chug * Math.min(1, t * 30) * Math.min(1, (1.05 - t) * 12);
    }
    biquad(o, 'peak', 1050, 1.5, 8);
    return peak(biquad(o, 'low', 3200, 0.7), 0.5);
  },
  doorOpen: () => {
    const o = secs(0.55);
    burst(o, 0, 11, 0.004, 1.2, 'band', 2600, 1.6);
    burst(o, 0.034, 12, 0.006, 1, 'band', 1500, 1.4);
    ping(o, 0.034, 186, 0.03, 0.55);
    ping(o, 0.03, 940, 0.012, 0.35);
    burst(o, 0.09, 13, 0.07, 0.16, 'band', 520, 5);
    return peak(o, 0.55);
  },
  doorClose: () => {
    const o = secs(0.7);
    ping(o, 0, 72, 0.075, 1);
    ping(o, 0, 131, 0.05, 0.7);
    ping(o, 0.002, 214, 0.028, 0.4);
    burst(o, 0, 21, 0.028, 1.5, 'low', 820);
    burst(o, 0.011, 22, 0.005, 0.8, 'band', 2300, 1.5);
    burst(o, 0.045, 23, 0.03, 0.12, 'band', 1700, 2);
    return peak(o, 0.85);
  },
  bootClose: () => {
    const o = secs(0.8);
    ping(o, 0, 58, 0.1, 1);
    ping(o, 0, 103, 0.07, 0.8);
    burst(o, 0, 25, 0.045, 1.7, 'low', 620);
    burst(o, 0.014, 26, 0.006, 0.8, 'band', 1900, 1.4);
    return peak(o, 0.85);
  },
  squeal: () => {
    const n = Math.round(1.7 * RATE);
    const o = new Float32Array(n);
    // Stick-slip howl: a few unstable tones, slowly wandering, over scrubbing noise.
    for (const [f, g, w, d] of [[905, 1, 3, 11], [968, 0.75, 5, 14], [1236, 0.45, 4, 19], [1838, 0.28, 7, 26], [2715, 0.12, 6, 30]] as const) {
      mix(o, sineLoop(n, f, (p, i) => Math.sin(p + d * Math.sin((TAU * w * i) / n) + d * 0.6 * Math.sin((TAU * (w * 3 + 1) * i) / n)) * (0.7 + 0.3 * Math.sin((TAU * (w + 2) * i) / n))), g);
    }
    mix(o, level(looped(noise(n, 31), (y) => biquad(y, 'band', 1350, 1.1)), 1), 0.5);
    return level(o, 0.2, 1.7);
  },
  road: () => level(looped(noise(RATE * 2, 41), (y) => { biquad(y, 'low', 380, 0.6); biquad(y, 'peak', 160, 1, 6); biquad(y, 'high', 50, 0.7); }), 0.2),
  wind: () => level(looped(noise(RATE * 3, 42), (y) => { biquad(y, 'band', 520, 0.5); biquad(y, 'low', 1800, 0.6); }), 0.2),
  hiss: () => level(looped(noise(RATE * 2, 43), (y) => { biquad(y, 'high', 1300, 0.6); biquad(y, 'peak', 3100, 0.8, 5); biquad(y, 'low', 8200, 0.7); }), 0.16),
  gravel: () => {
    const r = rng(44);
    const x = new Float32Array(RATE * 2).map(() => (r() < 0.018 ? (r() * 2 - 1) * (r() < 0.1 ? 3 : 1) : 0));
    return level(looped(x, (y) => { biquad(y, 'band', 1200, 0.6); biquad(y, 'peak', 420, 1, 6); }), 0.2, 0.8);
  },
  rain: () => level(looped(noise(RATE * 3, 45), (y) => { biquad(y, 'high', 900, 0.5); biquad(y, 'low', 9000, 0.6); }), 0.14),
  roofRain: () => {
    const r = rng(46);
    const x = new Float32Array(RATE * 3).map(() => (r() < 0.006 ? (r() * 2 - 1) * (0.4 + r() * r() * 2) : 0));
    return level(looped(x, (y) => { biquad(y, 'peak', 1900, 2.5, 14); biquad(y, 'peak', 780, 2, 10); biquad(y, 'low', 4200, 0.7); }), 0.15, 0.7);
  },
  crash: () => {
    const o = secs(1.2);
    ping(o, 0, 54, 0.12, 1.3);
    burst(o, 0, 51, 0.09, 2.2, 'low', 1500);
    burst(o, 0.01, 52, 0.05, 1.4, 'band', 2600, 0.7);
    [287, 431, 612, 947, 1390, 2110].forEach((f, i) => ping(o, 0.004 * i, f * (1 + 0.02 * i), 0.09 + 0.05 * (i % 3), 0.3, i));
    const r = rng(53);
    for (let i = 0; i < 26; i++) burst(o, 0.08 + r() * r() * 0.85, 60 + i, 0.004 + r() * 0.008, 0.45 * r(), 'band', 1800 + r() * 4200, 3);
    return peak(level(o, 0.3, 1.6), 0.95);
  },
  thud: () => {
    const o = secs(0.45);
    ping(o, 0, 64, 0.07, 1);
    burst(o, 0, 55, 0.035, 1.3, 'low', 700);
    burst(o, 0.004, 56, 0.018, 0.5, 'band', 1700, 1);
    return peak(o, 0.8);
  },
  scrape: () => {
    const n = RATE * 2;
    const a = noise(n, 57);
    const r = rng(58);
    let k = 0.5;
    for (let i = 0; i < n; i++) {
      if (i % 180 === 0) k = 0.3 + r() * 0.9;
      a[i] *= k;
    }
    return level(looped(a, (y) => { biquad(y, 'band', 1900, 0.7); biquad(y, 'peak', 3300, 3, 9); biquad(y, 'peak', 870, 3, 7); }), 0.2, 1);
  },
  horn: () => {
    const n = Math.round(RATE * 0.5);
    const o = new Float32Array(n);
    for (const f of [402, 504]) for (let h = 1; h <= 9; h++) mix(o, sineLoop(n, f * h, (p) => Math.sin(p + h)), (h % 2 ? 1 : 0.7) / h ** 0.8);
    return level(looped(o, (y) => { biquad(y, 'peak', 2100, 1.3, 8); biquad(y, 'high', 300, 0.7); }), 0.22, 1.2);
  },
  tick: () => {
    const o = secs(0.05);
    burst(o, 0, 61, 0.0022, 1, 'band', 2900, 2);
    ping(o, 0, 1450, 0.004, 0.5);
    return peak(o, 0.3);
  },
  chime: () => {
    const o = secs(0.7);
    for (const [f, g] of [[784, 1], [1568, 0.35], [2352, 0.12]]) ping(o, 0, f, 0.16, g);
    return peak(o, 0.35);
  },
  gate: () => {
    const o = secs(1.1);
    [[659.3, 0], [880, 0.1], [1318.5, 0.2]].forEach(([f, t]) => {
      ping(o, t, f, 0.17, 0.8);
      ping(o, t, f * 4, 0.035, 0.18);
    });
    return peak(o, 0.45);
  },
  miss: () => {
    const o = secs(0.6);
    [[233, 0], [185, 0.15]].forEach(([f, t]) => [1, 2, 3].forEach((h) => ping(o, t, f * h, 0.13, 0.7 / h)));
    return peak(o, 0.42);
  },
  thunder: () => {
    const o = noise(RATE * 5, 71);
    const r = rng(72);
    let env = 0;
    let goal = 1;
    for (let i = 0; i < o.length; i++) {
      if (i % 2600 === 0) goal = r() ** 1.6 * Math.exp(-i / RATE / 1.7) * 1.7;
      env += (goal - env) * 0.0011;
      o[i] *= env;
    }
    biquad(o, 'low', 210, 0.6);
    biquad(o, 'peak', 62, 0.8, 9);
    return peak(o, 0.95);
  },
  birds: () => {
    const o = secs(9);
    const r = rng(73);
    for (let b = 0; b < 15; b++) {
      const base = 2500 + r() * 2300;
      let t = r() * 8;
      const g = 0.12 + r() * 0.5;
      const step = 0.07 + r() * 0.1;
      for (let k = 0; k < 3 + r() * 5; k++, t += step) {
        const d = 0.035 + r() * 0.05;
        const f0 = base * (0.85 + r() * 0.35);
        const f1 = f0 * (0.75 + r() * 0.55);
        let ph = 0;
        const off = Math.round(t * RATE);
        for (let i = 0; i < d * RATE && off + i < o.length; i++) {
          const u = i / (d * RATE);
          ph += lerp(f0, f1, u) / RATE;
          o[off + i] += Math.sin(ph * TAU) * Math.sin(Math.PI * u) ** 2 * g;
        }
      }
    }
    return peak(o, 0.3);
  },
  crickets: () => {
    const n = RATE * 4;
    const o = new Float32Array(n);
    for (const [f, rate, g] of [[4180, 3, 1], [4460, 2.5, 0.7], [3920, 3.5, 0.45]])
      mix(o, sineLoop(n, f, (p, i) => Math.sin(p) * Math.max(0, Math.sin((TAU * rate * i) / RATE)) ** 2 * (0.5 + 0.5 * Math.sin((TAU * 30 * i) / RATE))), g);
    return peak(o, 0.16);
  },
  cone: () => {
    const o = secs(0.35);
    ping(o, 0, 168, 0.035, 1);
    ping(o, 0, 415, 0.022, 0.55);
    burst(o, 0, 81, 0.02, 0.9, 'band', 900, 1.2);
    burst(o, 0.12, 82, 0.012, 0.3, 'band', 1300, 1.5);
    return peak(o, 0.6);
  },
  traffic: () => {
    const n = RATE * 2;
    const o = level(looped(noise(n, 91), (y) => { biquad(y, 'low', 620, 0.6); biquad(y, 'peak', 240, 1, 5); }), 1);
    for (const [f, g] of [[74, 0.5], [148, 0.34], [222, 0.16], [296, 0.12]]) mix(o, sineLoop(n, f, (p, i) => Math.sin(p) * (0.8 + 0.2 * Math.sin((TAU * 9 * i) / n))), g);
    return level(o, 0.2);
  },
  splash: () => {
    const o = secs(0.6);
    burst(o, 0, 95, 0.09, 1, 'band', 1500, 0.5);
    burst(o, 0.02, 96, 0.13, 0.7, 'high', 3000, 0.6);
    return peak(o, 0.5);
  },
};

export const LOOPS: ReadonlySet<SampleName> = new Set(['squeal', 'road', 'wind', 'hiss', 'gravel', 'rain', 'roofRain', 'scrape', 'horn', 'birds', 'crickets', 'traffic']);
export const LOAD_RPM = [850, 1500, 2300, 3200, 4200, 5300, 6400] as const;
export const COAST_RPM = [850, 1700, 2900, 4400, 6200] as const;
