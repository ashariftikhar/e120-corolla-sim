import { useState } from 'react';
import { PAINTS, getLevel } from '../game/config';
import type { GameManager } from '../game/core/GameManager';
import type { UiState } from '../game/core/store';
import { cn } from '../utils/cn';
import { Controls, Dialog } from './Dialogs';
import { LockIcon } from './icons';
import { Settings } from './Settings';

export const Wordmark = ({ className }: { className?: string }) => (
  <h1 className={cn('plate plate-route w-fit px-6 pt-3.5 pb-1.5 text-[3.4rem] leading-[0.95] font-extrabold tracking-[-0.01em]', className)}>E120</h1>
);

function Levels({ game, ui }: { game: GameManager; ui: UiState }) {
  const count = Math.max(6, ui.unlocked + 2);
  return (
    <ul className="scroll -mr-2 min-h-[6.500rem] flex-1 pr-2" aria-label="Levels">
      {Array.from({ length: count }, (_, i) => {
        const spec = getLevel(i);
        const locked = i > ui.unlocked;
        const on = i === ui.level;
        return (
          <li key={i} className="border-b border-white/12 last:border-0">
            <button
              type="button"
              disabled={locked}
              aria-pressed={on}
              onClick={() => game.selectLevel(i)}
              className={cn(
                'grid w-full grid-cols-[2rem_1fr_auto] items-baseline gap-x-2 rounded-lg px-2.5 pt-2.5 pb-1.5 text-left',
                locked ? 'text-white/45' : 'cursor-pointer hover:bg-white/10',
                on && 'bg-white/14',
              )}
            >
              <span className="text-xl font-extrabold">{i + 1}</span>
              <span className="text-xl font-semibold">{spec.name}</span>
              <span className="text-sm text-white/75">{locked ? <LockIcon width={17} height={17} className="translate-y-0.5" aria-label="Locked" aria-hidden={false} role="img" /> : ui.best[i] ? ui.best[i].toLocaleString('en-GB') : ''}</span>
              {on && <span className="col-span-2 col-start-2 text-[0.975rem] leading-snug text-white/80">{spec.brief}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function Menu({ game, ui }: { game: GameManager; ui: UiState }) {
  const [help, setHelp] = useState(false);
  const paint = PAINTS.find((p) => p.id === ui.paint) ?? PAINTS[0];
  return (
    <div className="menu">
      <div className="shade pointer-events-none absolute inset-0" />
      <section className="menu-main">
        <div className="flex items-center gap-4">
          <Wordmark className="[@media(max-height:560px)]:text-4xl max-sm:text-4xl" />
          <p className="text-xl leading-tight font-semibold">
            Corolla
            <br />
            driving simulator
          </p>
        </div>
        <p className="menu-blurb max-w-[38ch] text-[1.0625rem] leading-snug text-white/85 max-sm:hidden">
          One lap of the lake road, eight checkpoints. Cross each one at the posted speed or faster to win more time. Hold your lane and stay off the barriers to build the multiplier.
        </p>
        <Levels game={game} ui={ui} />
        <div className="flex gap-3">
          <button type="button" className="btn btn-go flex-1" onClick={() => game.start()}>
            Start driving
          </button>
          <button type="button" className="btn min-h-[58px]" onClick={() => setHelp(true)}>
            Controls
          </button>
        </div>
        <Settings game={game} ui={ui} />
      </section>

      <section className="menu-side flex flex-col items-end gap-2" aria-label="Paint">
        <p className="board px-3 pt-1.5 pb-0.5 text-[0.975rem] font-semibold">{paint.name}</p>
        <div className="flex gap-2 max-sm:gap-1.5">
          {PAINTS.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-label={p.name}
              aria-pressed={p.id === ui.paint}
              title={p.name}
              onClick={() => game.setPaint(p.id)}
              className={cn('size-10 cursor-pointer rounded-lg border-2 max-sm:size-9', p.id === ui.paint ? 'border-paint ring-2 ring-tar' : 'border-white/30 hover:border-white/70')}
              style={{ backgroundColor: p.color }}
            />
          ))}
        </div>
        <p className="text-right text-[0.95rem] text-white/90 [text-shadow:0_1px_4px_rgb(0_0_0/0.8)] max-sm:hidden">
          {ui.touch ? 'Tap' : 'Click'} a door or the boot to open it. Drag to walk round.
        </p>
      </section>
      {help && (
        <Dialog title="Controls" onClose={() => setHelp(false)}>
          <Controls touch={ui.touch} />
          <button type="button" className="btn mt-5 w-full" autoFocus onClick={() => setHelp(false)}>
            Close
          </button>
        </Dialog>
      )}
    </div>
  );
}
