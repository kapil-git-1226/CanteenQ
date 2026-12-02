import { describe, expect, it } from 'vitest';
import {
  applyReply,
  beginCompensation,
  commandsToResend,
  mapFailureReason,
  newCancelSaga,
  newCheckoutSaga,
  nextAttemptDelayMs,
  type SagaEffect,
  type SagaReply,
  type SagaView,
} from '../../src/domain/saga.js';

const items = [{ menuItemId: 'm1', name: 'Samosa', pricePaise: 2000, qty: 2 }];
const reply = {
  slotReserved: { type: 'slot.reserved' } as SagaReply,
  slotConfirmed: { type: 'slot.confirmed' } as SagaReply,
  slotReleased: { type: 'slot.released' } as SagaReply,
  slotExpired: { type: 'slot.expired' } as SagaReply,
  slotFailed: (reasonCode: string): SagaReply => ({ type: 'slot.reservation_failed', reasonCode }),
  invReserved: { type: 'inventory.reserved', items, totalPaise: 4000 } as SagaReply,
  invConfirmed: { type: 'inventory.confirmed' } as SagaReply,
  invReleased: { type: 'inventory.released' } as SagaReply,
  invExpired: { type: 'inventory.expired' } as SagaReply,
  invFailed: (reasonCode: string): SagaReply => ({
    type: 'inventory.reservation_failed',
    reasonCode,
  }),
};

/** Feed replies in order, collecting every command and effect, like the service layer would. */
function run(start: SagaView, replies: SagaReply[]) {
  let saga = start;
  const commands: string[] = [];
  const effects: SagaEffect[] = [];
  for (const r of replies) {
    const t = applyReply(saga, r);
    saga = t.saga;
    commands.push(...t.commands);
    effects.push(...t.effects);
  }
  return { saga, commands, effects };
}

describe('the happy path', () => {
  it('reserves the slot, then the stock, then confirms both and places the order', () => {
    const r = run(newCheckoutSaga(), [
      reply.slotReserved,
      reply.invReserved,
      reply.slotConfirmed,
      reply.invConfirmed,
    ]);
    expect(r.commands).toEqual(['inventory.reserve', 'slot.confirm', 'inventory.confirm']);
    expect(r.effects).toEqual([{ kind: 'PRICE', items, totalPaise: 4000 }, { kind: 'PLACE' }]);
    expect(r.saga).toMatchObject({ state: 'COMPLETED', step: 'DONE' });
  });

  it('the two confirmations may arrive in either order, and only the second places the order', () => {
    for (const order of [
      [reply.slotConfirmed, reply.invConfirmed],
      [reply.invConfirmed, reply.slotConfirmed],
    ]) {
      const afterFirst = run(newCheckoutSaga(), [reply.slotReserved, reply.invReserved, order[0]!]);
      expect(afterFirst.effects.some((e) => e.kind === 'PLACE')).toBe(false);
      expect(afterFirst.saga.state).toBe('RUNNING');
      const afterSecond = run(afterFirst.saga, [order[1]!]);
      expect(afterSecond.effects).toEqual([{ kind: 'PLACE' }]);
    }
  });

  it('never places the order on a single confirmation, however often it is repeated', () => {
    const r = run(newCheckoutSaga(), [
      reply.slotReserved,
      reply.invReserved,
      reply.slotConfirmed,
      reply.slotConfirmed,
      reply.slotConfirmed,
    ]);
    expect(r.effects.some((e) => e.kind === 'PLACE')).toBe(false);
    expect(r.saga.state).toBe('RUNNING');
  });
});

