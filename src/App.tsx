import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { GameManager } from './game/core/GameManager';
import { PauseDialog, ResultsDialog } from './ui/Dialogs';
import { Hud } from './ui/Hud';
import { Menu, Wordmark } from './ui/Menu';
import { TouchControls } from './ui/TouchControls';

const NO_WEBGL = 'This game needs WebGL 2. Turn on hardware acceleration in your browser settings, or try a current version of Chrome, Edge, Firefox or Safari.';

function Message({ title, text }: { title: string; text: string }) {
  return (
    <div className="absolute inset-0 z-30 grid place-items-center bg-tar p-6">
      <div className="max-w-[34rem]">
        <Wordmark />
        <h2 className="mt-6 text-2xl font-bold">{title}</h2>
        <p className="mt-2 text-lg leading-snug text-white/85">{text}</p>
        <button type="button" className="btn mt-5" onClick={() => location.reload()}>
          Reload
        </button>
      </div>
    </div>
  );
}

/** Progress drawn as lane markings being painted down a road. */
function Loading({ progress, label }: { progress: number; label: string }) {
  return (
    <div className="absolute inset-0 z-30 grid place-items-center bg-tar p-6">
      <div className="w-full max-w-[22rem]">
        <Wordmark />
        <div
          className="mt-8 h-2 w-full"
          role="progressbar"
          aria-label="Loading"
          aria-valuenow={Math.round(progress * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
          style={{
            background: 'repeating-linear-gradient(90deg, var(--color-paint) 0 26px, transparent 26px 44px)',
            maskImage: `linear-gradient(90deg, #000 ${progress * 100}%, rgb(0 0 0 / 0.16) ${progress * 100}%)`,
          }}
        />
        <p className="mt-3 text-lg text-white/85">{label}</p>
      </div>
    </div>
  );
}

function Interface({ game }: { game: GameManager }) {
  const ui = useSyncExternalStore(game.store.subscribe, game.store.get);
  const tip = useRef<HTMLParagraphElement>(null);

  // The door tooltip follows the pointer, so it is moved directly.
  useEffect(() => {
    game.onHover = (h) => {
      const el = tip.current;
      if (!el) return;
      el.hidden = !h;
      if (h) {
        el.textContent = h.label;
        el.style.transform = `translate(${h.x + 16}px, ${h.y + 14}px)`;
      }
    };
    return () => {
      game.onHover = null;
    };
  }, [game]);

  if (ui.phase === 'error') return <Message title="Something went wrong" text={ui.error} />;
  if (ui.phase === 'loading') return <Loading {...ui.loading} />;
  return (
    <>
      {ui.phase === 'menu' && <Menu game={game} ui={ui} />}
      {ui.phase === 'driving' && <Hud game={game} ui={ui} />}
      {ui.phase === 'driving' && ui.touch && <TouchControls game={game} ui={ui} />}
      {ui.phase === 'paused' && <PauseDialog game={game} ui={ui} />}
      {(ui.phase === 'complete' || ui.phase === 'failed') && <ResultsDialog game={game} ui={ui} />}
      <p ref={tip} hidden className="pointer-events-none absolute top-0 left-0 z-10 rounded-md bg-tar/90 px-2.5 pt-1 pb-0.5 text-[0.95rem] font-semibold whitespace-nowrap" />
    </>
  );
}

/** React hosts the canvas and the overlays; everything in motion lives in GameManager. */
export default function App() {
  const host = useRef<HTMLDivElement>(null);
  const [game, setGame] = useState<GameManager | null>(null);
  const [unsupported, setUnsupported] = useState(false);

  useEffect(() => {
    const el = host.current!;
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-label', 'Driving view');
    el.prepend(canvas);
    let g: GameManager;
    try {
      g = new GameManager(el, canvas);
    } catch (e) {
      console.error(e);
      setUnsupported(true);
      return () => canvas.remove();
    }
    setGame(g);
    g.load().catch((e: Error) => {
      if (e.message === 'disposed') return;
      console.error(e);
      g.store.set({ phase: 'error', error: `The game could not finish loading (${e.message}). Reloading usually fixes it.` });
    });
    return () => {
      g.dispose();
      canvas.remove();
      setGame(null);
    };
  }, []);

  return (
    <main ref={host} className="stage">
      {unsupported && <Message title="No WebGL 2" text={NO_WEBGL} />}
      {game && <Interface game={game} />}
    </main>
  );
}
