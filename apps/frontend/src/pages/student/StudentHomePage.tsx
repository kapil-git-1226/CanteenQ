import { Link } from 'react-router-dom';
import { useAuthStore } from '../../store/auth';

export function StudentHomePage() {
  const user = useAuthStore((s) => s.user);
  return (
    <section aria-labelledby="student-home" className="space-y-4">
      <h1 id="student-home" className="text-4xl">
        Hello, {user?.name.split(' ')[0]}
      </h1>
      <div className="double-rule max-w-xs" aria-hidden />
      <div className="card p-6">
        <p className="text-ink-soft">
          Browse today&apos;s menu to see what is fresh and what is sold out. Picking a pickup
          window and tracking orders arrive in the next phases.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Link
            to="/app/menu"
            className="inline-flex min-h-[44px] items-center rounded-control bg-maroon px-5 text-sm font-medium text-white transition-colors hover:bg-maroon-dark"
          >
            View the menu
          </Link>
          <Link
            to="/app/slots"
            className="inline-flex min-h-[44px] items-center rounded-control border border-line bg-paper px-5 text-sm font-medium text-ink transition-colors hover:border-maroon"
          >
            See pickup times
          </Link>
        </div>
      </div>
    </section>
  );
}
