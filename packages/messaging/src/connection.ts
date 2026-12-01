import type { Logger } from '@canteenq/logger';
import { maskUri } from '@canteenq/logger';
import { connect, type ChannelModel, type ConfirmChannel } from 'amqplib';

export interface BrokerConnectionOptions {
  url: string;
  logger: Logger;
  initialDelayMs?: number;
  maxDelayMs?: number;
}

type ReadyHook = (conn: BrokerConnection) => Promise<void>;

/**
 * Broker connection that reconnects forever with capped exponential backoff (runtime recovery,
 * not only startup). `onReady` hooks re-run after each reconnect to re-declare topology and
 * restart consumers.
 */
export class BrokerConnection {
  private model: ChannelModel | undefined;
  private publishChannel: ConfirmChannel | undefined;
  private stopped = false;
  private connecting: Promise<void> | undefined;
  private readonly hooks: ReadyHook[] = [];
  private timer: NodeJS.Timeout | undefined;
  private attempt = 0;

  constructor(private readonly options: BrokerConnectionOptions) {}

  get isConnected(): boolean {
    return this.model !== undefined;
  }

  onReady(hook: ReadyHook): void {
    this.hooks.push(hook);
  }

  /** Resolve after the first successful connection (retrying in the background until then). */
  async start(): Promise<void> {
    await this.connectLoop();
  }

  private async connectLoop(): Promise<void> {
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      while (!this.stopped) {
        try {
          await this.connectOnce();
          this.attempt = 0;
          return;
        } catch (err) {
          this.attempt += 1;
          const base = this.options.initialDelayMs ?? 500;
          const cap = this.options.maxDelayMs ?? 10_000;
          const delay = Math.min(cap, base * 2 ** (this.attempt - 1));
          this.options.logger.warn(
            {
              attempt: this.attempt,
              delayMs: delay,
              err: err instanceof Error ? err.message : err,
            },
            `rabbitmq not available (${maskUri(this.options.url)}), retrying`,
          );
          await new Promise<void>((r) => {
            this.timer = setTimeout(r, delay);
          });
        }
      }
    })().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  private async connectOnce(): Promise<void> {
    const model = await connect(this.options.url);
    model.on('error', (err: Error) => {
      this.options.logger.error({ err: err.message }, 'rabbitmq connection error');
    });
    model.on('close', () => {
      if (this.model === model) {
        this.model = undefined;
        this.publishChannel = undefined;
        if (!this.stopped) {
          this.options.logger.warn('rabbitmq connection closed, reconnecting');
          void this.connectLoop();
        }
      }
    });
    try {
      this.publishChannel = await model.createConfirmChannel();
      this.publishChannel.on('error', (err: Error) => {
        this.options.logger.error({ err: err.message }, 'rabbitmq publish channel error');
      });
      this.model = model;
      for (const hook of this.hooks) await hook(this);
      this.options.logger.info('rabbitmq connected');
    } catch (err) {
      this.model = undefined;
      this.publishChannel = undefined;
      await model.close().catch(() => undefined);
      throw err;
    }
  }

  getPublishChannel(): ConfirmChannel {
    if (!this.publishChannel) throw new Error('rabbitmq not connected');
    return this.publishChannel;
  }

  async createChannel() {
    if (!this.model) throw new Error('rabbitmq not connected');
    return this.model.createChannel();
  }

  async createConfirmChannel() {
    if (!this.model) throw new Error('rabbitmq not connected');
    return this.model.createConfirmChannel();
  }

  async close(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    const model = this.model;
    this.model = undefined;
    this.publishChannel = undefined;
    if (model) await model.close().catch(() => undefined);
  }

  /** Readiness probe: connected and the publish channel is usable. */
  async check(): Promise<void> {
    if (!this.model || !this.publishChannel) throw new Error('rabbitmq not connected');
  }
}
