const DUPLICATE_KEY = 11000;

/** True for a MongoDB unique-index violation (E11000). */
export const isDuplicateKeyError = (err: unknown): boolean =>
  (err as { code?: number } | null)?.code === DUPLICATE_KEY;
