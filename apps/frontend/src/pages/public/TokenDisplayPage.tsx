import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { getDisplayBoard, type DisplayBoard } from '../../features/staff/api';
import { spring } from '../../lib/motion';

const REFRESH_MS = 4_000;

function Column({ title, tokens, tone }: { title: string; tokens: number[]; tone: string }) {
  const reduce = useReducedMotion();
  return (
    <section aria-label={title} className="space-y-4">
      <h2 className="text-3xl md:text-5xl">{title}</h2>
      <ul className="flex flex-wrap gap-4">
        <AnimatePresence initial={false}>
          {tokens.map((t) => (
            <motion.li
              key={t}
              layout={!reduce}
              initial={reduce ? false : { opacity: 0, scale: 0.6 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.6 }}
              transition={reduce ? { duration: 0.1 } : spring}
              className={`rounded-card border-2 px-6 py-3 text-5xl font-semibold md:text-7xl ${tone}`}
            >
              {t}
            </motion.li>
          ))}
        </AnimatePresence>
        {tokens.length === 0 && <li className="text-xl text-ink-soft">None right now</li>}
      </ul>
    </section>
  );
}

/**
 * Public token screen for a counter display (planning.md section 10.4): token numbers being
 * prepared and ready, nothing else. It needs no sign-in and shows no names, items or order ids.
 */
export function TokenDisplayPage() {
  const { outletId = '' } = useParams();
  const [board, setBoard] = useState<DisplayBoard | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ctrl = new AbortController();
    const tick = async () => {
      try {
        const b = await getDisplayBoard(outletId, ctrl.signal);
        if (!stopped) {
          setBoard(b);
          setFailed(false);
        }
      } catch {
        if (!stopped) setFailed(true);
      }
      if (!stopped) timer = setTimeout(() => void tick(), REFRESH_MS);
    };
    void tick();
    return () => {
      stopped = true;
      ctrl.abort();
      if (timer) clearTimeout(timer);
    };
  }, [outletId]);

  return (
    <main className="min-h-screen space-y-10 bg-cream p-6 text-ink md:p-12">
      <h1 className="font-display text-4xl text-maroon md:text-6xl">Your order status</h1>
      {failed && (
        <p role="status" className="text-lg text-terracotta">
          Reconnecting…
        </p>
      )}
      {board ? (
        <div className="grid gap-10 md:grid-cols-2">
          <Column title="Ready" tokens={board.ready} tone="border-olive text-olive" />
          <Column title="Preparing" tokens={board.preparing} tone="border-saffron text-ink" />
        </div>
      ) : (
        <div role="status" aria-label="Loading" className="skeleton h-40 w-full" />
      )}
    </main>
  );
}
