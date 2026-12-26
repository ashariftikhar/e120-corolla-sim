import type { QualityId } from '../game/config';
import type { GameManager } from '../game/core/GameManager';
import type { UiState } from '../game/core/store';
import { cn } from '../utils/cn';
import { SoundIcon } from './icons';

const QUALITIES: { id: QualityId; label: string }[] = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
];

export function Settings({ game, ui }: { game: GameManager; ui: UiState }) {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
      <fieldset className="flex items-center gap-2">
        <legend className="sr-only">Graphics quality</legend>
        <span className="text-white/75" aria-hidden="true">
          Graphics
        </span>
        <span className="flex overflow-hidden rounded-lg">
          {QUALITIES.map((q) => (
            <button
              key={q.id}
              type="button"
              aria-pressed={ui.quality === q.id}
              onClick={() => ui.quality !== q.id && game.setQuality(q.id)}
              className={cn('min-h-10 cursor-pointer px-3 pt-1 font-semibold', ui.quality === q.id ? 'bg-paint text-tar' : 'bg-white/12 hover:bg-white/22')}
            >
              {q.label}
            </button>
          ))}
        </span>
      </fieldset>
      <button type="button" className="flex min-h-10 cursor-pointer items-center gap-2 pt-0.5 font-semibold hover:underline" aria-pressed={!ui.muted} onClick={() => game.setMuted(!ui.muted)}>
        <SoundIcon off={ui.muted} />
        Sound {ui.muted ? 'off' : 'on'}
      </button>
    </div>
  );
}
