import { useAuthStore } from '../../store/auth';

export function StaffHomePage() {
  const user = useAuthStore((s) => s.user);
  return (
    <section aria-labelledby="staff-home" className="space-y-4">
      <h1 id="staff-home" className="text-4xl">
        Kitchen
      </h1>
      <div className="double-rule max-w-xs" aria-hidden />
      <div className="card p-6">
        <p className="text-ink-soft">
          Signed in as kitchen staff for outlet{' '}
          <strong className="text-ink">{user?.outletId ?? 'unassigned'}</strong>. The live order
          board arrives in a later phase.
        </p>
      </div>
    </section>
  );
}
