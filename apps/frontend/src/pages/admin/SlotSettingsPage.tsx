import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Badge, type BadgeTone } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { Switch } from '../../components/ui/Switch';
import { toApiError } from '../../lib/api';
import { useOutlets } from '../../features/catalog/hooks';
import { generateSlots, patchSlot, updateSlotConfig } from '../../features/slots/api';
import { useSlotConfig, useSlots } from '../../features/slots/hooks';
import {
  formValuesFromConfig,
  parseCapacity,
  slotConfigFormSchema,
  toConfigInput,
  type SlotConfigFormValues,
} from '../../features/slots/schemas';
import {
  CROWD_LABEL,
  formatClock,
  formatWindow,
  type CrowdLevel,
  type Slot,
  type SlotConfig,
} from '../../features/slots/types';

type Notice = { tone: 'ok' | 'error'; text: string } | null;

const CROWD_TONE: Record<CrowdLevel, BadgeTone> = {
  quiet: 'success',
  busy: 'warning',
  crowded: 'danger',
  full: 'neutral',
};

function NoticeLine({ notice }: { notice: Notice }) {
  if (!notice) return null;
  return (
    <p
      role={notice.tone === 'error' ? 'alert' : 'status'}
      className={`text-sm ${notice.tone === 'error' ? 'text-terracotta' : 'text-olive'}`}
    >
      {notice.text}
    </p>
  );
}

function ConfigForm({
  outletId,
  config,
  onSaved,
}: {
  outletId: string;
  config: SlotConfig;
  onSaved: () => void;
}) {
  const [notice, setNotice] = useState<Notice>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<SlotConfigFormValues>({
    resolver: zodResolver(slotConfigFormSchema),
    defaultValues: formValuesFromConfig(config),
  });

  const submit = handleSubmit(async (values) => {
    setNotice(null);
    try {
      await updateSlotConfig(outletId, toConfigInput(values));
      setNotice({ tone: 'ok', text: 'Settings saved. They apply to slots generated from now on.' });
      onSaved();
    } catch (err) {
      setNotice({ tone: 'error', text: toApiError(err).message });
    }
  });

  return (
    <form onSubmit={submit} noValidate aria-label="Slot settings" className="card space-y-4 p-5">
      <h2 className="text-2xl">Settings</h2>
      <p className="text-sm text-ink-soft">
        Open {formatClock(config.openTime)} to {formatClock(config.closeTime)} ({config.timezone}).
        Hours and the active flag come from the outlet and are changed there.
        {!config.outletActive && ' This outlet is currently inactive.'}
      </p>
      <div className="grid gap-4 sm:grid-cols-3">
        <Input
          label="Window length (minutes)"
          inputMode="numeric"
          error={errors.durationMins?.message}
          {...register('durationMins')}
        />
        <Input
          label="Capacity per window"
          inputMode="numeric"
          error={errors.defaultCapacity?.message}
          {...register('defaultCapacity')}
        />
        <Input
          label="Booking cutoff (minutes before start)"
          inputMode="numeric"
          error={errors.cutoffMins?.message}
          {...register('cutoffMins')}
        />
      </div>
      <div className="flex items-center gap-4">
        <Button type="submit" loading={isSubmitting}>
          Save settings
        </Button>
        <NoticeLine notice={notice} />
      </div>
    </form>
  );
}

