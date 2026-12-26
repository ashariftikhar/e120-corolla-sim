import { approach, clamp, damp } from '../core/math';

/** One-shot commands, fired once per press from any device. */
export type Action = 'engine' | 'door' | 'doorsAll' | 'boot' | 'camera' | 'lights' | 'hazard' | 'reset' | 'pause' | 'mute';
/** Things you hold down. */
export type Hold = 'throttle' | 'brake' | 'handbrake' | 'horn';

export interface Controls {
  /** -1 full left … +1 full right. */
  steer: number;
  throttle: number;
  brake: number;
  handbrake: boolean;
  horn: boolean;
}

const HOLD_KEYS: Record<string, Hold | 'left' | 'right'> = {
  KeyW: 'throttle', ArrowUp: 'throttle',
  KeyS: 'brake', ArrowDown: 'brake',
  KeyA: 'left', ArrowLeft: 'left',
  KeyD: 'right', ArrowRight: 'right',
  Space: 'handbrake',
  KeyH: 'horn',
};
const PRESS_KEYS: Record<string, Action> = {
  KeyE: 'engine', KeyF: 'door', KeyB: 'boot', KeyC: 'camera', KeyL: 'lights', KeyK: 'hazard', KeyR: 'reset', Escape: 'pause', KeyP: 'pause', KeyM: 'mute',
};

/**
 * Floating thumb-stick. The base appears under the thumb, follows it if it drifts
 * past the rim, and reports a shaped -1…1 vector. DOM updates go through callbacks
 * so nothing re-renders while a finger is down.
 */
export class VirtualJoystick {
  x = 0;
  y = 0;
  active = false;
  /** Pixels from centre to full deflection. */
  radius = 58;
  onChange: ((s: { active: boolean; baseX: number; baseY: number; knobX: number; knobY: number }) => void) | null = null;

  private id = -1;
  private bx = 0;
  private by = 0;

  attach(zone: HTMLElement): () => void {
    const down = (e: PointerEvent) => {
      if (this.id !== -1 || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault();
      this.id = e.pointerId;
      zone.setPointerCapture(e.pointerId);
      const r = zone.getBoundingClientRect();
      // Keep the whole ring on screen even when the thumb lands near an edge.
      this.bx = clamp(e.clientX - r.left, this.radius + 10, Math.max(this.radius + 10, r.width - this.radius - 10));
      this.by = clamp(e.clientY - r.top, this.radius + 10, Math.max(this.radius + 10, r.height - this.radius - 10));
      this.active = true;
      move(e);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== this.id) return;
      const r = zone.getBoundingClientRect();
      let dx = e.clientX - r.left - this.bx;
      let dy = e.clientY - r.top - this.by;
      const l = Math.hypot(dx, dy);
      if (l > this.radius) {
        dx *= this.radius / l;
        dy *= this.radius / l;
      }
      this.x = shape(dx / this.radius, 0.07, 1.35);
      this.y = shape(-dy / this.radius, 0.14, 1.1);
      this.emit(dx, dy);
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== this.id) return;
      this.release();
    };
    zone.addEventListener('pointerdown', down);
    zone.addEventListener('pointermove', move);
    zone.addEventListener('pointerup', up);
    zone.addEventListener('pointercancel', up);
    zone.addEventListener('lostpointercapture', up);
    return () => {
      zone.removeEventListener('pointerdown', down);
      zone.removeEventListener('pointermove', move);
      zone.removeEventListener('pointerup', up);
      zone.removeEventListener('pointercancel', up);
      zone.removeEventListener('lostpointercapture', up);
      this.release();
    };
  }

  release(): void {
    this.id = -1;
    this.active = false;
    this.x = this.y = 0;
    this.emit(0, 0);
  }

  private emit(kx: number, ky: number): void {
    this.onChange?.({ active: this.active, baseX: this.bx, baseY: this.by, knobX: kx, knobY: ky });
  }
}

/** Dead zone plus a gentle curve: fine control near the centre, full lock at the rim. */
function shape(v: number, dead: number, power: number): number {
  const a = Math.abs(v);
  if (a < dead) return 0;
  return Math.sign(v) * clamp((a - dead) / (1 - dead)) ** power;
}

/**
 * Merges keyboard, touch and gamepad into one control state. The strongest input
 * wins per axis, so devices can be mixed freely.
 */
export class InputManager {
  readonly controls: Controls = { steer: 0, throttle: 0, brake: 0, handbrake: false, horn: false };
  readonly stick = new VirtualJoystick();
  /** Commands (engine, doors, lights) are accepted. */
  enabled = false;
  /** Driving keys are captured. Off in menus, so Space and arrows still work buttons. */
  driving = false;
  /** Set on the first touch; the UI shows on-screen controls from then on. */
  touch = false;
  onTouchMode: (() => void) | null = null;

  private readonly keys = new Set<string>();
  private readonly holds = new Set<Hold>();
  private readonly listeners = new Set<(a: Action) => void>();
  private readonly pad = { steer: 0, throttle: 0, brake: 0, handbrake: false, horn: false };
  private padButtons: boolean[] = [];
  private readonly cleanup: (() => void)[] = [];

