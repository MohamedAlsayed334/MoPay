import { TopUpNetAdapter } from './topupnet.adapter';
import { BillerGatewayFactory } from '../biller-gateway.factory';
import {
  startMockBillers,
  type RunningMockBillers,
} from '../../../testing/mock-billers';

describe('TopUpNet async REST adapter + factory (issue #25, US-14)', () => {
  let mock: RunningMockBillers;
  let baseUrl: string;

  beforeAll(async () => {
    mock = await startMockBillers({ topupnetCallbackDelayMs: 5000 });
    baseUrl = mock.baseUrl;
  });

  afterAll(async () => {
    await mock?.stop();
  });

  beforeEach(async () => {
    await fetch(`${baseUrl}/mock/reset`, { method: 'POST' });
  });

  function adapter(timeoutMs = 1000): TopUpNetAdapter {
    return new TopUpNetAdapter({
      baseUrl,
      timeoutMs,
      callbackUrl: `${baseUrl}/callbacks/disabled-in-adapter-spec`,
    });
  }

  it('inquires a phone number and returns the 100.00 amount due', async () => {
    const result = await adapter().inquire({ accountRef: '01012345678' });
    expect(result.amount).toBe('100.00');
    expect(result.billerReference).toMatch(/^TU-BILL-01012345678/);
  });

  it('US-14: paying returns ACCEPTED and keeps the payment pending', async () => {
    const result = await adapter().pay({
      reference: 'PAY-TU-1001',
      accountRef: '01012345678',
      amount: '100.00',
    });
    expect(result).toEqual({
      outcome: 'ACCEPTED',
      billerReference: 'TU-PAY-TU-1001',
    });
  });

  it('requery returns TIMEOUT while the mock still reports accepted', async () => {
    await adapter().pay({
      reference: 'PAY-TU-1002',
      accountRef: '01012345678',
      amount: '100.00',
    });
    const result = await adapter().requery({
      reference: 'PAY-TU-1002',
      accountRef: '01012345678',
    });
    expect(result).toEqual({ outcome: 'TIMEOUT' });
  });

  it('US-14: an unreachable biller returns TIMEOUT on pay', async () => {
    const unreachable = new TopUpNetAdapter({
      baseUrl: 'http://127.0.0.1:1',
      timeoutMs: 500,
      callbackUrl: `${baseUrl}/callbacks/unreachable`,
    });
    await expect(
      unreachable.pay({
        reference: 'PAY-TU-1003',
        accountRef: '01012345678',
        amount: '100.00',
      }),
    ).resolves.toEqual({ outcome: 'TIMEOUT' });
  });

  it('Factory: returns the TopUpNet adapter for the TOPUPNET biller code', () => {
    const factory = new BillerGatewayFactory({
      electrocoBaseUrl: baseUrl,
      aquacoBaseUrl: baseUrl,
      topupnetBaseUrl: baseUrl,
      topupnetCallbackUrl: `${baseUrl}/callbacks/topupnet`,
      electrocoTimeoutMs: 1000,
      aquacoTimeoutMs: 1000,
      topupnetTimeoutMs: 1000,
      electrocoApiVersion: 'v1',
    });
    expect(factory.forBiller('topupnet')).toBeInstanceOf(TopUpNetAdapter);
    expect(factory.forBiller('TopUpNet')).toBeDefined();
  });
});
