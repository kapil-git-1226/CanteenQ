import { useNavigate } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { ThemeToggle } from '../../components/ui/ThemeToggle';
import { logout } from '../../features/auth/actions';
import { useAuthStore } from '../../store/auth';

export function ProfilePage() {
  const user = useAuthStore((s) => s.user);
  const navigate = useNavigate();
  if (!user) return null;
  return (
    <section aria-labelledby="profile-title" className="space-y-4">
      <h1 id="profile-title" className="text-4xl">
        Profile
      </h1>
      <div className="double-rule max-w-xs" aria-hidden />
      <dl className="card grid gap-4 p-6 sm:grid-cols-2">
        <div>
          <dt className="text-xs uppercase tracking-wide text-ink-soft">Name</dt>
          <dd>{user.name}</dd>
        </div>
        <div>
          <dt className="text-xs uppercase tracking-wide text-ink-soft">Email</dt>
          <dd>{user.email}</dd>
        </div>
        {user.rollNo && (
          <div>
            <dt className="text-xs uppercase tracking-wide text-ink-soft">Roll number</dt>
            <dd>{user.rollNo}</dd>
          </div>
        )}
        <div className="flex items-center gap-3">
          <span className="text-sm text-ink-soft">Theme</span>
          <ThemeToggle />
        </div>
      </dl>
      <Button
        variant="danger"
        onClick={async () => {
          await logout().catch(() => undefined);
          navigate('/login', { replace: true });
        }}
      >
        Log out
      </Button>
    </section>
  );
}
