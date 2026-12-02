import { Minus, Plus } from 'lucide-react';

export interface QtyStepperProps {
  /** Dish name, used to label the buttons for screen readers. */
  label: string;
  qty: number;
  max: number;
  onChange: (qty: number) => void;
}

const btn =
  'inline-flex h-11 w-11 items-center justify-center rounded-pill border border-line bg-paper text-ink transition-colors hover:border-maroon disabled:cursor-not-allowed disabled:opacity-50';

/** Minus and plus around the current quantity. Minus at 1 removes the line. */
export function QtyStepper({ label, qty, max, onChange }: QtyStepperProps) {
  return (
    <div
      className="inline-flex items-center gap-2"
      role="group"
      aria-label={`Quantity of ${label}`}
    >
      <button
        type="button"
        className={btn}
        aria-label={qty <= 1 ? `Remove ${label}` : `Decrease ${label}`}
        onClick={() => onChange(qty - 1)}
      >
        <Minus aria-hidden size={16} />
      </button>
      <span className="min-w-[2ch] text-center font-semibold" aria-live="polite">
        {qty}
      </span>
      <button
        type="button"
        className={btn}
        aria-label={`Increase ${label}`}
        disabled={qty >= max}
        onClick={() => onChange(qty + 1)}
      >
        <Plus aria-hidden size={16} />
      </button>
    </div>
  );
}
