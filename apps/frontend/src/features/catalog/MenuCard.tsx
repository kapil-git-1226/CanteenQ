import { motion, useReducedMotion } from 'framer-motion';
import { Clock, UtensilsCrossed } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Badge } from '../../components/ui/Badge';
import { fadeUp, reducedFade } from '../../lib/motion';
import { formatPrice, isOrderable, isSoldOut, lowStockCount, type MenuItem } from './types';

function VegMark({ isVeg }: { isVeg: boolean }) {
  const tone = isVeg ? 'border-olive' : 'border-terracotta';
  const dot = isVeg ? 'bg-olive' : 'bg-terracotta';
  return (
    <span
      role="img"
      aria-label={isVeg ? 'Vegetarian' : 'Non-vegetarian'}
      className={`inline-flex h-4 w-4 shrink-0 items-center justify-center border-2 ${tone}`}
    >
      <span className={`h-2 w-2 rounded-pill ${dot}`} />
    </span>
  );
}

function ItemImage({ src }: { src: string | null }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return (
      <div className="flex h-full w-full items-center justify-center text-ink-soft" aria-hidden>
        <UtensilsCrossed size={32} />
      </div>
    );
  }
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
      className="h-full w-full object-cover"
    />
  );
}

export interface MenuCardProps {
  item: MenuItem;
  /** Role-specific controls (edit, stock, availability) rendered under the details. */
  children?: ReactNode;
}

/** One dish. Sold-out and switched-off items stay visible but muted, with an explicit label. */
export function MenuCard({ item, children }: MenuCardProps) {
  const reduce = useReducedMotion();
  const orderable = isOrderable(item);
  const status = !item.isAvailable ? 'Unavailable' : isSoldOut(item) ? 'Sold out' : null;
  const low = lowStockCount(item);

  return (
    <motion.li
      variants={reduce ? reducedFade : fadeUp}
      whileHover={reduce || !orderable ? undefined : { y: -3 }}
      transition={{ duration: 0.2 }}
      data-sold-out={orderable ? undefined : 'true'}
      className="card flex flex-col overflow-hidden"
    >
      <div className="relative aspect-[4/3] w-full shrink-0 overflow-hidden bg-line">
        <div className={`absolute inset-0 ${orderable ? '' : 'opacity-50 grayscale'}`}>
          <ItemImage key={item.imageUrl} src={item.imageUrl} />
        </div>
        {status && (
          <span className="absolute inset-0 flex items-center justify-center bg-ink/40 text-lg font-semibold uppercase tracking-wide text-white">
            {status}
          </span>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-2 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2">
            <span className="mt-1">
              <VegMark isVeg={item.isVeg} />
            </span>
            <h3 className="text-lg font-semibold leading-snug">{item.name}</h3>
          </div>
          <p className="shrink-0 text-lg font-semibold text-maroon">
            {formatPrice(item.pricePaise)}
          </p>
        </div>
        {item.description && (
          <p className="line-clamp-2 text-sm text-ink-soft">{item.description}</p>
        )}
        <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
          <Badge>{item.category}</Badge>
          <Badge>
            <Clock aria-hidden size={12} />
            {item.prepTimeMins} min
          </Badge>
          {low !== null && <Badge tone="warning">Only {low} left</Badge>}
        </div>
        {children}
      </div>
    </motion.li>
  );
}
