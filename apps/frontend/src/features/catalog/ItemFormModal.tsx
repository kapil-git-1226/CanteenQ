import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { toApiError } from '../../lib/api';
import type { MenuItemInput } from './api';
import {
  EMPTY_ITEM_FORM,
  formValuesFromItem,
  itemFormSchema,
  toItemInput,
  type ItemFormValues,
} from './schemas';
import { CATEGORIES, type MenuItem } from './types';

const fieldClass =
  'w-full rounded-control border border-line bg-paper px-3 text-base text-ink transition-colors focus:border-maroon';

interface FormProps {
  item: MenuItem | null;
  onSubmit: (input: MenuItemInput) => Promise<void>;
  onCancel: () => void;
}

function ItemForm({ item, onSubmit, onCancel }: FormProps) {
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ItemFormValues>({
    resolver: zodResolver(itemFormSchema),
    defaultValues: item ? formValuesFromItem(item) : EMPTY_ITEM_FORM,
  });

  const submit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      await onSubmit(toItemInput(values));
    } catch (err) {
      const e = toApiError(err);
      setServerError(
        e.status === 403 ? 'You do not have permission to change this item.' : e.message,
      );
    }
  });

  return (
    <form onSubmit={submit} noValidate className="space-y-4" aria-label="Menu item">
      <Input label="Name" autoComplete="off" error={errors.name?.message} {...register('name')} />

      <div className="space-y-1">
        <label htmlFor="item-description" className="block text-sm font-medium text-ink">
          Description
        </label>
        <textarea
          id="item-description"
          rows={3}
          aria-invalid={errors.description ? true : undefined}
          className={`${fieldClass} py-2`}
          {...register('description')}
        />
        {errors.description && (
          <p role="alert" className="text-sm text-terracotta">
            {errors.description.message}
          </p>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor="item-category" className="block text-sm font-medium text-ink">
            Category
          </label>
          <select
            id="item-category"
            className={`${fieldClass} min-h-[44px]`}
            {...register('category')}
          >
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <Input
          label="Price (₹)"
          inputMode="decimal"
          error={errors.price?.message}
          {...register('price')}
        />
        <Input
          label="Prep time (minutes)"
          inputMode="numeric"
          error={errors.prepTimeMins?.message}
          {...register('prepTimeMins')}
        />
        <Input
          label="Daily stock limit"
          inputMode="numeric"
          hint="Leave empty for unlimited."
          error={errors.dailyStockLimit?.message}
          {...register('dailyStockLimit')}
        />
      </div>

      <Input
        label="Image link (optional)"
        type="url"
        inputMode="url"
        autoComplete="off"
        error={errors.imageUrl?.message}
        {...register('imageUrl')}
      />

      <label className="flex min-h-[44px] items-center gap-3 text-sm font-medium text-ink">
        <input type="checkbox" className="h-5 w-5 accent-[var(--olive)]" {...register('isVeg')} />
        Vegetarian
      </label>

      {serverError && (
        <p
          role="alert"
          className="rounded-control border border-terracotta px-3 py-2 text-sm text-terracotta"
        >
          {serverError}
        </p>
      )}

      <div className="flex justify-end gap-3 pt-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" loading={isSubmitting}>
          {item ? 'Save changes' : 'Add item'}
        </Button>
      </div>
    </form>
  );
}

export interface ItemFormModalProps {
  open: boolean;
  /** null creates a new item; an item edits it. */
  item: MenuItem | null;
  onClose: () => void;
  onSubmit: (input: MenuItemInput) => Promise<void>;
}

/** Create / edit modal. The form remounts on every open so no state leaks between items. */
export function ItemFormModal({ open, item, onClose, onSubmit }: ItemFormModalProps) {
  // Keep showing the last item while the exit animation plays, instead of flashing a blank form.
  const [shown, setShown] = useState(item);
  if (open && shown !== item) setShown(item);

  return (
    <Modal open={open} title={shown ? `Edit ${shown.name}` : 'Add menu item'} onClose={onClose}>
      <ItemForm key={shown?.id ?? 'new'} item={shown} onSubmit={onSubmit} onCancel={onClose} />
    </Modal>
  );
}
