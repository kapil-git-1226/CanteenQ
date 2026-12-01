import type { Server } from 'node:http';
import type { Logger } from '@canteenq/logger';

type CleanupHook = { name: string; run: () => Promise<void> };

/** Tracks shutdown state so readiness can flip to 503 before connections drain. */
export class Lifecycle {
  private shuttingDown = false;
  private readonly hooks: CleanupHook[] = [];

  get isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  /** Hooks run in reverse registration order (last started, first stopped). */
  onShutdown(name: string, run: () => Promise<void>): void {
    this.hooks.push({ name, run });
  }

  async shutdown(logger: Logger, server?: Server, timeoutMs = 10_000): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    logger.info('shutdown started');
    const timer = setTimeout(() => {
      logger.error('shutdown timed out, forcing exit');
      process.exit(1);
    }, timeoutMs);
    timer.unref();
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
      });
    }
    for (const hook of [...this.hooks].reverse()) {
      try {
        await hook.run();
        logger.info({ hook: hook.name }, 'shutdown hook done');
      } catch (err) {
        logger.error({ err, hook: hook.name }, 'shutdown hook failed');
      }
    }
    clearTimeout(timer);
    logger.info('shutdown complete');
  }
}

export function installSignalHandlers(
  lifecycle: Lifecycle,
  logger: Logger,
  server: Server,
  exit: (code: number) => void = (c) => process.exit(c),
): void {
  const handler = (signal: string) => {
    logger.info({ signal }, 'signal received');
    void lifecycle.shutdown(logger, server).then(() => exit(0));
  };
  process.once('SIGTERM', () => handler('SIGTERM'));
  process.once('SIGINT', () => handler('SIGINT'));
}
