import { Badge } from '../../components/ui/Badge';
import { useGatewayHealth, type ServiceStatus } from '../../hooks/useGatewayHealth';

const tone = (s: ServiceStatus) => (s === 'up' ? 'success' : s === 'down' ? 'danger' : 'neutral');
const label = (s: ServiceStatus) => (s === 'not_enabled' ? 'not enabled' : s);

/**
 * Phase 0 shell page. It shows platform status only: no product screens exist yet
 * (landing, auth, menu and checkout arrive in later phases).
 */
export function FoundationPage() {
  const { state, retry } = useGatewayHealth();

  return (
    <section aria-labelledby="foundation-title" className="space-y-6">
      <div>
        <h1 id="foundation-title" className="text-4xl text-ink">
          Platform foundation
        </h1>
        <div className="double-rule mt-3 max-w-xs" aria-hidden />
        <p className="mt-4 max-w-prose text-ink-soft">
          Infrastructure skeleton for the CanteenQ microservices. Product screens arrive in later
          phases.
        </p>
      </div>

      <div className="card p-6">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-2xl">Service status</h2>
          <button
            type="button"
            onClick={() => void retry()}
            className="min-h-[44px] rounded-control border border-line px-4 text-sm font-medium text-ink hover:border-maroon"
          >
            Refresh
          </button>
        </div>

        {state.phase === 'loading' && (
          <div aria-busy="true" aria-label="Loading service status" className="mt-4 space-y-2">
            <div className="skeleton h-6 w-1/2" />
            <div className="skeleton h-6 w-2/3" />
            <div className="skeleton h-6 w-1/3" />
          </div>
        )}

        {state.phase === 'error' && (
          <div role="alert" className="mt-4 text-terracotta">
            <p>{state.message}</p>
            <button
              type="button"
              onClick={() => void retry()}
              className="mt-2 min-h-[44px] rounded-control bg-maroon px-4 text-sm font-medium text-white hover:bg-maroon-dark"
            >
              Retry
            </button>
          </div>
        )}

        {state.phase === 'ready' && (
          <ul className="mt-4 grid gap-2 sm:grid-cols-2" aria-label="Services">
            {Object.entries(state.checks).map(([name, status]) => (
              <li
                key={name}
                className="flex items-center justify-between border-b border-line py-2"
              >
                <span className="capitalize">{name}</span>
                <Badge tone={tone(status)}>{label(status)}</Badge>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
