import { useId, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Switch } from '../../components/ui/Switch';
import { toApiError } from '../../lib/api';
import { setAvailability, setStockLimit } from './api';
import { parseStockInput } from './schemas';
import type { MenuItem } from './types';

function remainingText(item: MenuItem): string {
  if (item.dailyStockLimit === null) return 'Unlimited stock';
  const left = item.todayAvailable;
  return typeof left === 'number'
    ? `${left} left today (limit ${item.dailyStockLimit})`
    : `Limit ${item.dailyStockLimit}`;
}

/**
 * Staff controls for one dish: switch it on or off and set today's stock limit. The server
 * enforces that the limit cannot drop below what is already held or ordered; its message is shown.
 */
export function StockControls({ item, onChanged }: { item: MenuItem; onChanged: () => void }) {
  const inputId = useId();
  const [limit, setLimit] = useState(
    item.dailyStockLimit === null ? '' : String(item.dailyStockLimit),
  );
  const [busy, setBusy] = useState<'availability' | 'stock' | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  async function toggle(next: boolean) {
    setBusy('availability');
    setMessage(null);
    try {
      await setAvailability(item.id, next);
      onChanged();
    } catch (err) {
      setMessage({ tone: 'error', text: toApiError(err).message });
    } finally {
      setBusy(null);
    }
  }

  async function saveStock() {
    const parsed = parseStockInput(limit);
    if (!parsed.ok) {
      setMessage({ tone: 'error', text: 'Enter a whole number up to 10000, or leave empty.' });
      return;
    }
    setBusy('stock');
    setMessage(null);
    try {
      await setStockLimit(item.id, parsed.value);
      setMessage({ tone: 'ok', text: 'Stock updated.' });
      onChanged();
    } catch (err) {
      setMessage({ tone: 'error', text: toApiError(err).message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mt-2 space-y-3 border-t border-line pt-3">
      <p className="text-sm text-ink-soft">{remainingText(item)}</p>
      <Switch
        label={`Available: ${item.name}`}
        checked={item.isAvailable}
        disabled={busy !== null}
        onChange={(next) => void toggle(next)}
      />
      <div className="flex items-end gap-2">
        <div className="flex-1 space-y-1">
          <label htmlFor={inputId} className="block text-sm font-medium text-ink">
            {`Today's limit for ${item.name}`}
          </label>
          <input
            id={inputId}
            inputMode="numeric"
            value={limit}
            placeholder="Unlimited"
            onChange={(e) => setLimit(e.target.value)}
            className="min-h-[44px] w-full rounded-control border border-line bg-paper px-3 text-base text-ink focus:border-maroon"
          />
        </div>
        <Button variant="secondary" loading={busy === 'stock'} onClick={() => void saveStock()}>
          Update
        </Button>
      </div>
      {message && (
        <p
          role={message.tone === 'error' ? 'alert' : 'status'}
          className={`text-sm ${message.tone === 'error' ? 'text-terracotta' : 'text-olive'}`}
        >
          {message.text}
        </p>
      )}
    </div>
  );
}
