import { loadPrivateKeyFile, loadPublicKeyFile, type PublicKey } from '@canteenq/http-common';
import { MockProvider } from '../providers/mock.provider.js';
import { RazorpayProvider } from '../providers/razorpay.provider.js';
import type { PaymentProvider } from '../providers/types.js';
import { OrderCheckoutClient, type OrderCheckoutSource } from '../services/order-client.js';
import type { PaymentTuning } from '../services/payment.service.js';
import type { Env } from './env.js';
import { SERVICE_NAME } from './logger.js';

export interface PaymentContext {
  accessPublicKey: PublicKey;
  provider: PaymentProvider;
  orders: OrderCheckoutSource;
  tuning: PaymentTuning;
}

export function buildProvider(env: Env): PaymentProvider {
  if (env.PAYMENT_PROVIDER === 'razorpay') {
    return new RazorpayProvider({
      keyId: env.RAZORPAY_KEY_ID!,
      keySecret: env.RAZORPAY_KEY_SECRET!,
      baseUrl: env.RAZORPAY_API_BASE,
      timeoutMs: env.PROVIDER_TIMEOUT_MS,
    });
  }
  return new MockProvider();
}

export async function loadPaymentContext(env: Env): Promise<PaymentContext> {
  return {
    accessPublicKey: await loadPublicKeyFile(env.JWT_PUBLIC_KEY_PATH),
    provider: buildProvider(env),
    orders: new OrderCheckoutClient({
      orderUrl: env.ORDER_URL,
      privateKey: await loadPrivateKeyFile(env.SERVICE_PRIVATE_KEY_PATH),
      issuer: SERVICE_NAME,
    }),
    tuning: {
      pollGapMs: env.RECONCILE_POLL_GAP_MS,
      lateGraceMs: env.LATE_CAPTURE_GRACE_MS,
      maxProviderCalls: env.PROVIDER_MAX_ATTEMPTS,
      leaseMs: 30_000,
    },
  };
}
