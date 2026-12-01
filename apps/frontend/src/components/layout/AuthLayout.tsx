import { motion, useReducedMotion } from 'framer-motion';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { fadeUp, reducedFade, staggerContainer } from '../../lib/motion';
import { ThemeToggle } from '../ui/ThemeToggle';

/** Split layout: decorative panel on the left (desktop), form on the right. */
export function AuthLayout({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  const reduce = useReducedMotion();
  const item = reduce ? reducedFade : fadeUp;
  return (
    <div className="grid min-h-screen bg-cream md:grid-cols-2">
      <aside
        aria-hidden
        className="relative hidden overflow-hidden bg-maroon text-white md:flex md:flex-col md:justify-between md:p-12"
        style={{
          backgroundImage:
            'radial-gradient(circle at 1px 1px, rgba(255,255,255,.12) 1px, transparent 0), linear-gradient(160deg, rgba(0,0,0,.0), rgba(0,0,0,.25))',
          backgroundSize: '22px 22px, 100% 100%',
        }}
      >
        <span className="font-display text-3xl font-semibold">CanteenQ</span>
        <div>
          <p className="font-display text-5xl leading-tight">Skip the queue.</p>
          <p className="font-display text-5xl leading-tight text-saffron">Savour the moment.</p>
          <div className="mt-6 h-[5px] w-24 border-y border-white/40" />
        </div>
        <p className="text-sm text-white/80">Preorder, pick a window, collect when it is ready.</p>
      </aside>

      <main className="flex flex-col px-6 py-8 md:px-16">
        <div className="mb-8 flex items-center justify-between">
          <Link to="/" className="font-display text-2xl font-semibold text-maroon md:invisible">
            CanteenQ
          </Link>
          <ThemeToggle />
        </div>
        <motion.div
          className="mx-auto my-auto w-full max-w-md"
          variants={staggerContainer}
          initial="hidden"
          animate="show"
        >
          <motion.h1 variants={item} className="text-4xl text-ink">
            {title}
          </motion.h1>
          <motion.div variants={item} className="double-rule mt-3 w-24" aria-hidden />
          <motion.p variants={item} className="mt-4 text-ink-soft">
            {subtitle}
          </motion.p>
          <motion.div variants={item} className="mt-8">
            {children}
          </motion.div>
        </motion.div>
      </main>
    </div>
  );
}
