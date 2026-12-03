import type { Server as HttpServer } from 'node:http';
import { outletIdSchema } from '@canteenq/contracts';
import { verifyAccessToken, type PublicKey } from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';
import { metrics } from '@canteenq/messaging';
import { Server, type Socket } from 'socket.io';
import { z } from 'zod';
import type { Emission } from '../domain/emissions.js';
import { canJoinOrderRoom, canJoinStaffRoom, rooms, type Actor } from '../domain/rooms.js';
import type { OrderAccessSource } from '../services/order-access.js';

export interface RealtimeOptions {
  http: HttpServer;
  logger: Logger;
  clientOrigin: string;
  accessPublicKey: PublicKey;
  issuer: string;
  audience: string;
  orders: OrderAccessSource;
  /** Test hook. */
  now?: () => Date;
}

export interface Realtime {
  io: Server;
  emit: (emissions: Emission[]) => void;
  close: () => Promise<void>;
}

type Ack = (r: { ok: true } | { ok: false; error: string }) => void;
const orderIdPayload = z.object({ orderId: z.string().regex(/^[0-9a-f]{24}$/i) });
const outletPayload = z.object({ outletId: outletIdSchema });

const reply = (ack: unknown, r: Parameters<Ack>[0]) => {
  if (typeof ack === 'function') (ack as Ack)(r);
};

/**
 * Socket.io server (planning.md section 8). The handshake carries the access token; a socket with
 * no valid token never connects. Joining anything beyond your own user room is checked: an order
 * room only for its owner, its outlet's staff or an admin (confirmed with the order service), a
 * kitchen room only for that outlet's staff or an admin. When the token expires the socket is told
 * and disconnected, and the client reconnects with a fresh token. Delivery is best effort: the
 * HTTP read model is the source of truth, and clients refetch after every reconnect.
 */
export function createRealtime(o: RealtimeOptions): Realtime {
  const now = o.now ?? (() => new Date());
  const io = new Server(o.http, {
    cors: { origin: o.clientOrigin, credentials: true },
    // Browsers send the token in `auth`, never in the URL, so it stays out of access logs.
    serveClient: false,
  });

  io.use(async (socket, next) => {
    const token = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
    if (typeof token !== 'string' || token.length === 0) return next(new Error('UNAUTHENTICATED'));
    try {
      const claims = await verifyAccessToken(token, {
        publicKey: o.accessPublicKey,
        issuer: o.issuer,
        audience: o.audience,
        now,
      });
      socket.data['actor'] = {
        sub: claims.sub,
        role: claims.role,
        outletId: claims.outletId,
      } satisfies Actor;
      socket.data['exp'] = claims.exp;
      next();
    } catch {
      next(new Error('UNAUTHENTICATED'));
    }
  });

  io.on('connection', (socket: Socket) => {
    const actor = socket.data['actor'] as Actor;
    metrics.inc('sockets_connected_total', { role: actor.role });
    metrics.set('sockets_current', io.engine.clientsCount);
    void socket.join(rooms.user(actor.sub));
    // Staff are placed in their own outlet's kitchen room; an admin asks for the outlet they watch.
    if (actor.role === 'staff' && actor.outletId) void socket.join(rooms.staff(actor.outletId));

    // Token expiry: tell the client, then disconnect, so a stale session cannot keep listening.
    const msLeft = (socket.data['exp'] as number) * 1000 - now().getTime();
    const timer = setTimeout(
      () => {
        socket.emit('auth:expired');
        socket.disconnect(true);
      },
      Math.max(0, msLeft),
    );
    timer.unref();
    socket.on('disconnect', () => {
      clearTimeout(timer);
      metrics.set('sockets_current', io.engine.clientsCount);
    });

    socket.on('order:join', async (raw: unknown, ack: unknown) => {
      const parsed = orderIdPayload.safeParse(raw);
      if (!parsed.success) return reply(ack, { ok: false, error: 'INVALID' });
      try {
        const order = await o.orders.get(parsed.data.orderId);
        // Same answer for "no such order" and "not yours", so ids cannot be probed.
        if (!order || !canJoinOrderRoom(actor, order)) {
          return reply(ack, { ok: false, error: 'NOT_FOUND' });
        }
        await socket.join(rooms.order(order.orderId));
        reply(ack, { ok: true });
      } catch (err) {
        o.logger.warn({ err: (err as Error).message }, 'order access lookup failed');
        reply(ack, { ok: false, error: 'UNAVAILABLE' });
      }
    });

    socket.on('outlet:join', async (raw: unknown, ack: unknown) => {
      const parsed = outletPayload.safeParse(raw);
      if (!parsed.success) return reply(ack, { ok: false, error: 'INVALID' });
      if (!canJoinStaffRoom(actor, parsed.data.outletId)) {
        return reply(ack, { ok: false, error: 'FORBIDDEN' });
      }
      await socket.join(rooms.staff(parsed.data.outletId));
      reply(ack, { ok: true });
    });

    // Public menu and slot invalidations for one outlet: any signed-in user, nothing personal.
    socket.on('public:join', async (raw: unknown, ack: unknown) => {
      const parsed = outletPayload.safeParse(raw);
      if (!parsed.success) return reply(ack, { ok: false, error: 'INVALID' });
      await socket.join([rooms.menu(parsed.data.outletId), rooms.slots(parsed.data.outletId)]);
      reply(ack, { ok: true });
    });
  });

  return {
    io,
    emit: (emissions) => {
      for (const e of emissions) {
        io.to(e.room).emit(e.event, e.payload);
        metrics.inc('sockets_emitted_total', { event: e.event });
      }
    },
    close: () =>
      new Promise<void>((resolve) => {
        void io.close(() => resolve());
      }),
  };
}