describe('failures start compensation that releases both resources', () => {
  it.each([
    ['the slot is full', [reply.slotFailed('SLOT_FULL')], 'SLOT_FULL'],
    ['the slot is closed', [reply.slotFailed('SLOT_CLOSED')], 'SLOT_CLOSED'],
    ['the outlet is inactive', [reply.slotFailed('OUTLET_INACTIVE')], 'OUTLET_INACTIVE'],
    [
      'stock is insufficient after the slot was held',
      [reply.slotReserved, reply.invFailed('INSUFFICIENT_STOCK')],
      'INSUFFICIENT_STOCK',
    ],
    [
      'an item is unavailable',
      [reply.slotReserved, reply.invFailed('ITEM_UNAVAILABLE')],
      'ITEM_UNAVAILABLE',
    ],
  ])('when %s', (_label, replies, expected) => {
    const r = run(newCheckoutSaga(), replies);
    expect(r.saga).toMatchObject({ state: 'COMPENSATING', failureReason: expected });
    expect(r.commands.slice(-2)).toEqual(['slot.release', 'inventory.release']);
    expect(r.effects).toContainEqual({ kind: 'BEGIN_COMPENSATION', reason: expected });
    expect(r.effects.some((e) => e.kind === 'PLACE')).toBe(false);
  });

  it('is FAILED only after both releases are acknowledged', () => {
    const start = run(newCheckoutSaga(), [reply.slotFailed('SLOT_FULL')]);
    const oneAck = run(start.saga, [reply.slotReleased]);
    expect(oneAck.saga.state).toBe('COMPENSATING');
    expect(oneAck.effects).toEqual([]);
    const bothAck = run(oneAck.saga, [reply.invReleased]);
    expect(bothAck.saga).toMatchObject({ state: 'FAILED', step: 'DONE' });
    expect(bothAck.effects).toEqual([{ kind: 'FAIL', reason: 'SLOT_FULL' }]);
  });

  it('a failed confirmation after a successful one compensates both', () => {
    const r = run(newCheckoutSaga(), [
      reply.slotReserved,
      reply.invReserved,
      reply.slotConfirmed,
      reply.invFailed('RESERVATION_EXPIRED'),
    ]);
    expect(r.saga).toMatchObject({ state: 'COMPENSATING', failureReason: 'RESERVATION_EXPIRED' });
    expect(r.commands.slice(-2)).toEqual(['slot.release', 'inventory.release']);
  });

  it('a hold that expires before it was confirmed compensates; a confirmed one does not', () => {
    const expired = run(newCheckoutSaga(), [reply.slotReserved, reply.slotExpired]);
    expect(expired.saga.state).toBe('COMPENSATING');
    const stockExpired = run(newCheckoutSaga(), [
      reply.slotReserved,
      reply.invReserved,
      reply.invExpired,
    ]);
    expect(stockExpired.saga.state).toBe('COMPENSATING');

    const confirmed = run(newCheckoutSaga(), [
      reply.slotReserved,
      reply.invReserved,
      reply.slotConfirmed,
      reply.slotExpired, // cannot really happen, but must never undo a confirmation
    ]);
    expect(confirmed.saga.state).toBe('RUNNING');
  });

  it('compensation for an unknown failure code reports UNKNOWN', () => {
    expect(mapFailureReason('SOMETHING_NEW')).toBe('UNKNOWN');
    expect(mapFailureReason('DUPLICATE_PAYLOAD_MISMATCH')).toBe('UNKNOWN');
    expect(mapFailureReason('SLOT_FULL')).toBe('SLOT_FULL');
  });

  it('the deadline starts compensation with CHECKOUT_TIMEOUT', () => {
    const t = beginCompensation(newCheckoutSaga(), 'CHECKOUT_TIMEOUT');
    expect(t.saga).toMatchObject({ state: 'COMPENSATING', failureReason: 'CHECKOUT_TIMEOUT' });
    expect(t.commands).toEqual(['slot.release', 'inventory.release']);
    expect(beginCompensation(t.saga, 'CHECKOUT_TIMEOUT').changed).toBe(false);
  });
});

describe('duplicate and stale replies are ignored', () => {
  it('ignores a reply that does not belong to the current step', () => {
    const atStock = run(newCheckoutSaga(), [reply.slotReserved]).saga;
    for (const r of [
      reply.slotReserved,
      reply.slotConfirmed,
      reply.invConfirmed,
      reply.slotReleased,
    ]) {
      expect(applyReply(atStock, r).changed).toBe(false);
    }
  });

  it('ignores a late failure echo once the saga moved past that step', () => {
    const atConfirm = run(newCheckoutSaga(), [reply.slotReserved, reply.invReserved]).saga;
    // slot.reservation_failed during CONFIRM means the confirm failed, so it does compensate...
    expect(applyReply(atConfirm, reply.slotFailed('X')).saga.state).toBe('COMPENSATING');
    // ...but a stock failure echo while still at RESERVE_STOCK->CONFIRM boundaries is only valid
    // for the step in flight, and a failure arriving after completion is ignored entirely.
    const done = run(newCheckoutSaga(), [
      reply.slotReserved,
      reply.invReserved,
      reply.slotConfirmed,
      reply.invConfirmed,
    ]).saga;
    for (const r of [
      reply.slotFailed('SLOT_FULL'),
      reply.invFailed('INSUFFICIENT_STOCK'),
      reply.slotExpired,
    ]) {
      expect(applyReply(done, r).changed).toBe(false);
    }
  });

  it('ignores replies for a saga that is already settled', () => {
    const failed = run(newCheckoutSaga(), [
      reply.slotFailed('SLOT_FULL'),
      reply.slotReleased,
      reply.invReleased,
    ]).saga;
    expect(failed.state).toBe('FAILED');
    for (const r of Object.values(reply)) {
      if (typeof r === 'function') continue;
      expect(applyReply(failed, r).changed).toBe(false);
    }
  });

  it('a duplicate release acknowledgement does not change anything', () => {
    const compensating = run(newCheckoutSaga(), [
      reply.slotFailed('SLOT_FULL'),
      reply.slotReleased,
    ]).saga;
    expect(applyReply(compensating, reply.slotReleased).changed).toBe(false);
  });

  it('a late release acknowledgement resolves a saga flagged for review', () => {
    const review: SagaView = {
      ...newCheckoutSaga(),
      state: 'NEEDS_REVIEW',
      step: 'RELEASE',
      failureReason: 'CHECKOUT_TIMEOUT',
    };
    const r = run(review, [reply.slotReleased, reply.invReleased]);
    expect(r.saga.state).toBe('FAILED');
    expect(r.effects).toEqual([{ kind: 'FAIL', reason: 'CHECKOUT_TIMEOUT' }]);
  });
});

