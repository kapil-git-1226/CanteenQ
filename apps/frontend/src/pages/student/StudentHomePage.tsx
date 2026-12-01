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
          You are signed in as a student. Browsing the menu, picking a pickup window and tracking
          orders arrive in the next phases.
        </p>
      </div>
    </section>
  );
}
