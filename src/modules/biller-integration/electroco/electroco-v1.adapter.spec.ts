import { AddressInfo } from 'node:net';
import { Server } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ElectroCoV1Adapter } from './electroco-v1.adapter';
import {
  BillerUnavailableError,
  BillNotFoundError,
} from '../biller-gateway';
import { BillerGatewayFactory } from '../biller-gateway.factory';

const importNative = new Function(
  'specifier',
  'return import(specifier)',
) as (specifier: string) => Promise<{ createMockServer: () => Server }>;

describe('ElectroCo v1 adapter + factory (issue #20, US-8/US-9)', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    const mockUrl = pathToFileURL(
      path.resolve(__dirname, '../../../../mocks/server.js'),
    ).href;
    const { createMockServer } = await importNative(mockUrl);
    server = createMockServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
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
      }).forBiller('TOPUPNET'),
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
