import { ElectroCoV1Adapter } from './electroco-v1.adapter';
import {
  BillerUnavailableError,
  BillNotFoundError,
} from '../biller-gateway';
import { BillerGatewayFactory } from '../biller-gateway.factory';
import {
  startMockBillers,
  type RunningMockBillers,
} from '../../../testing/mock-billers';

describe('ElectroCo v1 adapter + factory (issue #20, US-8/US-9)', () => {
  let mock: RunningMockBillers;
  let baseUrl: string;

  beforeAll(async () => {
    mock = await startMockBillers();
    baseUrl = mock.baseUrl;
  });

  afterAll(async () => {
    await mock?.stop();
  });

  function adapter(timeoutMs = 1000): ElectroCoV1Adapter {
    return new ElectroCoV1Adapter({ baseUrl, timeoutMs });
  }

  it('US-8: inquiring a valid meter returns the 350.00 amount due and a bill reference', async () => {
    const result = await adapter().inquire({ accountRef: 'METER-001' });
    expect(result.amount).toBe('350.00');
    expect(result.billerReference).toMatch(/^EC-BILL-METER-001/);
  });

  it('US-8: an unknown meter throws BILL_NOT_FOUND', async () => {
    await expect(
      adapter().inquire({ accountRef: 'UNKNOWN-999' }),
    ).rejects.toBeInstanceOf(BillNotFoundError);
    await expect(
      adapter().inquire({ accountRef: 'UNKNOWN-999' }),
    ).rejects.toMatchObject({ code: 'BILL_NOT_FOUND' });
  });

  it('US-8: an unreachable biller throws BILLER_UNAVAILABLE', async () => {
    await expect(
      adapter().inquire({ accountRef: 'METER-DOWN' }),
    ).rejects.toMatchObject({ code: 'BILLER_UNAVAILABLE' });
    await expect(
      new ElectroCoV1Adapter({ baseUrl: 'http://127.0.0.1:1', timeoutMs: 500 }).inquire({
        accountRef: 'METER-001',
      }),
    ).rejects.toBeInstanceOf(BillerUnavailableError);
  });

  it('US-9: paying a valid meter returns CONFIRMED with a biller reference', async () => {
    const result = await adapter().pay({
      reference: 'PAY-1001',
      accountRef: 'METER-001',
      amount: '350.00',
    });
    expect(result).toEqual({
      outcome: 'CONFIRMED',
      billerReference: 'EC-RCPT-PAY-1001',
    });
  });

  it('maps a biller refusal to REFUSED and a 12s biller to TIMEOUT', async () => {
    await expect(
      adapter().pay({
        reference: 'PAY-1002',
        accountRef: 'METER-REFUSE',
        amount: '350.00',
      }),
    ).resolves.toEqual({ outcome: 'REFUSED', reason: 'BILLER_REFUSED' });

    await expect(
      adapter(50).pay({
        reference: 'PAY-1003',
        accountRef: 'METER-TIMEOUT12',
        amount: '350.00',
      }),
    ).resolves.toEqual({ outcome: 'TIMEOUT' });
  });

  it('fetchSettlement parses the ElectroCo settlement CSV into normalised records', async () => {
    await fetch(`${baseUrl}/mock/reset`, { method: 'POST' });
    await fetch(`${baseUrl}/mock/electroco/settlement`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        lines: [
          {
            reference: 'PAY-SET-1',
            meterNumber: 'METER-SET-1',
            amount: '350',
            paidAt: '2026-12-18T10:00:00.000Z',
          },
          {
            reference: 'PAY-SET-2',
            meterNumber: 'METER-SET-2',
            amount: '180.50',
            paidAt: '2026-12-17T09:00:00.000Z',
          },
        ],
      }),
    });

    const records = await adapter().fetchSettlement('2026-12-18');
    expect(records).toEqual([
      {
        reference: 'PAY-SET-1',
        accountRef: 'METER-SET-1',
        amount: '350.00',
        paidAt: '2026-12-18T10:00:00.000Z',
      },
    ]);
  });

  it('Factory: returns the ElectroCo v1 adapter for the ELECTROCO biller code', () => {
    const factory = new BillerGatewayFactory({
      electrocoBaseUrl: baseUrl,
      aquacoBaseUrl: baseUrl,
      electrocoTimeoutMs: 1000,
      aquacoTimeoutMs: 1000,
      electrocoApiVersion: 'v1',
    });
    const gateway = factory.forBiller('electroco');
    expect(gateway).toBeInstanceOf(ElectroCoV1Adapter);
    expect(factory.forBiller('ElectroCo')).toBeDefined();
  });

  it('Factory: rejects an unknown biller code and an unsupported ElectroCo version', () => {
    expect(() =>
      new BillerGatewayFactory({
        electrocoBaseUrl: baseUrl,
        aquacoBaseUrl: baseUrl,
        electrocoTimeoutMs: 1000,
        aquacoTimeoutMs: 1000,
        electrocoApiVersion: 'v1',
      }).forBiller('NETCO'),
    ).toThrow(/unsupported biller/i);

    expect(() =>
      new BillerGatewayFactory({
        electrocoBaseUrl: baseUrl,
        aquacoBaseUrl: baseUrl,
        electrocoTimeoutMs: 1000,
        aquacoTimeoutMs: 1000,
        electrocoApiVersion: 'v9',
      }).forBiller('ELECTROCO'),
    ).toThrow(/unsupported electroco api version/i);
  });
});
