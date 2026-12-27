import { useCallback, useMemo, useState } from 'react';
import { Input } from '../../components/ui/Input';
import { useDebouncedValue } from './hooks';
import { CATEGORIES, type Category, type MenuFilters as Filters } from './types';

export const PAGE_SIZE = 12;

export interface FilterState {
  search: string;
  setSearch: (v: string) => void;
  category: Category | undefined;
  setCategory: (v: Category | undefined) => void;
  veg: boolean | undefined;
  setVeg: (v: boolean | undefined) => void;
  page: number;
  setPage: (v: number) => void;
  /** Debounced, ready to pass to `useMenu`. */
  filters: Filters;
  hasActiveFilters: boolean;
}

/** Filter + pagination state. Changing any filter returns to page 1. */
export function useMenuFilterState(pageSize = PAGE_SIZE): FilterState {
  const [search, setSearchRaw] = useState('');
  const [category, setCategoryRaw] = useState<Category | undefined>(undefined);
  const [veg, setVegRaw] = useState<boolean | undefined>(undefined);
  const [page, setPage] = useState(1);
  const q = useDebouncedValue(search.trim(), 300);

  const setSearch = useCallback((v: string) => {
    setSearchRaw(v);
    setPage(1);
  }, []);
  const setCategory = useCallback((v: Category | undefined) => {
    setCategoryRaw(v);
    setPage(1);
  }, []);
  const setVeg = useCallback((v: boolean | undefined) => {
    setVegRaw(v);
    setPage(1);
  }, []);

  const filters = useMemo<Filters>(
    () => ({ category, veg, q: q || undefined, page, limit: pageSize }),
    [category, veg, q, page, pageSize],
  );

  return {
    search,
    setSearch,
    category,
    setCategory,
    veg,
    setVeg,
    page,
    setPage,
    filters,
    hasActiveFilters: Boolean(search.trim() || category || veg !== undefined),
  };
}

const chip = (active: boolean) =>
  `inline-flex min-h-[44px] items-center rounded-pill border px-4 text-sm font-medium transition-colors ${
    active
      ? 'border-maroon bg-maroon text-white'
      : 'border-line bg-paper text-ink hover:border-maroon'
  }`;

/** Search box, category chips and a veg / non-veg selector. */
export function MenuFilterBar({
  state,
  showLegacyCategory = true,
}: {
  state: FilterState;
  showLegacyCategory?: boolean;
}) {
  const { search, setSearch, category, setCategory, veg, setVeg } = state;
  const categories = showLegacyCategory
    ? CATEGORIES
    : CATEGORIES.filter((c) => c !== 'Main Course');
  return (
    <div className="space-y-4" role="search" aria-label="Filter menu">
      <Input
        label="Search the menu"
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Try “paneer” or “chai”"
        maxLength={64}
      />
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Category">
        <button
          type="button"
          aria-pressed={category === undefined}
          onClick={() => setCategory(undefined)}
          className={chip(category === undefined)}
        >
          All
        </button>
        {categories.map((c) => (
          <button
            key={c}
            type="button"
            aria-pressed={category === c}
            onClick={() => setCategory(category === c ? undefined : c)}
            className={chip(category === c)}
          >
            {c}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Diet">
        <button
          type="button"
          aria-pressed={veg === undefined}
          onClick={() => setVeg(undefined)}
          className={chip(veg === undefined)}
        >
          Any diet
        </button>
        <button
          type="button"
          aria-pressed={veg === true}
          onClick={() => setVeg(veg === true ? undefined : true)}
          className={chip(veg === true)}
        >
          Veg
        </button>
        <button
          type="button"
          aria-pressed={veg === false}
          onClick={() => setVeg(veg === false ? undefined : false)}
          className={chip(veg === false)}
        >
          Non-veg
        </button>
      </div>
    </div>
  );
}

export function Pagination({
  page,
  total,
  limit,
  onPage,
}: {
  page: number;
  total: number;
  limit: number;
  onPage: (p: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / limit));
  if (pages <= 1) return null;
  const btn =
    'inline-flex min-h-[44px] items-center rounded-control border border-line bg-paper px-4 text-sm font-medium transition-colors hover:border-maroon disabled:cursor-not-allowed disabled:opacity-50';
  return (
    <nav aria-label="Pagination" className="mt-6 flex items-center justify-between gap-4">
      <button type="button" className={btn} disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </button>
      <span className="text-sm text-ink-soft" aria-live="polite">
        Page {page} of {pages}
      </span>
      <button
        type="button"
        className={btn}
        disabled={page >= pages}
        onClick={() => onPage(page + 1)}
      >
        Next
      </button>
    </nav>
  );
}
