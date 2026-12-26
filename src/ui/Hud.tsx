import { useEffect, useRef } from 'react';
import type { GameManager } from '../game/core/GameManager';
import type { UiState } from '../game/core/store';
import { cn } from '../utils/cn';
import { Cluster, CompactCluster } from './Cluster';
import { PauseIcon, SoundIcon } from './icons';

export const clock = (t: number) => {
  const s = Math.max(0, Math.ceil(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function Timer({ game, ui }: { game: GameManager; ui: UiState }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let last = '';
    const f = ({ time }: { time: number }) => {
      const t = clock(time);
      if (t !== last && ref.current) ref.current.textContent = last = t;
    };
    game.frameListeners.add(f);
    return () => void game.frameListeners.delete(f);
  }, [game]);
  const low = ui.clockRunning && ui.timeLeft < 10;
  return (
    <div className={cn('hud-time board px-4 pt-2.5 pb-1 max-sm:px-3', low && 'bg-stop')}>
      <span ref={ref} role="timer" className="block text-[2.5rem] leading-[0.9] font-bold max-sm:text-3xl [@media(max-height:480px)]:text-3xl">
        {clock(ui.timeLeft)}
      </span>
      <span className="block text-sm text-white/75">Time left</span>
    </div>
  );
}

/** Next checkpoint, drawn as the sign you are about to drive under. */
function GateSign({ ui }: { ui: UiState }) {
  const g = ui.gate;
  if (!g) return <div className="hud-gate" />;
  const slow = g.distance < 260 && ui.kmh < g.required && ui.clockRunning;
  return (
    <div className="hud-gate plate plate-mandatory flex items-center gap-3 py-2.5 pr-6 pl-3 [@media(max-height:480px)]:py-2">
      <span
        className={cn(
          'grid size-14 shrink-0 place-items-center rounded-full border-[3px] border-paint pt-1 text-2xl font-extrabold [@media(max-height:480px)]:size-11 [@media(max-height:480px)]:text-xl',
          slow ? 'bg-amber text-tar' : 'bg-disc',
        )}
        aria-label={`Minimum speed ${g.required} kilometres per hour`}
      >
        {g.required}
      </span>
      <span className="min-w-[8.500rem] leading-tight">
        <span className="block text-xl font-bold whitespace-nowrap [@media(max-height:480px)]:text-lg">{g.title}</span>
        <span className="flex justify-between gap-4 text-base text-white/85">
          <span>{slow ? 'Too slow' : `${g.distance} m`}</span>
          <span>
            {g.index + 1}/{g.total}
          </span>
        </span>
      </span>
    </div>
  );
}

function Score({ game, ui }: { game: GameManager; ui: UiState }) {
  return (
    <div className="hud-score flex items-start gap-2">
      <div className="board min-w-[7.500rem] px-4 pt-2.5 pb-2 text-right max-sm:min-w-0 max-sm:px-3">
        <span className="block text-[2rem] leading-[0.95] font-bold max-sm:text-2xl [@media(max-height:480px)]:text-2xl">{ui.score.toLocaleString('en-GB')}</span>
        <span className="flex items-center justify-end gap-2 text-sm text-white/80">
          <span className="h-1.5 w-14 overflow-hidden rounded-full bg-white/20" title="Lane position">
            <span className="block h-full rounded-full bg-[#4be08f] transition-[width] duration-200" style={{ width: `${ui.precision * 100}%` }} />
          </span>
          <span className={cn('text-base font-bold', ui.multiplier >= 2 && 'text-amber')}>×{ui.multiplier.toFixed(1)}</span>
        </span>
      </div>
      <div className="pointer-events-auto flex flex-col gap-2">
        <button type="button" className="board grid size-11 cursor-pointer place-items-center hover:bg-tar-lit" onClick={() => game.pause()} aria-label="Pause">
          <PauseIcon />
        </button>
        {!ui.touch && (
          <button type="button" className="board grid size-11 cursor-pointer place-items-center hover:bg-tar-lit" onClick={() => game.setMuted(!ui.muted)} aria-label={ui.muted ? 'Turn sound on' : 'Turn sound off'}>
            <SoundIcon off={ui.muted} />
          </button>
        )}
      </div>
    </div>
  );
}

/** Splits "Press E to…" so the key reads as a key. */
function Hint({ text }: { text: string }) {
  const m = /^(Press|Hold) ([A-Z]) (.*)$/.exec(text);
  return (
    <p className="board px-4 pt-2.5 pb-1.5 text-center text-lg font-semibold max-sm:text-base">
      {m ? (
        <>
          {m[1]} <kbd className="mx-1 inline-block min-w-7 rounded-md bg-paint px-1.5 pt-0.5 text-center font-sans font-extrabold text-tar">{m[2]}</kbd> {m[3]}
        </>
      ) : (
        text
      )}
    </p>
  );
}

export function Hud({ game, ui }: { game: GameManager; ui: UiState }) {
  return (
    <div className="hud" data-touch={ui.touch}>
      <Timer game={game} ui={ui} />
      <GateSign ui={ui} />
      <Score game={game} ui={ui} />
      <div className="hud-pop flex flex-col items-center gap-1.5 pt-1" aria-live="polite">
        {ui.popups.map((p) => (
          <p key={p.id} className={cn('popup rounded-lg px-3.5 pt-1.5 pb-0.5 text-lg font-bold', p.tone === 'good' ? 'bg-route' : p.tone === 'bad' ? 'bg-stop' : 'bg-tar/85')}>
            {p.points !== 0 && <span className="mr-2">{p.points > 0 ? `+${p.points}` : `−${-p.points}`}</span>}
            {p.text}
          </p>
        ))}
      </div>
      <div className="hud-hint" role="status">
        {ui.hint && <Hint text={ui.hint} />}
      </div>
      <div className="hud-cluster">{ui.touch ? <CompactCluster ui={ui} /> : <Cluster game={game} ui={ui} />}</div>
    </div>
  );
}
