import { api } from '../../lib/api';
import type { GenerateResult, Slot, SlotConfig, SlotConfigInput, SlotList } from './types';

export async function listSlots(
  outletId: string,
  date?: string,
  signal?: AbortSignal,
): Promise<SlotList> {
  const res = await api.get<{
    data: Slot[];
    meta: { serviceDate: string; total: number };
  }>(`/outlets/${encodeURIComponent(outletId)}/slots`, {
    // axios drops undefined params, so "today" is left to the server's outlet timezone.
    params: { date },
    ...(signal ? { signal } : {}),
  });
  return { slots: res.data.data, serviceDate: res.data.meta.serviceDate };
}

export async function getSlotConfig(outletId: string, signal?: AbortSignal): Promise<SlotConfig> {
  const res = await api.get<{ data: SlotConfig }>(
    `/outlets/${encodeURIComponent(outletId)}/slot-config`,
    signal ? { signal } : {},
  );
  return res.data.data;
}

export async function updateSlotConfig(
  outletId: string,
  input: SlotConfigInput,
): Promise<SlotConfig> {
  const res = await api.put<{ data: SlotConfig }>(
    `/outlets/${encodeURIComponent(outletId)}/slot-config`,
    input,
  );
  return res.data.data;
}

export async function generateSlots(outletId: string, days: number): Promise<GenerateResult> {
  const res = await api.post<{ data: GenerateResult }>(
    `/outlets/${encodeURIComponent(outletId)}/slots/generate`,
    { days },
  );
  return res.data.data;
}

export async function patchSlot(
  slotId: string,
  change: { capacity?: number; status?: 'open' | 'closed' },
): Promise<Slot> {
  const res = await api.patch<{ data: { slot: Slot } }>(`/slots/${slotId}`, change);
  return res.data.data.slot;
}
