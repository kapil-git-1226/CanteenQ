import type { PaymentProvider, ProviderPayment, ProviderRefund } from './types.js';

/**
 * Offline provider for CI and demos. It is deterministic and holds no state: the same receipt
 * always yields the same order id, and a customer "paying" is simulated by sending a correctly
 * signed webhook, exactly as the real provider would. It never charges anyone.
 */
export class MockProvider implements PaymentProvider {
  readonly name = 'mock' as const;
  readonly publicKeyId = null;

  async createOrder(input: { receipt: string }): Promise<{ providerOrderId: string }> {
    return { providerOrderId: `order_mock_${input.receipt}` };
  }

  async findOrderByReceipt(receipt: string): Promise<{ providerOrderId: string } | null> {
    return { providerOrderId: `order_mock_${receipt}` };
  }

  async listOrderPayments(): Promise<ProviderPayment[]> {
    return [];
  }

  async capturePayment(): Promise<void> {
    // Mock payments arrive already captured.
  }

  async createRefund(input: { receipt: string }): Promise<ProviderRefund> {
    return { id: `rfnd_mock_${input.receipt}`, status: 'processed' };
  }

  async findRefund(_paymentId: string, receipt: string): Promise<ProviderRefund | null> {
    return { id: `rfnd_mock_${receipt}`, status: 'processed' };
  }
}
