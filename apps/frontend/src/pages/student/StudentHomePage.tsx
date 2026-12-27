import { motion, useReducedMotion } from 'framer-motion';
import { ArrowRight, CalendarClock, Clock3, Receipt, UtensilsCrossed } from 'lucide-react';
import { Link } from 'react-router-dom';
import { listStudentOutlets } from '../../features/catalog/api';
import { useOutlets } from '../../features/catalog/hooks';
import { useMyOrders, useOrder } from '../../features/orders/hooks';
import { OrderStatusStepper } from '../../features/orders/OrderStatusStepper';
import { isInFlight, isKitchenLive } from '../../features/orders/types';
import { formatClock } from '../../features/slots/types';
import { fadeUp, staggerContainer } from '../../lib/motion';
import { useAuthStore } from '../../store/auth';

const canteenPhotos: Record<string, string> = {
  'd-cafe': '/menu-photos/veg-sandwich.webp',
  'tower-mess': '/menu-photos/masala-dosa.webp',
  'sketch-cafe': '/menu-photos/veg-biryani.webp',
};

const shortcuts = [
  { to: '/app/slots', title: 'See pickup times', Icon: CalendarClock },
  { to: '/app/profile', title: 'Order history', Icon: Receipt },
];

export function StudentHomePage() {
  const user = useAuthStore((s) => s.user);
  const reduce = useReducedMotion();
  const { outlets, status } = useOutlets(listStudentOutlets);
  const { orders } = useMyOrders(1, 10);
  const recent = orders.find((order) => isKitchenLive(order.status) || isInFlight(order.status));
  const live = useOrder(recent?.id ?? null);
  const order = live.notFound ? null : (live.order ?? recent);

  return (
    <section aria-labelledby="student-home" className="space-y-7">
      <div className="relative isolate grid overflow-hidden rounded-[1.6rem] bg-[#25151a] text-white md:grid-cols-[1.15fr_1fr]">
        <div className="relative z-10 flex flex-col items-start justify-center px-6 py-9 sm:px-10 md:min-h-[330px] md:py-12">
          <span className="mb-4 inline-flex items-center gap-2 text-sm font-medium text-[#f5c374]">
            <UtensilsCrossed size={16} aria-hidden />
            Campus dining
          </span>
          <h1 id="student-home" className="break-words text-4xl text-white sm:text-5xl">
            {user ? `Hello, ${user.name}` : 'Hello'}
          </h1>
          <p className="mt-4 max-w-sm text-base text-[#ead8d5]">
            Choose a canteen, find something you like, and pick a time to collect it.
          </p>
          <Link
            to="/app/menu"
            className="group mt-6 inline-flex min-h-[48px] items-center gap-3 rounded-full bg-[#f5c374] px-5 py-2 text-sm font-semibold text-[#25151a] transition-colors hover:bg-[#ffda9e] focus-visible:outline-white"
          >
            Browse the menu
            <ArrowRight
              size={17}
              aria-hidden
              className="motion-safe:transition-transform motion-safe:group-hover:translate-x-1"
            />
          </Link>
        </div>
        <div aria-hidden className="relative h-44 overflow-hidden md:h-auto">
          <motion.img
            src="/menu-photos/masala-dosa.webp"
            alt=""
            className="absolute inset-0 size-full object-cover object-center"
            initial={reduce ? false : { scale: 1.06 }}
            animate={{ scale: 1 }}
            transition={{ duration: 0.55, ease: 'easeOut' }}
          />
          <span className="absolute inset-0 bg-gradient-to-b from-[#25151a]/70 via-transparent md:bg-gradient-to-r" />
        </div>
      </div>

      {order && (
        <section aria-labelledby="active-order" className="card space-y-4 p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="active-order" className="text-2xl">
              Your order{order.tokenNumber === null ? '' : ` · Token ${order.tokenNumber}`}
            </h2>
            <Link
              to={`/app/orders/${order.id}`}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-control border border-line px-3 text-sm font-semibold text-maroon hover:border-maroon"
            >
              View order <ArrowRight size={16} aria-hidden />
            </Link>
          </div>
          <OrderStatusStepper status={order.status} />
        </section>
      )}

      <section aria-labelledby="campus-canteens" className="space-y-3">
        <h2 id="campus-canteens" className="text-2xl">
          Choose a canteen
        </h2>
        {status === 'loading' && (
          <div role="status" aria-label="Loading canteens" className="skeleton h-44 w-full" />
        )}
        {status === 'error' && (
          <p role="status" className="text-sm text-ink-soft">
            Canteens couldn’t load. Open the menu to try again.
          </p>
        )}
        {status === 'ready' && outlets.length === 0 && (
          <p className="text-sm text-ink-soft">No canteens are accepting orders right now.</p>
        )}
        {outlets.length > 0 && (
          <motion.ul
            className="grid gap-4 sm:grid-cols-3"
            variants={reduce ? undefined : staggerContainer}
            initial={reduce ? false : 'hidden'}
            animate="show"
          >
            {outlets.map((outlet) => (
              <motion.li key={outlet.id} variants={reduce ? undefined : fadeUp}>
                <Link
                  to={`/app/menu?canteen=${encodeURIComponent(outlet.id)}`}
                  className="group relative isolate flex min-h-44 flex-col justify-end overflow-hidden rounded-card bg-[#25151a] p-4 text-white shadow-card focus-visible:outline-maroon"
                >
                  <img
                    src={canteenPhotos[outlet.id]}
                    alt=""
                    loading="lazy"
                    className="absolute inset-0 -z-20 size-full object-cover motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:scale-105"
                  />
                  <span
                    aria-hidden
                    className="absolute inset-0 -z-10 bg-gradient-to-t from-[#1a1114] from-5% via-[#1a1114]/75 via-40% to-transparent"
                  />
                  <span className="flex items-center justify-between gap-2 text-xl font-semibold">
                    {outlet.name}
                    <ArrowRight
                      size={19}
                      aria-hidden
                      className="shrink-0 motion-safe:transition-transform motion-safe:group-hover:translate-x-1"
                    />
                  </span>
                  <span className="mt-1 flex items-center gap-2 text-sm text-[#f1e2df]">
                    <Clock3 size={14} aria-hidden className="shrink-0" />
                    {formatClock(outlet.openTime)}–{formatClock(outlet.closeTime)}
                  </span>
                </Link>
              </motion.li>
            ))}
          </motion.ul>
        )}
      </section>

      <nav aria-label="Quick links" className="grid gap-3 sm:grid-cols-2">
        {shortcuts.map(({ to, title, Icon }) => (
          <Link
            key={to}
            to={to}
            className="card group flex min-h-[60px] items-center gap-3 px-4 py-3 text-sm font-semibold transition-colors hover:border-maroon"
          >
            <span className="grid size-9 place-items-center rounded-full bg-cream text-maroon">
              <Icon aria-hidden size={19} />
            </span>
            {title}
            <ArrowRight
              aria-hidden
              size={17}
              className="ml-auto text-maroon motion-safe:transition-transform motion-safe:group-hover:translate-x-1"
            />
          </Link>
        ))}
      </nav>
    </section>
  );
}
