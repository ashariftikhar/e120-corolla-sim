import { POWERTRAIN as P } from '../config';
import { Curve1D, clamp, damp, lerp } from '../core/math';

const RPM = 60 / (Math.PI * 2);

/**
 * Petrol engine + torque converter + 4-speed automatic.
 *
 * The converter lets the engine flare on launch and pull smoothly from rest, so
 * RPM (and therefore the engine sound) behaves like the real car instead of being
 * a fixed multiple of road speed.
 */
export class Powertrain {
  running = false;
  /** Seconds of starter motor left; > 0 while cranking. */
  cranking = 0;
  rpm = 0;
  /** 1–4 forward, -1 reverse, 0 park/neutral. */
  gear = 0;
  /** 0–1 how hard the engine is working; drives the on/off-throttle sound mix. */
  load = 0;
  shifting = 0;
  onStart: (() => void) | null = null;
  onShift: ((gear: number) => void) | null = null;

  private readonly curve = new Curve1D(P.torque, 250, 512);
  private ratio = 0;
  private fromRatio = 0;
  private flare = 0;
  private sinceShift = 1;

  toggle(): void {
    if (this.running || this.cranking > 0) this.stop();
    else this.cranking = 0.95;
  }

  stop(): void {
    this.running = false;
    this.cranking = 0;
  }

  /** Instantly idling, used when a level restarts with the engine already on. */
  setRunning(): void {
    this.running = true;
    this.cranking = 0;
    this.rpm = P.idleRpm;
  }

  select(gear: number): void {
    if (gear === this.gear) return;
    this.fromRatio = this.ratio;
    const forward = this.gear > 0 && gear > 0;
    this.gear = gear;
    this.shifting = forward ? 0.38 : 0.12;
    this.sinceShift = 0;
    if (forward) this.onShift?.(gear);
  }

  private converter(we: number, wt: number): [impeller: number, turbine: number] {
    const { k, stallRatio, coupling } = P.converter;
    const v = we > 1 ? wt / we : 2;
    const cap = v < coupling ? 1 : clamp((1 - v) / (1 - coupling), -0.75, 1);
    const tr = v < coupling ? lerp(stallRatio, 1, clamp(v, 0, coupling) / coupling) : 1;
    // Overrun: the wheels drag the engine round (engine braking).
    const w = v > 1 ? wt : we;
    const ti = k * w * w * cap;
    return [ti, ti * tr];
  }

  /**
   * @param wheel mean driven-wheel speed (rad/s, signed)
   * @returns torque at the driven axle and its damping term dT/dω, which the
   *          wheel solver uses to stay stable at any step size.
   */
  step(dt: number, throttle: number, wheel: number, cut: number): { torque: number; damping: number } {
    if (this.cranking > 0) {
      this.cranking -= dt;
      this.rpm = damp(this.rpm, 235, 9, dt);
      if (this.cranking <= 0) {
        this.running = true;
        this.flare = 1;
        this.rpm = 420;
        this.onStart?.();
      }
    }
    this.flare = Math.max(0, this.flare - dt * 0.9);
    this.sinceShift += dt;

    const wheelRpm = Math.abs(wheel) * RPM;
    if (this.gear > 0 && this.running) this.autoShift(throttle, wheelRpm);

    const target = this.gear > 0 ? P.forward[this.gear - 1] * P.finalDrive : this.gear < 0 ? -P.reverse * P.finalDrive : 0;
    if (this.shifting > 0) {
      const total = 0.38;
      this.shifting = Math.max(0, this.shifting - dt);
      const t = 1 - this.shifting / total;
      this.ratio = lerp(this.fromRatio, target, t * t * (3 - 2 * t));
    } else this.ratio = target;

    let we = this.rpm / RPM;
    const G = this.ratio;
    const wt = wheel * G;

    // Engine torque: pumping/friction losses plus combustion scaled by throttle.
    const loss = 15 + this.rpm * 0.0063;
    let te = -loss;
    let pedal = 0;
    if (this.running) {
      const idle = P.idleRpm + this.flare * 650;
      const governor = clamp((idle - this.rpm) / 260 + 0.17, 0, 0.5);
      pedal = Math.max(throttle * (1 - cut), governor);
      if (this.shifting > 0.05) pedal *= 0.62;
      if (this.rpm > P.limiterRpm) pedal = 0;
      te = pedal * (this.curve.at(this.rpm) + loss) - loss;
    } else if (this.cranking > 0) te = 0;

    let ti = 0;
    let tt = 0;
    let slope = 0;
    let turbineSlope = 0;
    if (G !== 0 && we > 5) {
      [ti, tt] = this.converter(we, wt);
      slope = Math.max(0, (this.converter(we + 2, wt)[0] - ti) / 2);
      turbineSlope = Math.max(0, (tt - this.converter(we, wt + 2)[1]) / 2);
      // Lock-up clutch in the top two gears.
      if (this.gear >= 3 && this.shifting <= 0 && wt > 130) {
        const c = 7;
        ti += c * (we - wt);
        tt += c * (we - wt);
        slope += c;
        turbineSlope += c;
      }
    }
    if (this.cranking <= 0) {
      we += (dt * (te - ti)) / (P.engineInertia + dt * slope);
      this.rpm = Math.max(0, we * RPM);
      if (!this.running && this.rpm < 40) this.rpm = 0;
    }
    this.load = damp(this.load, this.running ? clamp((te + loss) / (this.curve.at(this.rpm) + loss)) : 0, 14, dt);
    return { torque: tt * G * P.efficiency, damping: turbineSlope * G * G };
  }

  private autoShift(throttle: number, wheelRpm: number): void {
    if (this.shifting > 0 || this.sinceShift < 0.7) return;
    const turbine = (g: number) => wheelRpm * P.forward[g - 1] * P.finalDrive;
    const now = turbine(this.gear);
    const up = lerp(1950, 6150, throttle ** 1.15);
    const down = lerp(1050, 2850, throttle ** 1.7);
    if (this.gear < 4 && now > up && turbine(this.gear + 1) > down * 1.08) this.select(this.gear + 1);
    else if (this.gear > 1 && now < down && turbine(this.gear - 1) < 5900) this.select(this.gear - 1);
  }
}