describe('cancellation', () => {
  it('is complete only when both releases are acknowledged, then reports CANCELLED', () => {
    const one = run(newCancelSaga(), [reply.invReleased]);
    expect(one.saga.state).toBe('COMPENSATING');
    expect(one.effects).toEqual([]);
    const both = run(one.saga, [reply.slotReleased]);
    expect(both.saga).toMatchObject({ state: 'COMPLETED', step: 'DONE' });
    expect(both.effects).toEqual([{ kind: 'CANCELLED' }]);
  });
});

describe('recovery helpers', () => {
  it('re-sends only the commands still waiting for an answer', () => {
    expect(commandsToResend(newCheckoutSaga())).toEqual(['slot.reserve']);
    const stock = run(newCheckoutSaga(), [reply.slotReserved]).saga;
    expect(commandsToResend(stock)).toEqual(['inventory.reserve']);
    const confirming = run(stock, [reply.invReserved]).saga;
    expect(commandsToResend(confirming)).toEqual(['slot.confirm', 'inventory.confirm']);
    const half = run(confirming, [reply.slotConfirmed]).saga;
    expect(commandsToResend(half)).toEqual(['inventory.confirm']);
    const comp = run(newCheckoutSaga(), [reply.slotFailed('SLOT_FULL'), reply.invReleased]).saga;
    expect(commandsToResend(comp)).toEqual(['slot.release']);
    expect(commandsToResend({ ...comp, state: 'FAILED' })).toEqual([]);
    expect(commandsToResend({ ...comp, state: 'COMPLETED' })).toEqual([]);
  });

  it('backs off exponentially and is capped', () => {
    expect(nextAttemptDelayMs(1, 15_000)).toBe(15_000);
    expect(nextAttemptDelayMs(2, 15_000)).toBe(30_000);
    expect(nextAttemptDelayMs(3, 15_000)).toBe(60_000);
    expect(nextAttemptDelayMs(10, 15_000)).toBe(60_000);
    expect(nextAttemptDelayMs(0, 15_000)).toBe(15_000);
  });
});

describe('safety under any ordering of replies', () => {
  const all: SagaReply[] = [
    reply.slotReserved,
    reply.slotConfirmed,
    reply.slotReleased,
    reply.slotExpired,
    reply.slotFailed('SLOT_FULL'),
    reply.invReserved,
    reply.invConfirmed,
    reply.invReleased,
    reply.invExpired,
    reply.invFailed('INSUFFICIENT_STOCK'),
  ];

  // A tiny deterministic generator, so a failure is reproducible.
  const lcg = (seed: number) => () =>
    (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;

  it('never places an order unless both confirmations arrived, and never both places and fails', () => {
    const rand = lcg(42);
    for (let run_ = 0; run_ < 3000; run_++) {
      let saga = newCheckoutSaga();
      let placed = 0;
      let failed = 0;
      let terminal = false;
      for (let i = 0; i < 12; i++) {
        const r = all[Math.floor(rand() * all.length)]!;
        const t = applyReply(saga, r);
        if (terminal) expect(t.changed, 'a settled saga must not change').toBe(false);
        for (const e of t.effects) {
          if (e.kind === 'PLACE') {
            placed += 1;
            expect(t.saga.flags.slotConfirmed && t.saga.flags.inventoryConfirmed).toBe(true);
          }
          if (e.kind === 'FAIL') {
            failed += 1;
            expect(t.saga.flags.slotReleased && t.saga.flags.inventoryReleased).toBe(true);
          }
        }
        saga = t.saga;
        if (saga.state === 'COMPLETED' || saga.state === 'FAILED') terminal = true;
      }
      expect(placed).toBeLessThanOrEqual(1);
      expect(failed).toBeLessThanOrEqual(1);
      expect(placed + failed).toBeLessThanOrEqual(1);
    }
  });
});
