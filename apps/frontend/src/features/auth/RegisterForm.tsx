import { zodResolver } from '@hookform/resolvers/zod';
import { AnimatePresence, motion } from 'framer-motion';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { toApiError } from '../../lib/api';
import { register as registerAccount } from './actions';
import { homeFor } from './roles';
import { registerSchema, type RegisterValues } from './schemas';

export function RegisterForm() {
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<RegisterValues>({
    resolver: zodResolver(registerSchema),
    defaultValues: { name: '', email: '', password: '', confirmPassword: '' },
  });

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      const session = await registerAccount(values);
      navigate(homeFor(session.user.role), { replace: true });
    } catch (err) {
      const e = toApiError(err);
      if (e.reason === 'EMAIL_TAKEN')
        setError('email', { message: 'This email is already registered' });
      else if (e.reason === 'EMAIL_DOMAIN_NOT_ALLOWED') setError('email', { message: e.message });
      else if (e.status === 400 && Object.keys(e.fieldErrors).length > 0) {
        for (const [field, message] of Object.entries(e.fieldErrors)) {
          if (field === 'name' || field === 'email' || field === 'password')
            setError(field, { message });
        }
      } else
        setServerError(
          e.status === 429 ? 'Too many attempts. Please wait a minute and try again.' : e.message,
        );
    }
  });

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-5" aria-label="Create account">
      <Input
        label="Full name"
        autoComplete="name"
        error={errors.name?.message}
        {...register('name')}
      />
      <Input
        label="Email"
        type="email"
        autoComplete="email"
        error={errors.email?.message}
        {...register('email')}
      />
      <Input
        label="Password"
        type="password"
        autoComplete="new-password"
        hint="At least 8 characters with a letter and a number"
        error={errors.password?.message}
        {...register('password')}
      />
      <Input
        label="Confirm password"
        type="password"
        autoComplete="new-password"
        error={errors.confirmPassword?.message}
        {...register('confirmPassword')}
      />
      <AnimatePresence initial={false}>
        {serverError && (
          <motion.p
            role="alert"
            className="rounded-control border border-terracotta px-3 py-2 text-sm text-terracotta"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
          >
            {serverError}
          </motion.p>
        )}
      </AnimatePresence>
      <Button type="submit" loading={isSubmitting} className="w-full">
        Create account
      </Button>
      <p className="text-center text-sm text-ink-soft">
        Already have an account?{' '}
        <Link
          to="/login"
          className="font-medium text-maroon underline-offset-4 hover:underline dark:text-saffron"
        >
          Sign in
        </Link>
      </p>
    </form>
  );
}