  constructor() {
    const on = <K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void) => {
      window.addEventListener(type, fn, { passive: false });
      this.cleanup.push(() => window.removeEventListener(type, fn));
    };
    on('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.ctrlKey || e.metaKey || e.altKey) return;
      const press = PRESS_KEYS[e.code];
      const hold = HOLD_KEYS[e.code];
      if (!press && !hold) return;
      if (hold ? !this.driving : !this.enabled && press !== 'pause') return;
      e.preventDefault();
      if (hold) this.keys.add(e.code);
      if (press && !e.repeat) this.fire(press === 'door' && e.shiftKey ? 'doorsAll' : press);
    });
    on('keyup', (e) => {
      this.keys.delete(e.code);
      // Firefox clicks a focused button on Space keyup.
      if (this.driving && HOLD_KEYS[e.code]) e.preventDefault();
    });
    on('blur', () => this.releaseAll());
    on('pointerdown', (e) => {
      if (e.pointerType === 'touch') this.setTouch();
    });
    this.touch = window.matchMedia('(pointer: coarse)').matches;
  }

  private setTouch(): void {
    if (this.touch) return;
    this.touch = true;
    this.onTouchMode?.();
  }

  onAction(fn: (a: Action) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Also used by on-screen buttons, so touch and keys share one path. */
  fire(a: Action): void {
    for (const l of this.listeners) l(a);
  }

  /** Press-and-hold binding for a touch button, with haptic and visual feedback. */
  bindHold(el: HTMLElement, action: Hold): () => void {
    const ids = new Set<number>();
    const down = (e: PointerEvent) => {
      e.preventDefault();
      ids.add(e.pointerId);
      this.holds.add(action);
      el.dataset.pressed = 'true';
      navigator.vibrate?.(10);
      // Keep the press if the thumb slides off the button.
      if (el.hasPointerCapture(e.pointerId) || e.isTrusted) el.setPointerCapture(e.pointerId);
    };
    const up = (e: PointerEvent) => {
      ids.delete(e.pointerId);
      if (ids.size) return;
      this.holds.delete(action);
      delete el.dataset.pressed;
    };
    const events = ['pointerup', 'pointercancel', 'lostpointercapture'] as const;
    el.addEventListener('pointerdown', down);
    for (const t of events) el.addEventListener(t, up);
    return () => {
      el.removeEventListener('pointerdown', down);
      for (const t of events) el.removeEventListener(t, up);
      this.holds.delete(action);
    };
  }

  releaseAll(): void {
    this.keys.clear();
    this.holds.clear();
    this.stick.release();
  }

  private readPad(): void {
    const p = this.pad;
    Object.assign(p, { steer: 0, throttle: 0, brake: 0, handbrake: false, horn: false });
    const g = navigator.getGamepads?.().find((x) => x?.connected && x.mapping === 'standard');
    if (!g) return;
    p.steer = shape(g.axes[0] ?? 0, 0.1, 1.5);
    p.throttle = g.buttons[7]?.value ?? 0;
    p.brake = g.buttons[6]?.value ?? 0;
    p.handbrake = !!g.buttons[0]?.pressed;
    p.horn = !!g.buttons[10]?.pressed;
    const map: Record<number, Action> = { 1: 'door', 2: 'engine', 3: 'camera', 8: 'reset', 9: 'pause', 13: 'lights' };
    for (const [i, a] of Object.entries(map)) {
      const now = !!g.buttons[+i]?.pressed;
      if (now && !this.padButtons[+i]) this.fire(a);
      this.padButtons[+i] = now;
    }
  }

  update(dt: number): void {
    this.readPad();
    const c = this.controls;
    if (!this.driving) {
      Object.assign(c, { steer: 0, throttle: 0, brake: 0, handbrake: false, horn: false });
      return;
    }
    const held = (h: string) => [...this.keys].some((k) => HOLD_KEYS[k] === h);
    const { stick, pad } = this;

    // Keys are on/off, so ease them; analogue devices pass straight through.
    const keySteer = (held('right') ? 1 : 0) - (held('left') ? 1 : 0);
    const analogue = Math.abs(stick.x) > Math.abs(pad.steer) ? stick.x : pad.steer;
    if (keySteer !== 0) c.steer = approach(c.steer, keySteer, dt * (Math.sign(keySteer) === Math.sign(c.steer) ? 3.4 : 7));
    else c.steer = damp(c.steer, analogue, analogue === 0 ? 11 : 22, dt);

    const gas = held('throttle') || this.holds.has('throttle') ? 1 : Math.max(pad.throttle, stick.y, 0);
    const brk = held('brake') || this.holds.has('brake') ? 1 : Math.max(pad.brake, -stick.y, 0);
    c.throttle = approach(c.throttle, gas, dt * (gas > c.throttle ? 3.6 : 9));
    c.brake = approach(c.brake, brk, dt * (brk > c.brake ? 5 : 10));
    c.handbrake = held('handbrake') || this.holds.has('handbrake') || pad.handbrake;
    c.horn = held('horn') || this.holds.has('horn') || pad.horn;
  }

  dispose(): void {
    for (const f of this.cleanup) f();
    this.listeners.clear();
  }
}
