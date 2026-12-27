import type { Outlet } from './types';

export function OutletSelect({
  outlets,
  outletId,
  onChange,
}: {
  outlets: Outlet[];
  outletId: string;
  onChange: (id: string) => void;
}) {
  const active = outlets.filter((outlet) => outlet.active);
  if (active.length < 2) return null;

  return (
    <label className="block max-w-xs text-sm font-medium">
      Canteen
      <select
        value={outletId}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1 block min-h-[44px] w-full rounded-control border border-line bg-paper px-3 text-ink"
      >
        {active.map((outlet) => (
          <option key={outlet.id} value={outlet.id}>
            {outlet.name}
          </option>
        ))}
      </select>
    </label>
  );
}
