import { AuthLayout } from '../../components/layout/AuthLayout';
import { RegisterForm } from '../../features/auth/RegisterForm';

export function RegisterPage() {
  return (
    <AuthLayout
      title="Create your account"
      subtitle="Students and faculty can order ahead in a minute."
    >
      <RegisterForm />
    </AuthLayout>
  );
}
