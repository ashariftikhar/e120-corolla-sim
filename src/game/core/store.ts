import type { QualityId } from '../config';
import type { DriveStats, Popup } from '../gameplay/ScoreSystem';
import type { DoorId } from '../vehicle/rig';
import type { CameraMode } from '../render/CameraRig';

export type Phase = 'loading' | 'menu' | 'driving' | 'paused' | 'complete' | 'failed' | 'error';

export interface Results {
  won: boolean;
  reason: 'finished' | 'time' | 'wrecked';
  score: number;
  best: number;
  record: boolean;
  timeLeft: number;
  condition: number;
  gates: number;
  gatesTotal: number;
  stats: DriveStats;
}

/** Everything the React layer shows. Updated a few times a second, never per frame. */
export interface UiState {
  phase: Phase;
  loading: { progress: number; label: string };
  error: string;
  level: number;
  unlocked: number;
  best: number[];
  paint: string;
  quality: QualityId;
  muted: boolean;
  touch: boolean;
  camera: CameraMode;
  timeLeft: number;
  clockRunning: boolean;
  score: number;
  multiplier: number;
  precision: number;
  gate: { index: number; total: number; title: string; distance: number; required: number } | null;
  engine: 'off' | 'cranking' | 'on';
  gear: string;
  kmh: number;
  stopped: boolean;
  condition: number;
  doors: DoorId[];
  lights: boolean;
  handbrake: boolean;
  abs: boolean;
  stability: boolean;
  hint: string;
  popups: Popup[];
  results: Results | null;
}

export class Store {
  private state: UiState;
  private readonly subs = new Set<() => void>();

  constructor(initial: UiState) {
    this.state = initial;
  }

  get = (): UiState => this.state;

  set(patch: Partial<UiState>): void {
    let changed = false;
    for (const k of Object.keys(patch) as (keyof UiState)[]) {
      if (!same(this.state[k], patch[k])) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    this.state = { ...this.state, ...patch };
    for (const f of this.subs) f();
  }

  subscribe = (f: () => void): (() => void) => {
    this.subs.add(f);
    return () => this.subs.delete(f);
  };
}

/** Cheap structural check so identical HUD snapshots do not re-render React. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => Object.is(x[k], y[k]));
}
