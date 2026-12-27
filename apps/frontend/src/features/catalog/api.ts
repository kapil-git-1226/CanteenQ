import { api, toApiError } from '../../lib/api';
import type { MenuFilters, MenuItem, MenuPage, Outlet } from './types';

interface ListEnvelope<T> {
  data: T[];
  meta: { page: number; limit: number; total: number };
}

export async function listOutlets(signal?: AbortSignal): Promise<Outlet[]> {
  const res = await api.get<ListEnvelope<Outlet>>('/outlets', {
    params: { limit: 100 },
    ...(signal ? { signal } : {}),
  });
  return res.data.data;
}

const STUDENT_CANTEENS = ['d-cafe', 'tower-mess', 'sketch-cafe'] as const;

export async function listStudentOutlets(signal?: AbortSignal): Promise<Outlet[]> {
  const outlets = await Promise.all(
    STUDENT_CANTEENS.map(async (id) => {
      try {
        const res = await api.get<{ data: { outlet: Outlet } }>(`/outlets/${id}`, { signal });
        return res.data.data.outlet;
      } catch (error) {
        if (toApiError(error).status === 404) return null;
        throw error;
      }
    }),
  );
  return outlets.filter((outlet): outlet is Outlet => outlet !== null && outlet.active);
}

export async function listMenu(
  outletId: string,
  filters: MenuFilters,
  signal?: AbortSignal,
): Promise<MenuPage> {
  const res = await api.get<ListEnvelope<MenuItem>>(
    `/outlets/${encodeURIComponent(outletId)}/menu`,
    {
      // axios drops undefined params, so unset filters never reach the strict server schema.
      params: {
        category: filters.category,
        veg: filters.veg === undefined ? undefined : String(filters.veg),
        q: filters.q?.trim() || undefined,
        page: filters.page,
        limit: filters.limit,
      },
      ...(signal ? { signal } : {}),
    },
  );
  return { items: res.data.data, ...res.data.meta };
}

/** Fields the admin form can write. `imageUrl: ''` clears the image. */
export interface MenuItemInput {
  name: string;
  description: string;
  category: string;
  imageUrl: string;
  pricePaise: number;
  isVeg: boolean;
  prepTimeMins: number;
  dailyStockLimit: number | null;
}

type ItemEnvelope = { data: { item: MenuItem } };

export async function createMenuItem(outletId: string, input: MenuItemInput): Promise<MenuItem> {
  const res = await api.post<ItemEnvelope>('/menu', { outletId, ...input });
  return res.data.data.item;
}

export async function updateMenuItem(id: string, input: MenuItemInput): Promise<MenuItem> {
  const res = await api.patch<ItemEnvelope>(`/menu/${id}`, input);
  return res.data.data.item;
}

export async function deleteMenuItem(id: string): Promise<void> {
  await api.delete(`/menu/${id}`);
}

export async function setAvailability(id: string, isAvailable: boolean): Promise<MenuItem> {
  const res = await api.patch<ItemEnvelope>(`/menu/${id}/availability`, { isAvailable });
  return res.data.data.item;
}

/** Sets today's limit (the server defaults serviceDate to today). null means unlimited. */
export async function setStockLimit(id: string, newLimit: number | null): Promise<MenuItem> {
  const res = await api.patch<ItemEnvelope>(`/menu/${id}/stock`, { newLimit });
  return res.data.data.item;
}
