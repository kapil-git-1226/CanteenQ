import { useAuthStore } from '../../store/auth';

export function AdminHomePage() {
  const user = useAuthStore((s) => s.user);
  return (
    <section aria-labelledby="admin-home" className="space-y-4">
      <h1 id="admin-home" className="text-4xl">
        Overview
      </h1>
      <div className="double-rule max-w-xs" aria-hidden />
      <div className="card p-6">
        <p className="text-ink-soft">
          Signed in as administrator <strong className="text-ink">{user?.name}</strong>. Menu, slot,
          staff and analytics screens arrive in later phases.
        </p>
      </div>
    </section>
  );
}
