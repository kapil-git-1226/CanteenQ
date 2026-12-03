import { useEffect, useId, useRef, useState } from 'react';

/** The pickup code printed inside the QR: 24 characters of Crockford base32. */
export const PICKUP_CODE = /^[0-9A-Z]{24}$/;

/**
 * Camera scanner for the pickup QR. The scanning library is loaded only when this is shown, so it
 * stays out of the main bundle. A scan that is not a pickup code is ignored. If the camera is not
 * available the component says so and the manual token field keeps working.
 */
export function QrScanner({ onCode }: { onCode: (code: string) => void }) {
  const id = useId().replace(/:/g, '');
  const [error, setError] = useState<string | null>(null);
  const handler = useRef(onCode);
  handler.current = onCode;

  useEffect(() => {
    let scanner: { stop: () => Promise<void>; clear: () => void } | undefined;
    let cancelled = false;
    (async () => {
      const { Html5Qrcode } = await import('html5-qrcode');
      if (cancelled) return;
      const s = new Html5Qrcode(id);
      scanner = s;
      await s.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: 240 },
        (text) => {
          const code = text.trim().toUpperCase();
          if (PICKUP_CODE.test(code)) handler.current(code);
        },
        () => undefined,
      );
    })().catch(() => {
      if (!cancelled) setError('The camera is not available. Type the token number instead.');
    });
    return () => {
      cancelled = true;
      void scanner
        ?.stop()
        .then(() => scanner?.clear())
        .catch(() => undefined);
    };
  }, [id]);

  return (
    <div className="space-y-2">
      <div id={id} className="overflow-hidden rounded-card bg-line" aria-label="QR scanner" />
      {error && (
        <p role="alert" className="text-sm text-terracotta">
          {error}
        </p>
      )}
    </div>
  );
}
