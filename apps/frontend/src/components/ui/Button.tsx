import { motion, useReducedMotion, type HTMLMotionProps } from 'framer-motion';
import { Spinner } from './Spinner';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

const variants: Record<ButtonVariant, string> = {
  primary: 'bg-maroon text-white hover:bg-maroon-dark',
  secondary: 'border border-line bg-paper text-ink hover:border-maroon',
  ghost: 'text-ink hover:bg-line/50',
  danger: 'bg-terracotta text-white hover:opacity-90',
};

export interface ButtonProps extends Omit<HTMLMotionProps<'button'>, 'children'> {
  variant?: ButtonVariant;
  loading?: boolean;
  children: React.ReactNode;
}

export function Button({
  variant = 'primary',
  loading = false,
  disabled,
  children,
  className = '',
  type = 'button',
  ...rest
}: ButtonProps) {
  const reduce = useReducedMotion();
  const inactive = disabled || loading;
  return (
    <motion.button
      type={type}
      disabled={inactive}
      aria-busy={loading || undefined}
      whileTap={inactive || reduce ? undefined : { scale: 0.97 }}
      className={`inline-flex min-h-[44px] items-center justify-center gap-2 rounded-control px-5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${variants[variant]} ${className}`}
      {...rest}
    >
      {loading && <Spinner label="Please wait" />}
      <span className="inline-flex items-center justify-center gap-2">{children}</span>
    </motion.button>
  );
}
