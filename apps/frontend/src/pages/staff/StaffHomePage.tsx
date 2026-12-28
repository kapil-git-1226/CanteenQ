import { useEffect, useState } from 'react';
import { KitchenBoard } from '../../features/staff/KitchenBoard';
import type { Outlet } from '../../features/catalog/types';
import { api } from '../../lib/api';
import { useAuthStore } from '../../store/auth';

export function StaffHomePage() {
  const user = useAuthStore((s) => s.user);
  const outletId = user?.outletId;
  const [outlet, setOutlet] = useState<Outlet | null>(null);
  useEffect(() => {
    if (!outletId) return;
    const controller = new AbortController();
    void api
      .get<{ data: { outlet: Outlet } }>(`/outlets/${encodeURIComponent(outletId)}`, {
        signal: controller.signal,
      })
      .then(({ data }) => {
        if (!controller.signal.aborted) setOutlet(data.data.outlet);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [outletId]);
  return (
    <section aria-labelledby="staff-home" className="space-y-4">
      <h1 id="staff-home" className="text-4xl">
        Kitchen
      </h1>
      {outletId && (
        <p className="text-lg font-semibold text-maroon">
          {outlet?.id === outletId ? outlet.name : user.name}
        </p>
      )}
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
