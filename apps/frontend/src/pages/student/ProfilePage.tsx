import { Camera } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import type { AuthUser } from '../../features/auth/roles';
import { useAuthStore } from '../../store/auth';
import { OrderHistory } from './OrderHistory';

const photoKey = (id: string) => `canteenq-profile-photo:${id}`;

function loadPhoto(id: string) {
  try {
    return localStorage.getItem(photoKey(id));
  } catch {
    return null;
  }
}

async function makeAvatar(file: File) {
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const side = Math.min(image.width, image.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not prepare the photo.');
    context.drawImage(
      image,
      (image.width - side) / 2,
      (image.height - side) / 2,
      side,
      side,
      0,
      0,
      256,
      256,
    );
    return canvas.toDataURL('image/webp', 0.85);
  } finally {
    image.close();
  }
}

function ProfilePhoto({ user }: { user: AuthUser }) {
  const [photo, setPhoto] = useState(() => loadPhoto(user.id));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const initials = user.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => Array.from(part)[0])
    .join('')
    .toLocaleUpperCase();

  async function upload(file: File) {
    setError(null);
    if (
      !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ||
      file.size > 5 * 1024 * 1024
    ) {
      setError('Choose a JPG, PNG, or WebP photo under 5 MB.');
      return;
    }
    setSaving(true);
    try {
      const avatar = await makeAvatar(file);
      localStorage.setItem(photoKey(user.id), avatar);
      setPhoto(avatar);
    } catch {
      setError(
        'Could not save your photo. Try a different file or check your browser storage settings.',
      );
    } finally {
      setSaving(false);
    }
  }

  function remove() {
    try {
      localStorage.removeItem(photoKey(user.id));
      setPhoto(null);
      setError(null);
    } catch {
      setError('Could not remove the photo from this browser.');
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-4">
      {photo ? (
        <img
          src={photo}
          alt="Your profile photo"
          width={88}
          height={88}
          className="size-[88px] rounded-full border border-line object-cover"
        />
      ) : (
        <span
          aria-hidden
          className="grid size-[88px] place-items-center rounded-full bg-maroon text-2xl font-semibold text-white"
        >
          {initials}
        </span>
      )}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-control border border-line px-3 text-sm font-medium focus-within:ring-2 focus-within:ring-maroon">
            <Camera size={16} aria-hidden />
            {saving ? 'Saving photo…' : photo ? 'Change photo' : 'Add photo'}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="absolute inset-0 size-full cursor-pointer opacity-0"
              disabled={saving}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) void upload(file);
              }}
            />
          </label>
          {photo && (
            <Button variant="secondary" disabled={saving} onClick={remove}>
              Remove
            </Button>
          )}
        </div>
        <p className="text-sm text-ink-soft">Your photo is saved in this browser.</p>
        {error && (
          <p role="alert" className="text-sm text-terracotta">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

export function ProfilePage() {
  const user = useAuthStore((s) => s.user);
  if (!user) return null;

  return (
    <section aria-labelledby="profile-title" className="mx-auto max-w-3xl space-y-6">
      <h1 id="profile-title" className="text-4xl">
        Profile
      </h1>
      <div className="card space-y-6 p-5 sm:p-7">
        <ProfilePhoto key={user.id} user={user} />
        <div className="border-t border-line pt-5">
          <h2 className="text-2xl">Account details</h2>
          <dl className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <dt className="text-sm text-ink-soft">Name</dt>
              <dd className="break-words font-medium">{user.name}</dd>
            </div>
            <div>
              <dt className="text-sm text-ink-soft">Email</dt>
              <dd className="break-all font-medium">{user.email}</dd>
            </div>
            {user.rollNo && (
              <div>
                <dt className="text-sm text-ink-soft">Roll number</dt>
                <dd className="font-medium">{user.rollNo}</dd>
              </div>
            )}
            {user.phone && (
              <div>
                <dt className="text-sm text-ink-soft">Phone</dt>
                <dd className="font-medium">{user.phone}</dd>
              </div>
            )}
          </dl>
        </div>
      </div>
      <OrderHistory />
    </section>
  );
}
