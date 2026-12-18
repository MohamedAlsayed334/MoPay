import { AddressInfo } from 'node:net';
import { Server } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AquaCoAdapter } from './aquaco.adapter';
import {
  BillerUnavailableError,
  BillNotFoundError,
} from '../biller-gateway';
import { BillerGatewayFactory } from '../biller-gateway.factory';

type CreateMockServer = (options?: { aquacoDelayMs?: number }) => Server;
const importNative = new Function(
  'specifier',
  'return import(specifier)',
) as (specifier: string) => Promise<{ createMockServer: CreateMockServer }>;

describe('AquaCo SOAP adapter + factory (issue #24, US-15/US-32)', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    const mockUrl = pathToFileURL(
      path.resolve(__dirname, '../../../../mocks/server.js'),
    ).href;
    const { createMockServer } = await importNative(mockUrl);
    server = createMockServer({ aquacoDelayMs: 0 });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function adapter(timeoutMs = 1000): AquaCoAdapter {
    return new AquaCoAdapter({ baseUrl, timeoutMs });
  }

  it('US-15: inquiring a valid account returns the 180.00 amount due and a bill reference', async () => {
    const result = await adapter().inquire({ accountRef: 'WATER-001' });
    expect(result.amount).toBe('180.00');
    expect(result.billerReference).toMatch(/^AQ-BILL-WATER-001/);
  });

  it('US-15: an unknown account throws BILL_NOT_FOUND', async () => {
    await expect(
      adapter().inquire({ accountRef: 'UNKNOWN-999' }),
    ).rejects.toBeInstanceOf(BillNotFoundError);
    await expect(
      adapter().inquire({ accountRef: 'UNKNOWN-999' }),
    ).rejects.toMatchObject({ code: 'BILL_NOT_FOUND' });
  });

  it('US-15: an unreachable biller throws BILLER_UNAVAILABLE', async () => {
    await expect(
      adapter().inquire({ accountRef: 'WATER-DOWN' }),
    ).rejects.toMatchObject({ code: 'BILLER_UNAVAILABLE' });
    await expect(
      new AquaCoAdapter({
        baseUrl: 'http://127.0.0.1:1',
        timeoutMs: 500,
      }).inquire({ accountRef: 'WATER-001' }),
    ).rejects.toBeInstanceOf(BillerUnavailableError);
  });

  it('US-15: paying a valid account returns CONFIRMED with a biller reference', async () => {
    const result = await adapter().pay({
      reference: 'PAY-2001',
      accountRef: 'WATER-001',
      amount: '180.00',
    });
    expect(result).toEqual({
      outcome: 'CONFIRMED',
      billerReference: 'AQ-RCPT-PAY-2001',
    });
  });

  it('US-15/HC3: refusal and over-bill error codes map to PayLink reasons', async () => {
    await expect(
      adapter().pay({
        reference: 'PAY-2002',
        accountRef: 'WATER-REFUSE',
        amount: '180.00',
      }),
    ).resolves.toEqual({ outcome: 'REFUSED', reason: 'ACCOUNT_REFUSED' });

    await expect(
      adapter().pay({
        reference: 'PAY-2003',
        accountRef: 'WATER-001',
        amount: '200.00',
      }),
    ).resolves.toEqual({ outcome: 'REFUSED', reason: 'AMOUNT_ABOVE_BILL' });
  });

  it('US-15: a 12s biller returns TIMEOUT', async () => {
    await expect(
      adapter(50).pay({
        reference: 'PAY-2004',
        accountRef: 'WATER-TIMEOUT12',
        amount: '180.00',
      }),
    ).resolves.toEqual({ outcome: 'TIMEOUT' });
  });

  it('Factory: returns the AquaCo adapter for the AQUACO biller code', () => {
    const factory = new BillerGatewayFactory({
      electrocoBaseUrl: baseUrl,
      aquacoBaseUrl: baseUrl,
      electrocoTimeoutMs: 1000,
      aquacoTimeoutMs: 1000,
      electrocoApiVersion: 'v1',
    });
    expect(factory.forBiller('aquaco')).toBeInstanceOf(AquaCoAdapter);
    expect(factory.forBiller('AquaCo')).toBeDefined();
  });
});
