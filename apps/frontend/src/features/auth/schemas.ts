import { z } from 'zod';

/**
 * Client-side mirror of the server rules in `@canteenq/contracts` (the frontend does not import
 * workspace packages). The server remains the authority; these give instant feedback.
 */
export const emailField = z
  .string()
  .trim()
  .min(1, 'Email is required')
  .pipe(z.email('Enter a valid email address'));

export const passwordField = z
  .string()
  .min(8, 'Use at least 8 characters')
  .refine((v) => new TextEncoder().encode(v).length <= 72, 'Use at most 72 characters')
  .refine(
    (v) => /[A-Za-z]/.test(v) && /[0-9]/.test(v),
    'Include at least one letter and one number',
  );

export const loginSchema = z.object({
  email: emailField,
  password: z.string().min(1, 'Password is required').max(200),
});
export type LoginValues = z.infer<typeof loginSchema>;

export const registerSchema = z
  .object({
    name: z.string().trim().min(2, 'Enter your full name').max(80, 'Name is too long'),
    email: emailField,
    password: passwordField,
    confirmPassword: z.string().min(1, 'Confirm your password'),
  })
  .refine((v) => v.password === v.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match',
  });
export type RegisterValues = z.infer<typeof registerSchema>;
