import { useEffect, useId, type ReactNode } from 'react';
import { getLevel } from '../game/config';
import type { GameManager } from '../game/core/GameManager';
import type { UiState } from '../game/core/store';
import { clock } from './Hud';
import { Settings } from './Settings';

export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose?: () => void }) {
  const id = useId();
  useEffect(() => {
    if (!onClose) return;
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <div className="absolute inset-0 z-20 grid place-items-center bg-tar/60 p-3">
      <div role="dialog" aria-modal="true" aria-labelledby={id} className="scroll max-h-full w-full max-w-[27rem] rounded-2xl bg-tar px-6 pt-5 pb-6 shadow-2xl max-sm:px-5">
        <h2 id={id} className="mb-3 text-3xl leading-tight font-bold">
          {title}
        </h2>
        {children}
      </div>
    </div>
  );
}

const KEYS: [string, string][] = [
  ['W A S D or arrows', 'Drive and steer'],
  ['Space', 'Handbrake'],
  ['E', 'Start or stop the engine'],
  ['F', "Driver's door"],
  ['Shift + F', 'All doors'],
  ['B', 'Boot'],
  ['C', 'Change view'],
  ['L', 'Headlights'],
  ['H', 'Horn'],
  ['K', 'Hazard lights'],
  ['R', 'Back on the road (−150)'],
  ['Esc', 'Pause'],
];
const TOUCHES: [string, string][] = [
  ['Left thumb', 'Steer, push up to accelerate, pull down to brake or reverse'],
  ['Brake', 'Brake only, never reverses'],
  ['Handbrake', 'Locks the rear wheels'],
  ['Door, Engine', 'Shown when the car is stopped'],
  ['Tap a door', 'Opens or shuts it'],
  ['Drag the view', 'Look around'],
];

export function Controls({ touch }: { touch: boolean }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5 text-[1.0625rem]">
      {(touch ? TOUCHES : KEYS).map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="font-bold whitespace-nowrap">{k}</dt>
          <dd className="text-white/85">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PauseDialog({ game, ui }: { game: GameManager; ui: UiState }) {
  return (
    <Dialog title="Paused">
      <div className="grid gap-2.5">
        <button type="button" className="btn btn-go" autoFocus onClick={() => game.resume()}>
          Resume
        </button>
        <div className="grid grid-cols-2 gap-2.5">
          <button type="button" className="btn" onClick={() => game.retry()}>
            Restart level
          </button>
          <button type="button" className="btn" onClick={() => game.toMenu()}>
            Quit to menu
          </button>
        </div>
      </div>
      <div className="mt-5">
        <Settings game={game} ui={ui} />
      </div>
      <h3 className="mt-5 mb-2 text-xl font-bold">Controls</h3>
      <Controls touch={ui.touch} />
    </Dialog>
  );
}

const share = (a: number, b: number) => `${Math.round((a / Math.max(b, 0.01)) * 100)}%`;

export function ResultsDialog({ game, ui }: { game: GameManager; ui: UiState }) {
  const r = ui.results;
  if (!r) return null;
  const title = r.won ? `Level ${ui.level + 1} complete` : r.reason === 'time' ? 'Out of time' : 'The car is wrecked';
  const next = getLevel(ui.level + 1);
  const rows: [string, string][] = [
    ['Checkpoints', `${r.gates} of ${r.gatesTotal}`],
    ['In lane', share(r.stats.laneTime, r.stats.time)],
    ['At posted speed', share(r.stats.paceTime, r.stats.time)],
    ['Contacts', String(r.stats.contacts)],
    ['Close passes', String(r.stats.closePasses)],
    ['Best multiplier', `×${r.stats.bestMultiplier.toFixed(1)}`],
    ['Top speed', `${Math.round(r.stats.topSpeed)} km/h`],
    r.won ? ['Time left', clock(r.timeLeft)] : ['Car', `${Math.round(r.condition * 100)}%`],
  ];
  return (
    <Dialog title={title}>
      <p className="flex items-baseline gap-3">
        <span className="text-5xl leading-none font-extrabold">{r.score.toLocaleString('en-GB')}</span>
        <span className="text-lg text-white/80">{r.record ? 'New best' : r.best ? `Best ${r.best.toLocaleString('en-GB')}` : 'points'}</span>
      </p>
      <dl className="mt-4 grid gap-x-6 sm:grid-cols-2">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3 border-b border-white/12 pt-2 pb-1 text-[1.0625rem]">
            <dt className="text-white/75">{k}</dt>
            <dd className="font-bold">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-6 grid gap-2.5">
        {r.won ? (
          <button type="button" className="btn btn-go" autoFocus onClick={() => game.nextLevel()}>
            Next: {next.name}
          </button>
        ) : (
          <button type="button" className="btn btn-go" autoFocus onClick={() => game.retry()}>
            Try again
          </button>
        )}
        <div className="grid grid-cols-2 gap-2.5">
          {r.won && (
            <button type="button" className="btn" onClick={() => game.retry()}>
              Drive it again
            </button>
          )}
          <button type="button" className={`btn ${r.won ? '' : 'col-span-2'}`} onClick={() => game.toMenu()}>
            Menu
          </button>
        </div>
      </div>
    </Dialog>
  );
}
