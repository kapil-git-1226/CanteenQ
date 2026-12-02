import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { Switch } from '../../components/ui/Switch';
import { toApiError } from '../../lib/api';
import {
  createMenuItem,
  deleteMenuItem,
  setAvailability,
  updateMenuItem,
  type MenuItemInput,
} from '../../features/catalog/api';
import { useMenu, useOutlets } from '../../features/catalog/hooks';
import { ItemFormModal } from '../../features/catalog/ItemFormModal';
import { MenuFilterBar, Pagination, useMenuFilterState } from '../../features/catalog/MenuFilters';
import { MenuGrid } from '../../features/catalog/MenuGrid';
import type { MenuItem } from '../../features/catalog/types';

type Editing = { kind: 'closed' } | { kind: 'create' } | { kind: 'edit'; item: MenuItem };

export function MenuManagerPage() {
  const outlets = useOutlets();
  const [chosenOutlet, setChosenOutlet] = useState<string | null>(null);
  const outletId = chosenOutlet ?? outlets.outlets[0]?.id ?? null;
  const filterState = useMenuFilterState();
  const menu = useMenu(outletId, filterState.filters);

  const [editing, setEditing] = useState<Editing>({ kind: 'closed' });
  const [deleting, setDeleting] = useState<MenuItem | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  async function save(input: MenuItemInput) {
    if (editing.kind === 'edit') {
      await updateMenuItem(editing.item.id, input);
      setNotice({ tone: 'ok', text: `Saved ${input.name}.` });
    } else if (outletId) {
      await createMenuItem(outletId, input);
      setNotice({ tone: 'ok', text: `Added ${input.name}.` });
    }
    setEditing({ kind: 'closed' });
    menu.reload();
  }

  async function toggleAvailability(item: MenuItem, next: boolean) {
    try {
      await setAvailability(item.id, next);
      menu.reload();
    } catch (err) {
      setNotice({ tone: 'error', text: toApiError(err).message });
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await deleteMenuItem(deleting.id);
      setNotice({ tone: 'ok', text: `Removed ${deleting.name}.` });
      setDeleting(null);
      menu.reload();
    } catch (err) {
      setNotice({ tone: 'error', text: toApiError(err).message });
      setDeleting(null);
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <section aria-labelledby="menu-manager-heading" className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-2">
          <h1 id="menu-manager-heading" className="text-4xl">
            Menu manager
          </h1>
          <div className="double-rule max-w-xs" aria-hidden />
        </div>
        <Button onClick={() => setEditing({ kind: 'create' })} disabled={!outletId}>
          <Plus aria-hidden size={16} />
          Add item
        </Button>
      </div>

      {outlets.outlets.length > 1 && (
        <div className="max-w-xs space-y-1">
          <label htmlFor="outlet-select" className="block text-sm font-medium text-ink">
            Outlet
          </label>
          <select
            id="outlet-select"
            value={outletId ?? ''}
            onChange={(e) => {
              setChosenOutlet(e.target.value);
              filterState.setPage(1);
            }}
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

      {notice && (
        <p
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={notice.tone === 'error' ? 'text-terracotta' : 'text-olive'}
        >
          {notice.text}
        </p>
      )}

      {outlets.status === 'error' && (
        <div role="alert" className="card p-6">
          <p className="text-terracotta">{outlets.error ?? 'Could not load outlets.'}</p>
        </div>
      )}
      {outlets.status === 'ready' && !outletId && (
        <div className="card p-6">
          <p className="text-ink-soft">
            No outlets exist yet. Create one before adding menu items.
          </p>
        </div>
      )}

      {outletId && (
        <>
          <MenuFilterBar state={filterState} />
          <MenuGrid
            status={menu.status}
            items={menu.items}
            error={menu.error}
            onRetry={menu.reload}
            emptyMessage={
              filterState.hasActiveFilters
                ? 'Nothing matches those filters.'
                : 'No menu items yet. Use “Add item” to create the first one.'
            }
            renderActions={(item) => (
              <div className="mt-2 space-y-2 border-t border-line pt-3">
                <Switch
                  label={`Available: ${item.name}`}
                  checked={item.isAvailable}
                  onChange={(next) => void toggleAvailability(item, next)}
                />
                <div className="flex gap-2">
                  <Button
                    variant="secondary"
                    aria-label={`Edit ${item.name}`}
                    onClick={() => setEditing({ kind: 'edit', item })}
                  >
                    <Pencil aria-hidden size={14} />
                    Edit
                  </Button>
                  <Button
                    variant="ghost"
                    aria-label={`Delete ${item.name}`}
                    onClick={() => setDeleting(item)}
                  >
                    <Trash2 aria-hidden size={14} />
                    Delete
                  </Button>
                </div>
              </div>
            )}
          />
          <Pagination
            page={filterState.page}
            total={menu.total}
            limit={filterState.filters.limit ?? 12}
            onPage={filterState.setPage}
          />
        </>
      )}

      <ItemFormModal
        open={editing.kind !== 'closed'}
        item={editing.kind === 'edit' ? editing.item : null}
        onClose={() => setEditing({ kind: 'closed' })}
        onSubmit={save}
      />

      <Modal open={deleting !== null} title="Remove this item?" onClose={() => setDeleting(null)}>
        <p className="mb-6 text-ink-soft">
          {deleting?.name} will be hidden from the menu. Past orders keep their price and name.
        </p>
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={() => setDeleting(null)}>
            Cancel
          </Button>
          <Button variant="danger" loading={deleteBusy} onClick={() => void confirmDelete()}>
            Remove
          </Button>
        </div>
      </Modal>
    </section>
  );
}
