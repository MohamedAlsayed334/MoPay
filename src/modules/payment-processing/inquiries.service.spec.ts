import { BillerGatewayFactory } from '../biller-integration/biller-gateway.factory';
import { BillNotFoundError } from '../biller-integration/biller-gateway';
import { BillerCatalogService } from '../biller-catalog/biller-catalog.service';
import { FeesService } from '../fees/fees.service';
import { Inquiry } from './inquiry.entity';
import { InquiryService } from './inquiries.service';

const BILLER_SERVICE_ID = '11111111-1111-1111-1111-111111111111';
const BILLER_ID = '22222222-2222-2222-2222-222222222222';

describe('InquiryService (US-8/D-6)', () => {
  function setup(overrides: {
    inquire?: jest.Mock;
    calculateFee?: jest.Mock;
  } = {}) {
    const saved: Array<Partial<Inquiry>> = [];
    const repo = {
      create: jest.fn((row: Partial<Inquiry>) => row),
      save: jest.fn(async (row: Partial<Inquiry>) => {
        const withId = { ...row, id: '33333333-3333-3333-3333-333333333333', createdAt: new Date() };
        saved.push(withId);
        return withId;
      }),
      findOne: jest.fn(async () => null),
    };
    const catalog = {
      assertActiveForNewWork: jest.fn(async () => undefined),
      getServiceContext: jest.fn(async () => ({
        service: { id: BILLER_SERVICE_ID, category: 'ELECTRICITY', billerId: BILLER_ID },
        biller: { id: BILLER_ID, code: 'ELECTROCO' },
      })),
    } as unknown as BillerCatalogService;
    const inquire =
      overrides.inquire ??
      jest.fn(async () => ({
        amount: '350.00',
        billerReference: 'EC-BILL-METER-001',
      }));
    const factory = {
      forBiller: jest.fn(() => ({ inquire })),
    } as unknown as BillerGatewayFactory;
    const fees = {
      calculateFee:
        overrides.calculateFee ??
        jest.fn(async () => '2.50'),
    } as unknown as FeesService;
    const config = { get: jest.fn(() => undefined) } as never;
    const service = new InquiryService(
      repo as never,
      catalog,
      fees,
      factory,
      config,
    );
    return { service, repo, saved, inquire };
  }

  it('returns the 350.00 + 2.50 = 352.50 snapshot with a 10-minute expiry and stores it', async () => {
    const { service, saved } = setup();
    const before = Date.now();
    const view = await service.inquire('user-1', {
      billerServiceId: BILLER_SERVICE_ID,
      accountRef: 'METER-001',
    });

    expect(view).toMatchObject({
      billerServiceId: BILLER_SERVICE_ID,
      accountRef: 'METER-001',
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
      billerReference: 'EC-BILL-METER-001',
    });
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      requesterUserId: 'user-1',
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
      paymentId: null,
    });
    const expiresIn = saved[0].expiresAt!.getTime() - before;
    expect(expiresIn).toBeGreaterThanOrEqual(599_000);
    expect(expiresIn).toBeLessThanOrEqual(601_000);
  });

  it('accepts meterNumber as an alias for accountRef', async () => {
    const { service, inquire } = setup();
    await service.inquire('user-1', {
      billerServiceId: BILLER_SERVICE_ID,
      meterNumber: 'METER-777',
    });
    expect(inquire).toHaveBeenCalledWith({ accountRef: 'METER-777' });
  });

  it('propagates BILL_NOT_FOUND and stores no inquiry', async () => {
    const notFound = jest.fn(async () => {
      throw new BillNotFoundError('UNKNOWN-999');
    });
    const { service, saved } = setup({ inquire: notFound });
    await expect(
      service.inquire('user-1', {
        billerServiceId: BILLER_SERVICE_ID,
        accountRef: 'UNKNOWN-999',
      }),
    ).rejects.toMatchObject({ code: 'BILL_NOT_FOUND' });
    expect(saved).toHaveLength(0);
  });

  it('validates billerServiceId and accountRef before calling the biller', async () => {
    const { service, inquire } = setup();
    await expect(
      service.inquire('user-1', { billerServiceId: 'not-a-uuid', accountRef: 'X' }),
    ).rejects.toThrow(/billerServiceId must be a UUID/);
    await expect(
      service.inquire('user-1', { billerServiceId: BILLER_SERVICE_ID, accountRef: '  ' }),
    ).rejects.toThrow(/accountRef is required/);
    expect(inquire).not.toHaveBeenCalled();
  });
});