function GenerateCard({ outletId, onGenerated }: { outletId: string; onGenerated: () => void }) {
  const [days, setDays] = useState('2');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  async function run() {
    setBusy(true);
    setNotice(null);
    try {
      const r = await generateSlots(outletId, Number(days));
      setNotice({
        tone: 'ok',
        text:
          r.created === 0
            ? `Nothing new to create. All ${r.existing} windows for ${r.dates.join(', ')} already exist.`
            : `Created ${r.created} new window${r.created === 1 ? '' : 's'} for ${r.dates.join(', ')} (${r.existing} already existed).`,
      });
      onGenerated();
    } catch (err) {
      setNotice({ tone: 'error', text: toApiError(err).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card space-y-3 p-5">
      <h2 className="text-2xl">Generate slots</h2>
      <p className="text-sm text-ink-soft">
        Creates any missing windows starting today. Running it again never changes existing ones.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label htmlFor="gen-days" className="block text-sm font-medium text-ink">
            Days to generate
          </label>
          <select
            id="gen-days"
            value={days}
            onChange={(e) => setDays(e.target.value)}
            className="min-h-[44px] rounded-control border border-line bg-paper px-3 text-base text-ink focus:border-maroon"
          >
            {[1, 2, 3, 4, 5, 6, 7].map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>
        <Button loading={busy} onClick={() => void run()}>
          Generate slots
        </Button>
      </div>
      <NoticeLine notice={notice} />
    </div>
  );
}

function SlotRow({ slot, onChanged }: { slot: Slot; onChanged: () => void }) {
  const [capacity, setCapacity] = useState(String(slot.capacity));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const label = formatWindow(slot);

  async function apply(change: { capacity?: number; status?: 'open' | 'closed' }) {
    setBusy(true);
    setNotice(null);
    try {
      await patchSlot(slot.id, change);
      onChanged();
    } catch (err) {
      setNotice({ tone: 'error', text: toApiError(err).message });
    } finally {
      setBusy(false);
    }
  }

  function saveCapacity() {
    const n = parseCapacity(capacity);
    if (n === null) {
      setNotice({ tone: 'error', text: 'Capacity must be a whole number from 1 to 500.' });
      return;
    }
    void apply({ capacity: n });
  }

  return (
    <tr className="border-t border-line align-top">
      <td className="py-3 pr-3 font-medium">{label}</td>
      <td className="py-3 pr-3">
        <Badge tone={CROWD_TONE[slot.crowd]}>{CROWD_LABEL[slot.crowd]}</Badge>
      </td>
      <td className="py-3 pr-3 text-sm text-ink-soft">
        {slot.held} held · {slot.booked} booked
      </td>
      <td className="py-3 pr-3">
        <div className="flex items-end gap-2">
          <div className="space-y-1">
            <label htmlFor={`cap-${slot.id}`} className="sr-only">
              {`Capacity for ${label}`}
            </label>
            <input
              id={`cap-${slot.id}`}
              inputMode="numeric"
              value={capacity}
              onChange={(e) => setCapacity(e.target.value)}
              className="min-h-[44px] w-20 rounded-control border border-line bg-paper px-3 text-base text-ink focus:border-maroon"
            />
          </div>
          <Button
            variant="secondary"
            loading={busy}
            aria-label={`Save capacity for ${label}`}
            onClick={saveCapacity}
          >
            Save
          </Button>
        </div>
        <NoticeLine notice={notice} />
      </td>
      <td className="py-3">
        <Switch
          label={`Open: ${label}`}
          hideLabel
          checked={slot.status === 'open'}
          disabled={busy}
          onChange={(open) => void apply({ status: open ? 'open' : 'closed' })}
        />
      </td>
    </tr>
  );
}

export function SlotSettingsPage() {
  const outlets = useOutlets();
  const [chosen, setChosen] = useState<string | null>(null);
  const outletId = chosen ?? outlets.outlets[0]?.id ?? null;
  const config = useSlotConfig(outletId);
  const [date, setDate] = useState('');
  const slots = useSlots(config.config ? outletId : null, date || undefined);

  const refreshAll = () => {
    config.reload();
    void slots.reload().catch(() => undefined);
  };

  return (
    <section aria-labelledby="slot-settings-heading" className="space-y-6">
      <div className="space-y-2">
        <h1 id="slot-settings-heading" className="text-4xl">
          Slot settings
        </h1>
        <div className="double-rule max-w-xs" aria-hidden />
      </div>

      {outlets.outlets.length > 1 && (
        <div className="max-w-xs space-y-1">
          <label htmlFor="slot-outlet" className="block text-sm font-medium text-ink">
            Outlet
          </label>
          <select
            id="slot-outlet"
            value={outletId ?? ''}
            onChange={(e) => setChosen(e.target.value)}
            className="min-h-[44px] w-full rounded-control border border-line bg-paper px-3 text-base text-ink focus:border-maroon"
          >
            {outlets.outlets.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {outlets.status === 'error' && (
        <div role="alert" className="card p-6">
          <p className="text-terracotta">{outlets.error ?? 'Could not load outlets.'}</p>
        </div>
      )}
      {outlets.status === 'ready' && !outletId && (
        <div className="card p-6">
          <p className="text-ink-soft">No outlets exist yet. Create one before scheduling slots.</p>
        </div>
      )}

      {outletId && config.status === 'error' && (
        <div role="alert" className="card space-y-3 p-6">
          <p className="text-terracotta">{config.error ?? 'Could not load slot settings.'}</p>
          <Button variant="secondary" onClick={config.reload}>
            Retry
          </Button>
        </div>
      )}

      {outletId && config.notConfigured && (
        <div className="card space-y-4 p-5">
          <p className="text-ink-soft">
            This outlet has no pickup schedule yet. Save the settings below to create one from the
            outlet&apos;s opening hours.
          </p>
          <FirstTimeSetup outletId={outletId} onSaved={refreshAll} />
        </div>
      )}

      {outletId && config.config && (
        <>
          <ConfigForm
            key={`${config.config.outletId}-${config.config.version}`}
            outletId={outletId}
            config={config.config}
            onSaved={refreshAll}
          />
          <GenerateCard outletId={outletId} onGenerated={refreshAll} />

          <div className="card space-y-4 p-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h2 className="text-2xl">Windows</h2>
              <div className="space-y-1">
                <label htmlFor="slot-date" className="block text-sm font-medium text-ink">
                  Date
                </label>
                <input
                  id="slot-date"
                  type="date"
                  value={date || slots.serviceDate || ''}
                  onChange={(e) => setDate(e.target.value)}
                  className="min-h-[44px] rounded-control border border-line bg-paper px-3 text-base text-ink focus:border-maroon"
                />
              </div>
            </div>
            {slots.status === 'loading' && slots.slots.length === 0 && (
              <div role="status" aria-label="Loading windows" className="skeleton h-24 w-full" />
            )}
            {slots.status === 'error' && (
              <p role="alert" className="text-terracotta">
                {slots.error ?? 'Could not load windows.'}
              </p>
            )}
            {slots.status === 'ready' && slots.slots.length === 0 && (
              <p className="text-ink-soft">No windows for this date. Use “Generate slots” above.</p>
            )}
            {slots.slots.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <caption className="sr-only">Pickup windows</caption>
                  <thead className="text-sm text-ink-soft">
                    <tr>
                      <th className="pb-2 pr-3 font-medium">Window</th>
                      <th className="pb-2 pr-3 font-medium">Crowd</th>
                      <th className="pb-2 pr-3 font-medium">Used</th>
                      <th className="pb-2 pr-3 font-medium">Capacity</th>
                      <th className="pb-2 font-medium">Open</th>
                    </tr>
                  </thead>
                  <tbody>
                    {slots.slots.map((s) => (
                      <SlotRow key={`${s.id}-${s.version}`} slot={s} onChanged={refreshAll} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** First save for an outlet the slot service has not seen: the server loads it from the catalog. */
function FirstTimeSetup({ outletId, onSaved }: { outletId: string; onSaved: () => void }) {
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);

  async function create() {
    setBusy(true);
    setNotice(null);
    try {
      await updateSlotConfig(outletId, { durationMins: 15, defaultCapacity: 10, cutoffMins: 10 });
      onSaved();
    } catch (err) {
      setNotice({ tone: 'error', text: toApiError(err).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <Button loading={busy} onClick={() => void create()}>
        Create schedule with defaults
      </Button>
      <NoticeLine notice={notice} />
    </div>
  );
}
