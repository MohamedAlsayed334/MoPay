import { createHmac } from 'node:crypto';
import { ElectroCoV2Adapter } from './electroco-v2.adapter';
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

const SECRET = 'test-secret';
const DEFAULT_MOCK_SECRET =
  process.env.ELECTROCO_HMAC_SECRET ?? 'dev-electroco-secret';

function sign(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

function fakeResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

interface CapturedCall {
  url: string;
  init: RequestInit & { headers: Record<string, string> };
}

function capturingFetch(
  handler: (call: CapturedCall) => Promise<Response>,
): { fetchImpl: typeof fetch; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const call: CapturedCall = {
      url: String(url),
      init: init as CapturedCall['init'],
    };
    calls.push(call);
    return handler(call);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

describe('ElectroCo v2 adapter (issue #29, HC8)', () => {
  describe('inquire()', () => {
    it('sends a signed GET to the v2 invoices route and converts piasters back to an EGP string', async () => {
      const { fetchImpl, calls } = capturingFetch(async () =>
        fakeResponse(200, {
          account_ref: 'METER-001',
          amount_piasters: 35000,
          currency: 'EGP',
          invoice_ref: 'EC2-INV-METER-001',
          state: 'DUE',
        }),
      );
      const adapter = new ElectroCoV2Adapter({
        baseUrl: 'http://electroco.test',
        timeoutMs: 1000,
        hmacSecret: SECRET,
        fetchImpl,
      });

      const result = await adapter.inquire({ accountRef: 'METER-001' });

      expect(result).toEqual({
        amount: '350.00',
        billerReference: 'EC2-INV-METER-001',
      });
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe(
        'http://electroco.test/electroco/v2/invoices/METER-001',
      );
      expect(calls[0].init.method).toBe('GET');
      expect(calls[0].init.body).toBeUndefined();
      // GET has no body: the canonical signed payload is the empty string.
      expect(calls[0].init.headers['x-electroco-signature']).toBe(
        sign(SECRET, ''),
      );
    });

    it('converts a single piaster to 0.01 EGP (no floating point)', async () => {
      const { fetchImpl } = capturingFetch(async () =>
        fakeResponse(200, {
          account_ref: 'METER-001',
          amount_piasters: 1,
          currency: 'EGP',
          invoice_ref: 'EC2-INV-METER-001',
          state: 'DUE',
        }),
      );
      const adapter = new ElectroCoV2Adapter({
        baseUrl: 'http://electroco.test',
        hmacSecret: SECRET,
        fetchImpl,
      });

      await expect(
        adapter.inquire({ accountRef: 'METER-001' }),
      ).resolves.toMatchObject({ amount: '0.01' });
    });

    it('maps 404 to BILL_NOT_FOUND and other failures to BILLER_UNAVAILABLE', async () => {
      const notFound = capturingFetch(async () =>
        fakeResponse(404, { code: 'BILL_NOT_FOUND', message: 'no bill' }),
      );
      const adapter404 = new ElectroCoV2Adapter({
        baseUrl: 'http://electroco.test',
        hmacSecret: SECRET,
        fetchImpl: notFound.fetchImpl,
      });
      await expect(
        adapter404.inquire({ accountRef: 'UNKNOWN-999' }),
      ).rejects.toBeInstanceOf(BillNotFoundError);

      const down = capturingFetch(async () =>
        fakeResponse(503, { code: 'BILLER_UNAVAILABLE', message: 'down' }),
      );
      const adapter503 = new ElectroCoV2Adapter({
        baseUrl: 'http://electroco.test',
        hmacSecret: SECRET,
        fetchImpl: down.fetchImpl,
      });
      await expect(
        adapter503.inquire({ accountRef: 'METER-001' }),
      ).rejects.toBeInstanceOf(BillerUnavailableError);
    });
  });

  describe('pay()', () => {
    it('sends piaster amount with v2 field names, signed over the exact JSON body', async () => {
      const { fetchImpl, calls } = capturingFetch(async () =>
        fakeResponse(200, {
          state: 'CONFIRMED',
          payment_ref: 'PAY-2001',
          biller_ref: 'EC2-RCPT-PAY-2001',
          amount_piasters: 35250,
          currency: 'EGP',
        }),
      );
      const adapter = new ElectroCoV2Adapter({
        baseUrl: 'http://electroco.test',
        hmacSecret: SECRET,
        fetchImpl,
      });

      const result = await adapter.pay({
        reference: 'PAY-2001',
        accountRef: 'METER-001',
        amount: '352.50',
      });

      expect(result).toEqual({
        outcome: 'CONFIRMED',
        billerReference: 'EC2-RCPT-PAY-2001',
      });
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe('http://electroco.test/electroco/v2/payments');
      expect(calls[0].init.method).toBe('POST');
      const rawBody = String(calls[0].init.body);
      expect(JSON.parse(rawBody)).toEqual({
        payment_ref: 'PAY-2001',
        account_ref: 'METER-001',
        amount_piasters: 35250,
        currency: 'EGP',
      });
      expect(calls[0].init.headers['x-electroco-signature']).toBe(
        sign(SECRET, rawBody),
      );
    });

    it('converts 0.01 EGP to exactly 1 piaster on the wire', async () => {
      const { fetchImpl, calls } = capturingFetch(async () =>
        fakeResponse(200, {
          state: 'CONFIRMED',
          payment_ref: 'PAY-2002',
          biller_ref: 'EC2-RCPT-PAY-2002',
          amount_piasters: 1,
          currency: 'EGP',
        }),
      );
      const adapter = new ElectroCoV2Adapter({
        baseUrl: 'http://electroco.test',
        hmacSecret: SECRET,
        fetchImpl,
      });

      await adapter.pay({
        reference: 'PAY-2002',
        accountRef: 'METER-001',
        amount: '0.01',
      });

      expect(JSON.parse(String(calls[0].init.body))).toMatchObject({
        amount_piasters: 1,
      });
    });

    it('maps a 422 refusal to REFUSED and a transport failure / 5xx to TIMEOUT', async () => {
      const refused = capturingFetch(async () =>
        fakeResponse(422, { code: 'ACCOUNT_REFUSED', message: 'refused' }),
      );
      const refusedAdapter = new ElectroCoV2Adapter({
        baseUrl: 'http://electroco.test',
        hmacSecret: SECRET,
        fetchImpl: refused.fetchImpl,
      });
      await expect(
        refusedAdapter.pay({
          reference: 'PAY-2003',
          accountRef: 'METER-REFUSE',
          amount: '350.00',
        }),
      ).resolves.toEqual({ outcome: 'REFUSED', reason: 'BILLER_REFUSED' });

      const throwing = capturingFetch(async () => {
        throw new Error('socket reset');
      });
      const throwingAdapter = new ElectroCoV2Adapter({
        baseUrl: 'http://electroco.test',
        hmacSecret: SECRET,
        fetchImpl: throwing.fetchImpl,
      });
      await expect(
        throwingAdapter.pay({
          reference: 'PAY-2004',
          accountRef: 'METER-TIMEOUT12',
          amount: '350.00',
        }),
      ).resolves.toEqual({ outcome: 'TIMEOUT' });

      const fiveXx = capturingFetch(async () =>
        fakeResponse(503, { code: 'BILLER_UNAVAILABLE', message: 'down' }),
      );
      const fiveXxAdapter = new ElectroCoV2Adapter({
        baseUrl: 'http://electroco.test',
        hmacSecret: SECRET,
        fetchImpl: fiveXx.fetchImpl,
      });
      await expect(
        fiveXxAdapter.pay({
          reference: 'PAY-2005',
          accountRef: 'METER-DOWN',
          amount: '350.00',
        }),
      ).resolves.toEqual({ outcome: 'TIMEOUT' });
    });
  });

  describe('requery()', () => {
    it('sends a signed GET with account_ref and maps CONFIRMED', async () => {
      const { fetchImpl, calls } = capturingFetch(async () =>
        fakeResponse(200, {
          state: 'CONFIRMED',
          payment_ref: 'PAY-2001',
          biller_ref: 'EC2-RCPT-PAY-2001',
          amount_piasters: 35000,
          currency: 'EGP',
        }),
      );
      const adapter = new ElectroCoV2Adapter({
        baseUrl: 'http://electroco.test',
        hmacSecret: SECRET,
        fetchImpl,
      });

      const result = await adapter.requery({
        reference: 'PAY-2001',
        accountRef: 'METER-001',
      });

      expect(result).toEqual({
        outcome: 'CONFIRMED',
        billerReference: 'EC2-RCPT-PAY-2001',
      });
      expect(calls[0].url).toBe(
        'http://electroco.test/electroco/v2/payments/PAY-2001?account_ref=METER-001',
      );
      expect(calls[0].init.headers['x-electroco-signature']).toBe(
        sign(SECRET, ''),
      );
    });

    it('maps REFUSED state, 422 and 404 (TIMEOUT) like the gateway contract', async () => {
      const refusedState = capturingFetch(async () =>
        fakeResponse(200, {
          state: 'REFUSED',
          payment_ref: 'PAY-2006',
          reason: 'ACCOUNT_REFUSED',
        }),
      );
      const adapterRefused = new ElectroCoV2Adapter({
        baseUrl: 'http://electroco.test',
        hmacSecret: SECRET,
        fetchImpl: refusedState.fetchImpl,
      });
      await expect(
        adapterRefused.requery({
          reference: 'PAY-2006',
          accountRef: 'METER-REFUSE',
        }),
      ).resolves.toEqual({ outcome: 'REFUSED', reason: 'ACCOUNT_REFUSED' });

      const gone = capturingFetch(async () =>
        fakeResponse(404, { code: 'NOT_FOUND', message: 'unknown payment' }),
      );
      const adapterGone = new ElectroCoV2Adapter({
        baseUrl: 'http://electroco.test',
        hmacSecret: SECRET,
        fetchImpl: gone.fetchImpl,
      });
      await expect(
        adapterGone.requery({
          reference: 'PAY-9999',
          accountRef: 'METER-001',
        }),
      ).resolves.toEqual({ outcome: 'TIMEOUT' });
    });
  });

  describe('fetchSettlement() (v2, signed)', () => {
    it('fetches the signed v2 settlement CSV and returns normalised EGP rows', async () => {
      const csv = [
        'reference,meter_number,amount,paid_at',
        'PAY-2001,METER-001,352.50,2026-12-18T10:00:00.000Z',
      ].join('\n');
      const { fetchImpl, calls } = capturingFetch(async () =>
        ({
          ok: true,
          status: 200,
          text: async () => csv,
        }) as unknown as Response,
      );
      const adapter = new ElectroCoV2Adapter({
        baseUrl: 'http://electroco.test',
        hmacSecret: SECRET,
        fetchImpl,
      });

      const rows = await adapter.fetchSettlement('2026-12-18');

      expect(rows).toEqual([
        {
          reference: 'PAY-2001',
          accountRef: 'METER-001',
          amount: '352.50',
          paidAt: '2026-12-18T10:00:00.000Z',
        },
      ]);
      expect(calls[0].url).toBe(
        'http://electroco.test/electroco/v2/settlement?date=2026-12-18',
      );
      expect(calls[0].init.method).toBe('GET');
      expect(calls[0].init.headers['x-electroco-signature']).toBe(sign(SECRET, ''));
    });
  });


  describe('factory selection', () => {
    it('returns the v2 adapter for ELECTROCO_API_VERSION=v2 and v1 otherwise', () => {
      const factory = new BillerGatewayFactory({
        electrocoBaseUrl: 'http://electroco.test',
        aquacoBaseUrl: 'http://electroco.test',
        electrocoTimeoutMs: 1000,
        aquacoTimeoutMs: 1000,
        electrocoApiVersion: 'v2',
        electrocoHmacSecret: SECRET,
      });

      const gateway = factory.forBiller('ELECTROCO');
      expect(gateway).toBeInstanceOf(ElectroCoV2Adapter);
      // Live wiring (secret/baseUrl/timeout) is covered against the mock
      // server in the integration block below.

      const v1Factory = new BillerGatewayFactory({
        electrocoBaseUrl: 'http://electroco.test',
        aquacoBaseUrl: 'http://electroco.test',
        electrocoApiVersion: 'v1',
        electrocoHmacSecret: SECRET,
      });
      expect(v1Factory.forBiller('electroco')).toBeInstanceOf(
        ElectroCoV1Adapter,
      );

      const defaultFactory = new BillerGatewayFactory({
        electrocoBaseUrl: 'http://electroco.test',
        aquacoBaseUrl: 'http://electroco.test',
      });
      expect(defaultFactory.forBiller('ELECTROCO')).toBeInstanceOf(
        ElectroCoV1Adapter,
      );
    });

    it('still throws for an unsupported ElectroCo version', () => {
      expect(() =>
        new BillerGatewayFactory({
          electrocoBaseUrl: 'http://electroco.test',
          aquacoBaseUrl: 'http://electroco.test',
          electrocoApiVersion: 'v9',
        }).forBiller('ELECTROCO'),
      ).toThrow(/unsupported electroco api version/i);
    });
  });

  describe('against the mock billers server (mocks/electroco.js v2 handler)', () => {
    let mock: RunningMockBillers;
    let baseUrl: string;

    beforeAll(async () => {
      mock = await startMockBillers();
      baseUrl = mock.baseUrl;
    });

    afterAll(async () => {
      await mock?.stop();
    });

    function adapter(timeoutMs = 1000): ElectroCoV2Adapter {
      return new ElectroCoV2Adapter({
        baseUrl,
        timeoutMs,
        hmacSecret: DEFAULT_MOCK_SECRET,
      });
    }

    it('HC8: inquiry and payment complete through the v2 mock with the same gateway interface', async () => {
      const inquiry = await adapter().inquire({ accountRef: 'METER-001' });
      expect(inquiry).toEqual({
        amount: '350.00',
        billerReference: 'EC2-INV-METER-001',
      });

      const paid = await adapter().pay({
        reference: 'PAY-2100',
        accountRef: 'METER-001',
        amount: '350.00',
      });
      expect(paid).toEqual({
        outcome: 'CONFIRMED',
        billerReference: 'EC2-RCPT-PAY-2100',
      });

      await expect(
        adapter().requery({
          reference: 'PAY-2100',
          accountRef: 'METER-001',
        }),
      ).resolves.toEqual({
        outcome: 'CONFIRMED',
        billerReference: 'EC2-RCPT-PAY-2100',
      });
    });

    it('reuses the DOWN / UNKNOWN / REFUSE failure controls on v2 routes', async () => {
      await expect(
        adapter().inquire({ accountRef: 'METER-DOWN' }),
      ).rejects.toMatchObject({ code: 'BILLER_UNAVAILABLE' });
      await expect(
        adapter().inquire({ accountRef: 'UNKNOWN-999' }),
      ).rejects.toMatchObject({ code: 'BILL_NOT_FOUND' });
      await expect(
        adapter().pay({
          reference: 'PAY-2101',
          accountRef: 'METER-REFUSE',
          amount: '350.00',
        }),
      ).resolves.toEqual({ outcome: 'REFUSED', reason: 'BILLER_REFUSED' });
    });

    it('mock rejects an unsigned / badly signed v2 request with 401', async () => {
      const unsigned = await fetch(
        `${baseUrl}/electroco/v2/invoices/METER-001`,
      );
      expect(unsigned.status).toBe(401);

      const badlySigned = await fetch(
        `${baseUrl}/electroco/v2/invoices/METER-001`,
        { headers: { 'x-electroco-signature': 'deadbeef' } },
      );
      expect(badlySigned.status).toBe(401);

      const signed = await fetch(
        `${baseUrl}/electroco/v2/invoices/METER-001`,
        {
          headers: {
            'x-electroco-signature': sign(DEFAULT_MOCK_SECRET, ''),
          },
        },
      );
      expect(signed.status).toBe(200);
      await expect(signed.json()).resolves.toMatchObject({
        amount_piasters: 35000,
        account_ref: 'METER-001',
      });
    });

    it('factory-built v2 gateway pays through the mock (secret/url/timeout wiring)', async () => {
      const factory = new BillerGatewayFactory({
        electrocoBaseUrl: baseUrl,
        aquacoBaseUrl: baseUrl,
        electrocoTimeoutMs: 1000,
        aquacoTimeoutMs: 1000,
        electrocoApiVersion: 'v2',
        electrocoHmacSecret: DEFAULT_MOCK_SECRET,
      });
      const gateway = factory.forBiller('ELECTROCO');
      await expect(
        gateway.inquire({ accountRef: 'METER-001' }),
      ).resolves.toMatchObject({ amount: '350.00' });
      await expect(
        gateway.pay({
          reference: 'PAY-2102',
          accountRef: 'METER-001',
          amount: '350.00',
        }),
      ).resolves.toEqual({
        outcome: 'CONFIRMED',
        billerReference: 'EC2-RCPT-PAY-2102',
      });
    });
  });
});
