import { KitchenBoard } from '../../features/staff/KitchenBoard';
import { useAuthStore } from '../../store/auth';

export function StaffHomePage() {
  const user = useAuthStore((s) => s.user);
  return (
    <section aria-labelledby="staff-home" className="space-y-4">
      <h1 id="staff-home" className="text-4xl">
        Kitchen
      </h1>
      <div className="double-rule max-w-xs" aria-hidden />
      {user?.outletId ? (
        <KitchenBoard outletId={user.outletId} />
      ) : (
        <div className="card p-6">
          <p className="text-ink-soft">
            Your account is not assigned to an outlet yet. Ask an administrator to assign one.
          </p>
        </div>
      )}
    </section>
  );
}
