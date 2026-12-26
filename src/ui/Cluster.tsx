import { useEffect, useRef } from 'react';
import type { GameManager } from '../game/core/GameManager';
import type { UiState } from '../game/core/store';
import { cn } from '../utils/cn';
import { BatteryIcon, BrakeIcon, DoorIcon, EngineIcon, LampIcon, SkidIcon } from './icons';

const SWEEP = 260;
const angle = (v: number, max: number) => -SWEEP / 2 + Math.min(1, Math.max(0, v / max)) * SWEEP;
const at = (cx: number, cy: number, r: number, deg: number) => {
  const a = ((deg - 90) * Math.PI) / 180;
  return [cx + Math.cos(a) * r, cy + Math.sin(a) * r] as const;
};

function Dial({ cx, cy, r, max, step, minor, label, red = Infinity }: { cx: number; cy: number; r: number; max: number; step: number; minor: number; label: (v: number) => string; red?: number }) {
  const ticks = [];
  for (let v = 0; v <= max; v += minor) {
    const big = v % step === 0;
    const a = angle(v, max);
    const [x1, y1] = at(cx, cy, r, a);
    const [x2, y2] = at(cx, cy, r - (big ? 8 : 4.5), a);
    ticks.push(<line key={v} x1={x1} y1={y1} x2={x2} y2={y2} stroke={v >= red ? '#ff5a45' : '#f5f7f5'} strokeWidth={big ? 2 : 1} />);
    if (big) {
      const [tx, ty] = at(cx, cy, r - (r > 70 ? 17 : 14.5), a);
      ticks.push(
        <text key={`t${v}`} x={tx} y={ty + 3.6} textAnchor="middle" fontSize={r > 70 ? 10.5 : 9} fontWeight="600" fill="#f5f7f5">
          {label(v)}
        </text>,
      );
    }
  }
  return <>{ticks}</>;
}

const LAMPS = [
  { key: 'battery', label: 'Ignition', Icon: BatteryIcon, on: (s: UiState) => s.engine !== 'on', color: 'text-[#ff5a45]' },
  { key: 'engine', label: 'Car damaged', Icon: EngineIcon, on: (s: UiState) => s.condition < 0.55, color: 'text-amber' },
  { key: 'brake', label: 'Parking brake', Icon: BrakeIcon, on: (s: UiState) => s.handbrake, color: 'text-[#ff5a45]' },
  { key: 'door', label: 'Door open', Icon: DoorIcon, on: (s: UiState) => s.doors.length > 0, color: 'text-[#ff5a45]' },
  { key: 'skid', label: 'Traction or stability control working', Icon: SkidIcon, on: (s: UiState) => s.abs || s.stability, color: 'text-amber' },
  { key: 'lamp', label: 'Headlights on', Icon: LampIcon, on: (s: UiState) => s.lights, color: 'text-[#4be08f]' },
];

function TellTales({ ui, className }: { ui: UiState; className?: string }) {
  return (
    <ul className={cn('flex gap-2', className)}>
      {LAMPS.map(({ key, label, Icon, on, color }) => {
        const lit = on(ui);
        return (
          <li key={key} className={lit ? color : 'text-white/15'} title={label}>
            <Icon width={19} height={19} />
            {lit && <span className="sr-only">{label}</span>}
          </li>
        );
      })}
    </ul>
  );
}

/** Desktop: the E120's own dials. Needles move every frame without re-rendering. */
export function Cluster({ game, ui }: { game: GameManager; ui: UiState }) {
  const speed = useRef<SVGGElement>(null);
  const rpm = useRef<SVGGElement>(null);
  useEffect(() => {
    let s = 0;
    let r = 0;
    const f = (v: { kmh: number; rpm: number }) => {
      s += (v.kmh - s) * 0.25;
      r += (v.rpm - r) * 0.3;
      speed.current?.setAttribute('transform', `rotate(${angle(s, 220).toFixed(2)} 200 98)`);
      rpm.current?.setAttribute('transform', `rotate(${angle(r, 8000).toFixed(2)} 56 122)`);
    };
    game.frameListeners.add(f);
    return () => void game.frameListeners.delete(f);
  }, [game]);

  return (
    <div className="board px-3 pt-2 pb-2.5">
      <svg viewBox="0 0 292 186" className="block w-full" role="img" aria-label={`${ui.kmh} kilometres per hour`}>
        <Dial cx={56} cy={122} r={50} max={8000} step={1000} minor={500} label={(v) => String(v / 1000)} red={6500} />
        <Dial cx={200} cy={98} r={87} max={220} step={20} minor={10} label={String} />
        <text x={56} y={152} textAnchor="middle" fontSize="7.5" fill="#a3aab0">
          ×1000 r/min
        </text>
        <text x={200} y={137} textAnchor="middle" fontSize="27" fontWeight="750" fill="#f5f7f5">
          {ui.kmh}
        </text>
        <text x={200} y={148} textAnchor="middle" fontSize="8.5" fill="#a3aab0">
          km/h
        </text>
        {/* Odometer-style amber display, as on the real cluster. */}
        <rect x={176} y={155} width={48} height={19} rx={2.5} fill="#dd8a2e" />
        <text x={200} y={169.5} textAnchor="middle" fontSize="14" fontWeight="750" fill="#1d1106">
          {ui.gear}
        </text>
        <rect x={28} y={164} width={56} height={17} rx={2.5} fill="#dd8a2e" />
        <text x={56} y={176.5} textAnchor="middle" fontSize="10.5" fontWeight="700" fill="#1d1106">
          Car {Math.round(ui.condition * 100)}%
        </text>
        <g ref={rpm} transform="rotate(-130 56 122)">
          <path d="M54.800 128 56 78 57.200 128z" fill="#ff4a2e" />
        </g>
        <circle cx={56} cy={122} r={5.5} fill="#1b1e21" stroke="#3a4046" />
        <g ref={speed} transform="rotate(-130 200 98)">
          <path d="M198.500 107 200 21 201.500 107z" fill="#ff4a2e" />
        </g>
        <circle cx={200} cy={98} r={8} fill="#1b1e21" stroke="#3a4046" />
      </svg>
      <TellTales ui={ui} className="mt-1 justify-center" />
    </div>
  );
}

/** Touch: one glanceable number between the thumbs. */
export function CompactCluster({ ui }: { ui: UiState }) {
  return (
    <div className="board flex flex-col items-center px-4 pt-2 pb-1.5">
      <div className="flex items-baseline gap-2">
        <span className="min-w-[2ch] text-right text-[2.6rem] leading-none font-bold">{ui.kmh}</span>
        <span className="text-sm text-white/70">km/h</span>
        <span className="rounded bg-[#dd8a2e] px-2 pt-0.5 text-base font-bold text-[#1d1106]">{ui.gear}</span>
      </div>
      <TellTales ui={ui} className="mt-0.5 gap-1.5" />
    </div>
  );
}
