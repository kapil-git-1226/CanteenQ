import { describe, expect, it } from 'vitest';
import {
  applyReply,
  commandsToResend,
  newCheckoutSaga,
  type SagaReply,
  type SagaView,
  type Transition,
} from '../../src/domain/saga.js';

const items = [{ menuItemId: 'm1', name: 'Samosa', pricePaise: 1500, qty: 2 }];
const reserved: SagaReply = { type: 'inventory.reserved', items, totalPaise: 3000 };

/** Run replies in order, returning the last transition (state carried forward between them). */
function run(start: SagaView, replies: SagaReply[]): { saga: SagaView; last: Transition } {
  let saga = start;
  let last!: Transition;
  for (const r of replies) {
    last = applyReply(saga, r);
    saga = last.saga;
  }
  return { saga, last };
}

const toPayment = (): SagaView =>
  run(newCheckoutSaga(true), [{ type: 'slot.reserved' }, reserved]).saga;

describe('online checkout saga', () => {
  it('waits for payment after the stock is held, and asks the payment service to start', () => {
    const { saga, last } = run(newCheckoutSaga(true), [{ type: 'slot.reserved' }, reserved]);
    expect(saga.step).toBe('PAYMENT');
    expect(saga.state).toBe('RUNNING');
    expect(last.commands).toEqual(['payment.initiate']);
    expect(last.commands).not.toContain('slot.confirm');
    expect(last.effects).toContainEqual(expect.objectContaining({ kind: 'PRICE' }));
  });

  it('a counter order still goes straight to confirming', () => {
    const { saga, last } = run(newCheckoutSaga(false), [{ type: 'slot.reserved' }, reserved]);
    expect(saga.step).toBe('CONFIRM');
    expect(last.commands).toEqual(['slot.confirm', 'inventory.confirm']);
  });

  it('confirms the reservations only after a captured payment, then places the order', () => {
    const waiting = toPayment();
    const early = applyReply(waiting, { type: 'slot.confirmed' });
    expect(early.changed).toBe(false);

    const paid = applyReply(waiting, { type: 'payment.captured' });
    expect(paid.saga.step).toBe('CONFIRM');
    expect(paid.saga.flags.paymentCaptured).toBe(true);
    expect(paid.commands).toEqual(['slot.confirm', 'inventory.confirm']);
    expect(paid.effects).toEqual([{ kind: 'PAYMENT_STATUS', status: 'CAPTURED' }]);

    const { saga, last } = run(paid.saga, [
      { type: 'slot.confirmed' },
      { type: 'inventory.confirmed' },
    ]);
    expect(saga.state).toBe('COMPLETED');
    expect(last.effects).toEqual([{ kind: 'PLACE' }]);
  });

  it('a failed or unknown payment keeps the saga waiting; initiated shows it as pending', () => {
    const waiting = toPayment();
    for (const [type, status] of [
      ['payment.failed', 'FAILED'],
      ['payment.unknown', 'UNKNOWN'],
      ['payment.initiated', 'PENDING'],
    ] as const) {
      const t = applyReply(waiting, { type });
      expect(t.saga.step).toBe('PAYMENT');
      expect(t.saga.state).toBe('RUNNING');
      expect(t.commands).toEqual([]);
      expect(t.effects).toEqual([{ kind: 'PAYMENT_STATUS', status }]);
    }
  });

  it('ignores payment replies that arrive in the wrong step', () => {
    const early = newCheckoutSaga(true);
    expect(applyReply(early, { type: 'payment.captured' }).changed).toBe(false);
    const confirming = applyReply(toPayment(), { type: 'payment.captured' }).saga;
    expect(applyReply(confirming, { type: 'payment.captured' }).changed).toBe(false);
    expect(applyReply(confirming, { type: 'payment.failed' }).changed).toBe(false);
  });

  it('refunds with the compensation when a confirmation fails after the payment was taken', () => {
    const confirming = applyReply(toPayment(), { type: 'payment.captured' }).saga;
    const t = applyReply(confirming, { type: 'slot.reservation_failed', reasonCode: 'X' });
    expect(t.saga.state).toBe('COMPENSATING');
    expect(t.commands).toEqual(['slot.release', 'inventory.release', 'payment.refund']);
    expect(t.effects).toContainEqual({ kind: 'PAYMENT_STATUS', status: 'REFUND_PENDING' });
  });

  it('does not ask for a refund when nothing was captured', () => {
    const t = applyReply(toPayment(), { type: 'slot.expired' });
    expect(t.commands).toEqual(['slot.release', 'inventory.release']);
    expect(t.effects.some((e) => e.kind === 'PAYMENT_STATUS')).toBe(false);
  });

  it('a capture that arrives during compensation is refunded once, and never rebooks', () => {
    const compensating = applyReply(toPayment(), { type: 'slot.expired' }).saga;
    const late = applyReply(compensating, { type: 'payment.captured' });
    expect(late.saga.state).toBe('COMPENSATING');
    expect(late.commands).toEqual(['payment.refund']);
    expect(late.effects).toEqual([{ kind: 'PAYMENT_STATUS', status: 'REFUND_PENDING' }]);
    expect(late.effects.some((e) => e.kind === 'PLACE')).toBe(false);
    expect(applyReply(late.saga, { type: 'payment.captured' }).changed).toBe(false);
  });

  it('compensation still ends only when both releases are acknowledged', () => {
    const compensating = applyReply(toPayment(), { type: 'slot.expired' }).saga;
    const { saga, last } = run(compensating, [
      { type: 'payment.captured' },
      { type: 'slot.released' },
      { type: 'inventory.released' },
    ]);
    expect(saga.state).toBe('FAILED');
    expect(last.effects).toEqual([{ kind: 'FAIL', reason: 'RESERVATION_EXPIRED' }]);
  });

  it('re-sends payment.initiate while waiting, and only the unconfirmed commands afterwards', () => {
    expect(commandsToResend(toPayment())).toEqual(['payment.initiate']);
    const confirming = applyReply(toPayment(), { type: 'payment.captured' }).saga;
    expect(commandsToResend(confirming)).toEqual(['slot.confirm', 'inventory.confirm']);
  });
});
