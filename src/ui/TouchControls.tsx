import { useEffect, useRef, type ReactNode } from 'react';
import type { GameManager } from '../game/core/GameManager';
import type { UiState } from '../game/core/store';
import type { Hold } from '../game/input/InputManager';
import { BrakeIcon, CameraIcon, DoorIcon, EngineIcon, HornIcon, ResetIcon } from './icons';

/** Floating thumb-stick; positions are written straight to the DOM while dragging. */
function Stick({ game }: { game: GameManager }) {
  const zone = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const knob = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const { stick } = game.input;
    stick.onChange = ({ active, baseX, baseY, knobX, knobY }) => {
      const r = ring.current;
      if (!r || !knob.current) return;
      r.dataset.active = String(active);
      r.dataset.idle = String(!active);
      r.style.left = active ? `${baseX}px` : '';
      r.style.top = active ? `${baseY}px` : '';
      r.style.bottom = active ? 'auto' : '';
      r.style.setProperty('--gas', String(Math.max(0, stick.y)));
      r.style.setProperty('--brk', String(Math.max(0, -stick.y)));
      knob.current.style.transform = `translate(${knobX}px, ${knobY}px)`;
    };
    const detach = stick.attach(zone.current!);
    return () => {
      detach();
      stick.onChange = null;
    };
  }, [game]);
  return (
    <div ref={zone} className="stick-zone" role="application" aria-label="Steering and throttle stick">
      <div ref={ring} className="stick-ring" data-idle="true">
        <div ref={knob} className="stick-knob" />
      </div>
    </div>
  );
}

function HoldButton({ game, action, label, className = '', children }: { game: GameManager; action: Hold; label: string; className?: string; children?: ReactNode }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => game.input.bindHold(ref.current!, action), [game, action]);
  return (
    <button ref={ref} type="button" className={`touch-btn ${className}`}>
      {children}
      {label}
    </button>
  );
}

/**
 * On-screen controls. Buttons follow the situation: engine and doors only appear
 * when the car is stopped, reset only when it is off the road or stuck.
 */
export function TouchControls({ game, ui }: { game: GameManager; ui: UiState }) {
  const tap = (fn: () => void) => ({
    onPointerDown: () => navigator.vibrate?.(8),
    onClick: fn,
  });
  const engineOff = ui.engine === 'off';
  const stranded = ui.hint.includes('Reset');
  return (
    <div className="touch">
      <Stick game={game} />
      <div className="touch-right">
        <div className="col-span-2 flex gap-2.5">
          {stranded && (
            <button type="button" className="touch-btn" {...tap(() => game.input.fire('reset'))}>
              <ResetIcon />
              Reset
            </button>
          )}
          {ui.stopped && (
            <button type="button" className="touch-btn" {...tap(() => game.input.fire('door'))}>
              <DoorIcon />
              {ui.doors.includes('FL') ? 'Shut door' : 'Door'}
            </button>
          )}
          {(ui.stopped || engineOff) && (
            <button type="button" className={`touch-btn ${engineOff ? 'go wide' : 'wide'}`} {...tap(() => game.input.fire('engine'))}>
              <EngineIcon />
              {engineOff ? 'Engine' : 'Engine off'}
            </button>
          )}
          {!ui.stopped && (
            <>
              <button type="button" className="touch-btn" {...tap(() => game.input.fire('camera'))}>
                <CameraIcon />
                View
              </button>
              <HoldButton game={game} action="horn" label="Horn">
                <HornIcon />
              </HoldButton>
            </>
          )}
        </div>
        <HoldButton game={game} action="handbrake" label="Handbrake" className="wide">
          <BrakeIcon />
        </HoldButton>
        <HoldButton game={game} action="brake" label="Brake" className="touch-pedal" />
      </div>
    </div>
  );
}
