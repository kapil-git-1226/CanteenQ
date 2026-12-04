import { z } from 'zod';

export const ROLES = ['student', 'staff', 'admin'] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

/** Opaque ID of the single pilot outlet. Catalog (Phase 2) seeds an outlet with this ID. */
export const OUTLET_MAIN_ID = 'main-canteen';

export const JWT_DEFAULTS = {
  issuer: 'canteenq-auth',
  audience: 'canteenq-api',
  algorithm: 'ES256',
  accessTtlSeconds: 15 * 60,
  refreshTtlDays: 7,
} as const;

export const SERVICE_TOKEN_DEFAULTS = {
  algorithm: 'ES256',
  ttlSeconds: 60,
} as const;

/** Allowlisted scopes for internal service-to-service calls. */
export const SERVICE_SCOPES = {
  authUserStatus: 'auth:user-status',
  /** Read-only lookup of an outlet or a stock reservation (planning.md section 7 internal routes). */
  catalogRead: 'catalog:read',
  /** Read-only lookup of a slot or a slot reservation (planning.md section 7 internal routes). */
  slotRead: 'slot:read',
  /** Who owns an order and which outlet it belongs to, for the notification service's rooms. */
  orderAccess: 'order:access',
  /** An order's authoritative amount and checkout state, for the payment service. */
  orderCheckout: 'order:checkout',
  /** Paginated, versioned snapshots of an owner's records, for rebuilding the analytics projection. */
  snapshotRead: 'snapshot:read',
} as const;
export type ServiceScope = (typeof SERVICE_SCOPES)[keyof typeof SERVICE_SCOPES];

export const REFRESH_COOKIE_NAME = 'cq_refresh';
export const REFRESH_COOKIE_PATH = '/api/v1/auth';

export const outletIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'invalid outlet id');

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('invalid email').max(254, 'email too long'));

/** bcrypt only uses the first 72 bytes, so longer passwords are rejected rather than truncated. */
export const passwordSchema = z
  .string()
  .min(8, 'password must be at least 8 characters')
  .refine((v) => Buffer.byteLength(v, 'utf8') <= 72, 'password must be at most 72 bytes')
  .refine((v) => /[A-Za-z]/.test(v) && /[0-9]/.test(v), 'password needs a letter and a digit');

const nameSchema = z.string().trim().min(2, 'name is too short').max(80, 'name is too long');
const rollNoSchema = z.string().trim().min(1).max(32);
const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9]{10,13}$/, 'invalid phone number');

/** `strictObject` rejects unknown keys, so `{ role: "admin" }` on register is a 400, never ignored. */
export const registerRequestSchema = z.strictObject({
  name: nameSchema,
  email: emailSchema,
  password: passwordSchema,
  rollNo: rollNoSchema.optional(),
  phone: phoneSchema.optional(),
});
export type RegisterRequest = z.infer<typeof registerRequestSchema>;

export const loginRequestSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1).max(200),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const createStaffRequestSchema = z.strictObject({
  name: nameSchema,
  email: emailSchema,
  password: passwordSchema,
  outletId: outletIdSchema,
  phone: phoneSchema.optional(),
});
export type CreateStaffRequest = z.infer<typeof createStaffRequestSchema>;

export const blockUserRequestSchema = z.strictObject({ blocked: z.boolean() });

export const listUsersQuerySchema = z.strictObject({
  role: roleSchema.optional(),
  q: z.string().trim().min(1).max(64).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;

export const userDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role: roleSchema,
  outletId: z.string().nullable(),
  rollNo: z.string().nullable(),
  phone: z.string().nullable(),
  isBlocked: z.boolean(),
  noShowCount: z.number().int().nonnegative(),
  createdAt: z.string(),
});
export type UserDto = z.infer<typeof userDtoSchema>;

export const authSessionSchema = z.object({
  accessToken: z.string(),
  expiresIn: z.number().int().positive(),
  user: userDtoSchema,
});
export type AuthSession = z.infer<typeof authSessionSchema>;

/** Claims in the access token. `tv` is the user's tokenVersion at issue time. */
export const accessClaimsSchema = z.object({
  sub: z.string().min(1),
  role: roleSchema,
  outletId: z.string().optional(),
  tv: z.number().int().nonnegative(),
});
export type AccessClaims = z.infer<typeof accessClaimsSchema>;

export const userStatusSchema = z.object({
  userId: z.string(),
  role: roleSchema,
  outletId: z.string().nullable(),
  isBlocked: z.boolean(),
  tokenVersion: z.number().int().nonnegative(),
});
export type UserStatus = z.infer<typeof userStatusSchema>;
