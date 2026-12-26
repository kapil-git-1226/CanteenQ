import { zodResolver } from '@hookform/resolvers/zod';
import { AnimatePresence, motion } from 'framer-motion';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { toApiError } from '../../lib/api';
import { login } from './actions';
import { homeFor } from './roles';
import { loginSchema, type LoginValues } from './schemas';

export function LoginForm() {
  const navigate = useNavigate();
  const location = useLocation();
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '' },
  });

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      const session = await login(values);
      const from = (location.state as { from?: string } | null)?.from;
      navigate(from && from !== '/login' ? from : homeFor(session.user.role), { replace: true });
    } catch (err) {
      const e = toApiError(err);
      setServerError(
        e.status === 401
          ? 'Invalid email or password.'
          : e.reason === 'ACCOUNT_BLOCKED'
            ? 'This account has been blocked. Please contact the canteen staff.'
            : e.status === 429
              ? 'Too many attempts. Please wait a minute and try again.'
              : e.message,
      );
    }
  });

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-5" aria-label="Sign in">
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
        autoComplete="current-password"
        error={errors.password?.message}
        {...register('password')}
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
        Sign in
      </Button>
      <p className="text-center text-sm text-ink-soft">
        New here?{' '}
        <Link
          to="/register"
          className="font-medium text-maroon underline-offset-4 hover:underline dark:text-saffron"
        >
          Create an account
        </Link>
      </p>
    </form>
  );
}
