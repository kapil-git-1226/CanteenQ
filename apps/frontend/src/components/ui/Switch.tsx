export interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Accessible name; also rendered as the visible label unless `hideLabel` is set. */
  label: string;
  hideLabel?: boolean;
  disabled?: boolean;
}

/** Touch-friendly on/off switch (44px target) exposed to assistive tech as role="switch". */
export function Switch({
  checked,
  onChange,
  label,
  hideLabel = false,
  disabled = false,
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={hideLabel ? label : undefined}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="inline-flex min-h-[44px] items-center gap-3 text-sm font-medium text-ink disabled:cursor-not-allowed disabled:opacity-60"
    >
      <span
        aria-hidden
        className={`relative inline-block h-6 w-11 shrink-0 rounded-pill border transition-colors ${
          checked ? 'border-olive bg-olive' : 'border-line bg-line'
        }`}
      >
        <span
          className={`absolute top-0.5 h-5 w-5 rounded-pill bg-paper shadow transition-all ${
            checked ? 'left-[22px]' : 'left-0.5'
          }`}
        />
      </span>
      {!hideLabel && <span>{label}</span>}
    </button>
  );
}
